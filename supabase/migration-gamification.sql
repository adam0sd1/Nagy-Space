-- Nagy-Space gamification: level titles per teacher + auto-evaluation.
-- Requires migration-points.sql first. Idempotent, transactional.
BEGIN;

CREATE TABLE IF NOT EXISTS public.teacher_gamification_settings (
  teacher_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  level_titles jsonb NOT NULL DEFAULT '[]'::jsonb,
  auto_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.point_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type text NOT NULL,
  points integer NOT NULL DEFAULT 0 CHECK (points >= 0),
  dedupe_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS point_events_dedupe
  ON public.point_events(session_id, student_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS point_events_lookup
  ON public.point_events(session_id, student_id, event_type, created_at DESC);

ALTER TABLE public.teacher_gamification_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.point_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_gamification_settings NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.point_events NO FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tgs_select ON public.teacher_gamification_settings;
CREATE POLICY tgs_select ON public.teacher_gamification_settings FOR SELECT TO authenticated
  USING (teacher_id = auth.uid());
DROP POLICY IF EXISTS pe_select ON public.point_events;
CREATE POLICY pe_select ON public.point_events FOR SELECT TO authenticated
  USING (student_id = auth.uid() OR public.is_session_teacher(session_id, auth.uid()));
REVOKE ALL ON public.teacher_gamification_settings, public.point_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.teacher_gamification_settings, public.point_events TO authenticated;
GRANT ALL ON public.teacher_gamification_settings, public.point_events TO service_role;

CREATE OR REPLACE FUNCTION public.default_level_titles() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '["شرارة البداية","مستكشف الحركة","فارس القوى","حارس الطاقة","صياد الموجات","مهندس الدوائر","راكب الضوء","سيد الزخم","بطل الجاذبية","أسطورة الكم","نجم المجرة","سيجما الأعظم Σ"]'::jsonb $$;
CREATE OR REPLACE FUNCTION public.default_auto_config() RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT '{"enabled":true,"manualOnly":false,"events":{
    "drawing":{"enabled":true,"points":2},"poll_correct":{"enabled":true,"points":10},
    "poll_participation":{"enabled":true,"points":3},"reaction":{"enabled":true,"points":1},
    "raise_hand":{"enabled":true,"points":2},"chat":{"enabled":true,"points":1},
    "voice":{"enabled":true,"points":3},"attendance":{"enabled":true,"points":5},
    "stay_end":{"enabled":true,"points":10}}}'::jsonb $$;

-- Merge stored config over defaults so missing keys stay sane.
CREATE OR REPLACE FUNCTION public.gamification_for_teacher(p_teacher uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public AS $$
DECLARE v_row public.teacher_gamification_settings%ROWTYPE; v_cfg jsonb; v_titles jsonb;
BEGIN
  SELECT * INTO v_row FROM public.teacher_gamification_settings WHERE teacher_id=p_teacher;
  v_cfg := public.default_auto_config();
  IF FOUND AND jsonb_typeof(v_row.auto_config)='object' THEN
    v_cfg := v_cfg || (v_row.auto_config - 'events');
    v_cfg := jsonb_set(v_cfg,'{events}', (v_cfg->'events') || COALESCE(v_row.auto_config->'events','{}'::jsonb));
  END IF;
  v_titles := public.default_level_titles();
  IF FOUND AND jsonb_typeof(v_row.level_titles)='array' AND jsonb_array_length(v_row.level_titles)>0 THEN
    SELECT jsonb_agg(CASE WHEN COALESCE(btrim(v_row.level_titles->>(i-1)),'')=''
                          THEN v_titles->>(i-1) ELSE left(btrim(v_row.level_titles->>(i-1)),60) END ORDER BY i)
      INTO v_titles FROM generate_series(1,12) i;
  END IF;
  RETURN jsonb_build_object('level_titles',v_titles,'auto_config',v_cfg);
END $$;

-- Internal award: assumes caller validated; enforces config/cooldown/caps/dedupe.
CREATE OR REPLACE FUNCTION public.award_auto_internal(
  p_session uuid, p_student uuid, p_event text, p_dedupe text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_sess public.sessions%ROWTYPE; v_cfg jsonb; v_ev jsonb; v_pts int;
  v_cooldown int; v_cap int; v_count int; v_last timestamptz;
BEGIN
  SELECT * INTO v_sess FROM public.sessions WHERE id=p_session;
  IF NOT FOUND THEN RETURN jsonb_build_object('awarded',false,'reason','no_session'); END IF;
  v_cfg := (public.gamification_for_teacher(v_sess.teacher_id))->'auto_config';
  IF NOT v_sess.points_enabled OR COALESCE((v_cfg->>'enabled')::boolean,true)=false
     OR COALESCE((v_cfg->>'manualOnly')::boolean,false) THEN
    RETURN jsonb_build_object('awarded',false,'reason','disabled'); END IF;
  v_ev := v_cfg->'events'->p_event;
  IF v_ev IS NULL OR COALESCE((v_ev->>'enabled')::boolean,true)=false THEN
    RETURN jsonb_build_object('awarded',false,'reason','event_disabled'); END IF;
  v_pts := LEAST(1000,GREATEST(0,COALESCE((v_ev->>'points')::int,0)));
  v_cooldown := CASE p_event WHEN 'drawing' THEN 120 WHEN 'reaction' THEN 60
    WHEN 'raise_hand' THEN 120 WHEN 'chat' THEN 60 WHEN 'voice' THEN 180 ELSE 0 END;
  v_cap := CASE p_event WHEN 'drawing' THEN 20 WHEN 'reaction' THEN 30
    WHEN 'raise_hand' THEN 10 WHEN 'chat' THEN 30 WHEN 'voice' THEN 10 ELSE 1 END;
  -- Serialize per student+session to make cooldown/cap race-proof.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_session::text||p_student::text,0));
  SELECT count(*), max(created_at) INTO v_count, v_last FROM public.point_events
   WHERE session_id=p_session AND student_id=p_student AND event_type=p_event
     AND (p_dedupe IS NULL OR dedupe_key IS DISTINCT FROM p_dedupe);
  IF p_dedupe IS NULL THEN
    IF v_count >= v_cap THEN RETURN jsonb_build_object('awarded',false,'reason','cap'); END IF;
    IF v_cooldown>0 AND v_last IS NOT NULL AND v_last > clock_timestamp()-make_interval(secs=>v_cooldown) THEN
      RETURN jsonb_build_object('awarded',false,'reason','cooldown'); END IF;
  END IF;
  INSERT INTO public.point_events(session_id,student_id,event_type,points,dedupe_key)
  VALUES(p_session,p_student,p_event,v_pts,p_dedupe)
  ON CONFLICT (session_id,student_id,dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  IF NOT FOUND THEN RETURN jsonb_build_object('awarded',false,'reason','duplicate'); END IF;
  PERFORM set_config('nb.bypass_points_guard','1',true);
  INSERT INTO public.session_points(session_id,student_id,points,updated_at)
  VALUES(p_session,p_student,v_pts,now())
  ON CONFLICT(session_id,student_id) DO UPDATE
    SET points=LEAST(2147483647::bigint,session_points.points::bigint+EXCLUDED.points)::int, updated_at=now();
  UPDATE public.profiles SET total_points=LEAST(2147483647::bigint,total_points::bigint+v_pts)::int
   WHERE id=p_student;
  RETURN jsonb_build_object('awarded',true,'points_awarded',v_pts,'event',p_event);
END $$;
REVOKE ALL ON FUNCTION public.award_auto_internal(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.gamification_for_teacher(uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.default_level_titles() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.default_auto_config() FROM PUBLIC,anon,authenticated,service_role;

-- Student self-award for client-observed events only. Poll/attendance/stay
-- are server-triggered and rejected here so they cannot be farmed.
CREATE OR REPLACE FUNCTION public.award_auto_points(p_session_id uuid, p_event text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE='42501'; END IF;
  IF p_event NOT IN ('drawing','reaction','raise_hand','chat','voice') THEN
    RAISE EXCEPTION 'حدث نقاط غير مسموح'; END IF;
  IF NOT public.is_admitted_participant(p_session_id, auth.uid()) THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة أولاً' USING ERRCODE='42501'; END IF;
  RETURN public.award_auto_internal(p_session_id, auth.uid(), p_event, NULL);
END $$;

CREATE OR REPLACE FUNCTION public.teacher_save_gamification(p_level_titles jsonb, p_auto_config jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_titles jsonb;
BEGIN
  IF NOT public.is_teacher(auth.uid()) THEN
    RAISE EXCEPTION 'إعدادات الألقاب والتقييم للمعلم فقط' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_level_titles)<>'array' OR jsonb_typeof(p_auto_config)<>'object' THEN
    RAISE EXCEPTION 'إعدادات غير صالحة'; END IF;
  SELECT jsonb_agg(left(COALESCE(btrim(p_level_titles->>(i-1)),''),60) ORDER BY i)
    INTO v_titles FROM generate_series(1,12) i;
  INSERT INTO public.teacher_gamification_settings(teacher_id,level_titles,auto_config,updated_at)
  VALUES(auth.uid(),v_titles,p_auto_config,now())
  ON CONFLICT(teacher_id) DO UPDATE SET level_titles=EXCLUDED.level_titles,
    auto_config=EXCLUDED.auto_config, updated_at=now();
  RETURN public.gamification_for_teacher(auth.uid());
END $$;

CREATE OR REPLACE FUNCTION public.get_my_gamification()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_teacher uuid; v_total int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE='42501'; END IF;
  SELECT total_points INTO v_total FROM public.profiles WHERE id=auth.uid();
  -- Titles follow the teacher of the student's most recent points session,
  -- else any joined group teacher, else defaults.
  SELECT s.teacher_id INTO v_teacher FROM public.session_points sp
    JOIN public.sessions s ON s.id=sp.session_id WHERE sp.student_id=auth.uid()
    ORDER BY sp.updated_at DESC LIMIT 1;
  IF v_teacher IS NULL THEN
    SELECT g.teacher_id INTO v_teacher FROM public.group_members gm
      JOIN public.groups g ON g.id=gm.group_id WHERE gm.student_id=auth.uid()
      ORDER BY gm.joined_at DESC LIMIT 1;
  END IF;
  RETURN public.gamification_for_teacher(COALESCE(v_teacher,auth.uid()))
         || jsonb_build_object('total_points',COALESCE(v_total,0));
END $$;

-- Extend get_my_points with titles/config (same auth rules as before).
CREATE OR REPLACE FUNCTION public.get_my_points(p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_uid uuid:=auth.uid(); v_sess public.sessions%ROWTYPE; v_teacher boolean;
  v_sp int; v_tp int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_sess FROM public.sessions WHERE id=p_session_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'الحصة غير موجودة'; END IF;
  v_teacher := public.is_session_teacher(p_session_id,v_uid);
  IF NOT v_teacher AND NOT public.is_admitted_participant(p_session_id,v_uid) THEN
    RAISE EXCEPTION 'يجب أن تكون مقبولاً في الحصة أو معلمها لعرض النقاط' USING ERRCODE='42501'; END IF;
  IF NOT v_teacher THEN
    INSERT INTO public.session_points(session_id,student_id) VALUES(p_session_id,v_uid)
    ON CONFLICT(session_id,student_id) DO NOTHING;
  END IF;
  SELECT COALESCE((SELECT points FROM public.session_points
                    WHERE session_id=p_session_id AND student_id=v_uid),0),
         COALESCE((SELECT total_points FROM public.profiles WHERE id=v_uid),0)
    INTO v_sp,v_tp;
  RETURN jsonb_build_object('session_points',v_sp,'total_points',v_tp,
    'points_enabled',v_sess.points_enabled,'points_correct',v_sess.points_correct,
    'points_participation',v_sess.points_participation,'teacher_id',v_sess.teacher_id)
    || public.gamification_for_teacher(v_sess.teacher_id);
END $$;

-- Legacy participation RPC now respects reaction config/cooldown.
CREATE OR REPLACE FUNCTION public.award_participation(p_session_id uuid, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE='42501'; END IF;
  IF NOT public.is_admitted_participant(p_session_id,auth.uid()) THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة أولاً' USING ERRCODE='42501'; END IF;
  RETURN public.award_auto_internal(p_session_id,auth.uid(),
    CASE WHEN p_reason='hand' THEN 'raise_hand' ELSE 'reaction' END,NULL)
    || jsonb_build_object('reason',p_reason);
END $$;

-- Poll: participation once + correct once (stack), both config-gated.
CREATE OR REPLACE FUNCTION public.award_poll_correct_points()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_poll public.polls%ROWTYPE; v_correct boolean;
BEGIN
  IF NEW.selected_options IS NULL OR jsonb_typeof(NEW.selected_options)<>'array' THEN RETURN NEW; END IF;
  SELECT * INTO v_poll FROM public.polls WHERE id=NEW.poll_id;
  IF NOT FOUND OR v_poll.session_id IS DISTINCT FROM NEW.session_id THEN RETURN NEW; END IF;
  IF NOT public.is_admitted_participant(NEW.session_id,NEW.student_id) THEN RETURN NEW; END IF;
  PERFORM public.award_auto_internal(NEW.session_id,NEW.student_id,'poll_participation','poll:'||NEW.poll_id::text);
  IF jsonb_typeof(v_poll.options)<>'array' THEN RETURN NEW; END IF;
  SELECT EXISTS(SELECT 1 FROM jsonb_array_elements(v_poll.options) WITH ORDINALITY o(opt,ord)
    WHERE lower(COALESCE(o.opt->>'isCorrect','false')) IN ('true','t','yes','1')
      AND (NEW.selected_options @> jsonb_build_array((o.ord-1)::int)
        OR NEW.selected_options @> jsonb_build_array((o.ord-1)::text))) INTO v_correct;
  IF v_correct THEN
    PERFORM public.award_auto_internal(NEW.session_id,NEW.student_id,'poll_correct','poll-correct:'||NEW.poll_id::text);
    INSERT INTO public.poll_point_awards(poll_id,student_id,points) VALUES(NEW.poll_id,NEW.student_id,0)
    ON CONFLICT(poll_id,student_id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

-- Attendance: first admission. Stay-to-end: session ended while admitted.
CREATE OR REPLACE FUNCTION public.award_attendance_points()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
BEGIN
  IF NEW.status='admitted' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'admitted')
     AND public.is_approved_student(NEW.user_id) THEN
    PERFORM public.award_auto_internal(NEW.session_id,NEW.user_id,'attendance','attendance');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_participant_attendance_points ON public.session_participants;
CREATE TRIGGER trg_participant_attendance_points
  AFTER INSERT OR UPDATE OF status ON public.session_participants
  FOR EACH ROW EXECUTE FUNCTION public.award_attendance_points();

CREATE OR REPLACE FUNCTION public.award_stay_end_points()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE r record;
BEGIN
  IF NEW.status='ended' AND OLD.status IS DISTINCT FROM 'ended' THEN
    FOR r IN SELECT user_id FROM public.session_participants
             WHERE session_id=NEW.id AND status='admitted' LOOP
      IF public.is_approved_student(r.user_id) THEN
        PERFORM public.award_auto_internal(NEW.id,r.user_id,'stay_end','stay_end');
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_session_stay_end_points ON public.sessions;
CREATE TRIGGER trg_session_stay_end_points
  AFTER UPDATE OF status ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.award_stay_end_points();
REVOKE ALL ON FUNCTION public.award_poll_correct_points() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.award_attendance_points() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.award_stay_end_points() FROM PUBLIC,anon,authenticated,service_role;

REVOKE ALL ON FUNCTION public.award_auto_points(uuid,text) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.teacher_save_gamification(jsonb,jsonb) FROM PUBLIC,anon,service_role;
REVOKE ALL ON FUNCTION public.get_my_gamification() FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.award_auto_points(uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.teacher_save_gamification(jsonb,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_gamification() TO authenticated;

ALTER TABLE public.point_events REPLICA IDENTITY FULL;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_publication WHERE pubname='supabase_realtime')
     AND NOT EXISTS(SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime'
                    AND schemaname='public' AND tablename='point_events') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.point_events;
  END IF;
END $$;
COMMIT;

-- Verify
SELECT proname, prosecdef FROM pg_proc WHERE pronamespace='public'::regnamespace
  AND proname IN ('award_auto_points','teacher_save_gamification','get_my_gamification','get_my_points');
SELECT tablename FROM pg_publication_tables WHERE pubname='supabase_realtime' AND tablename='point_events';
