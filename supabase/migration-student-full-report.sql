-- Nagy-Space: detailed student report (teacher/admin per student + student own account).
-- Secure RPC: self, admin, or a teacher who actually has this student
-- (group member / approved_by / session participant). A teacher only ever
-- sees data from their own groups/sessions/assignments.
-- Requires points + gamification migrations. Idempotent.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_student_full_report(p_student_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student uuid := COALESCE(p_student_id, auth.uid());
  v_profile public.profiles%ROWTYPE;
  v_is_admin boolean;
  v_scope uuid; -- teacher scope, NULL = everything (self/admin)
  v_titles jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id = v_student;
  IF NOT FOUND OR v_profile.role <> 'student' THEN RAISE EXCEPTION 'حساب الطالب غير موجود'; END IF;
  v_is_admin := public.is_admin(v_uid);
  IF v_uid = v_student OR v_is_admin THEN
    v_scope := NULL;
  ELSIF EXISTS (SELECT 1 FROM public.profiles WHERE id=v_uid AND role='teacher')
    AND (v_profile.approved_by = v_uid
      OR EXISTS (SELECT 1 FROM public.group_members gm JOIN public.groups g ON g.id=gm.group_id
                  WHERE gm.student_id=v_student AND g.teacher_id=v_uid)
      OR EXISTS (SELECT 1 FROM public.session_participants sp JOIN public.sessions s ON s.id=sp.session_id
                  WHERE sp.user_id=v_student AND s.teacher_id=v_uid)) THEN
    v_scope := v_uid;
  ELSE
    RAISE EXCEPTION 'تقرير الطالب متاح للطالب نفسه أو معلمه أو الإدارة فقط' USING ERRCODE='42501';
  END IF;

  v_titles := (public.gamification_for_teacher(COALESCE(v_scope, v_profile.approved_by)))->'level_titles';

  RETURN jsonb_build_object(
    'student', jsonb_build_object(
      'id', v_profile.id, 'full_name', v_profile.full_name, 'email', v_profile.email,
      'avatar_url', v_profile.avatar_url, 'whatsapp_phone', v_profile.whatsapp_phone,
      'account_status', v_profile.account_status, 'created_at', v_profile.created_at,
      'total_points', COALESCE(v_profile.total_points,0), 'level_titles', v_titles),
    'scope_teacher_id', v_scope,
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id',g.id,'name',g.name,'subject',g.subject,'teacher_name',t.full_name,
        'joined_at',gm.joined_at) ORDER BY gm.joined_at DESC)
      FROM public.group_members gm JOIN public.groups g ON g.id=gm.group_id
      LEFT JOIN public.profiles t ON t.id=g.teacher_id
      WHERE gm.student_id=v_student AND (v_scope IS NULL OR g.teacher_id=v_scope)), '[]'::jsonb),
    'attendance', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'scheduled_at') DESC NULLS LAST) FROM (
      SELECT jsonb_build_object(
        'session_id',s.id,'title',s.title,'group_name',g.name,'teacher_name',t.full_name,
        'status',s.status,'scheduled_at',s.scheduled_at,'started_at',s.started_at,'ended_at',s.ended_at,
        'participant_status',sp.status,'joined_at',sp.joined_at,'admitted_at',sp.admitted_at,
        'left_at',sp.left_at,'total_seconds',COALESCE(sp.total_seconds,0),
        'session_points',COALESCE((SELECT points FROM public.session_points WHERE session_id=s.id AND student_id=v_student),0)) AS row
      FROM public.session_participants sp JOIN public.sessions s ON s.id=sp.session_id
      LEFT JOIN public.groups g ON g.id=s.group_id LEFT JOIN public.profiles t ON t.id=s.teacher_id
      WHERE sp.user_id=v_student AND (v_scope IS NULL OR s.teacher_id=v_scope)
      ORDER BY COALESCE(s.scheduled_at,s.started_at,sp.joined_at) DESC LIMIT 200) x), '[]'::jsonb),
    'poll_answers', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'answered_at') DESC) FROM (
      SELECT jsonb_build_object(
        'poll_id',p.id,'question',p.question,'options',p.options,
        'selected_options',pr.selected_options,'answered_at',pr.created_at,
        'session_title',s.title,
        'is_correct', EXISTS(SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p.options)='array' THEN p.options ELSE '[]'::jsonb END)
            WITH ORDINALITY o(opt,ord)
          WHERE lower(COALESCE(o.opt->>'isCorrect','false')) IN ('true','t','yes','1')
            AND (pr.selected_options @> jsonb_build_array((o.ord-1)::int)
              OR pr.selected_options @> jsonb_build_array((o.ord-1)::text))),
        'has_correct_option', EXISTS(SELECT 1 FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(p.options)='array' THEN p.options ELSE '[]'::jsonb END) o(opt)
          WHERE lower(COALESCE(o.opt->>'isCorrect','false')) IN ('true','t','yes','1'))) AS row
      FROM public.poll_responses pr JOIN public.polls p ON p.id=pr.poll_id
      JOIN public.sessions s ON s.id=pr.session_id
      WHERE pr.student_id=v_student AND (v_scope IS NULL OR s.teacher_id=v_scope)
      ORDER BY pr.created_at DESC LIMIT 200) x), '[]'::jsonb),
    'homework', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'due_at') DESC NULLS LAST) FROM (
      SELECT jsonb_build_object(
        'assignment_id',a.id,'title',a.title,'group_name',g.name,'teacher_name',t.full_name,
        'due_at',a.due_at,'total_points',a.total_points,'created_at',a.created_at,
        'submitted_at',sub.submitted_at,'attempt_number',sub.attempt_number,
        'status',COALESCE(sub.status,'not_submitted'),'total_score',sub.total_score,
        'max_score',sub.max_score,'teacher_feedback',sub.teacher_feedback,
        'graded_at',sub.graded_at,
        'is_late', (sub.submitted_at IS NOT NULL AND a.due_at IS NOT NULL AND sub.submitted_at > a.due_at)) AS row
      FROM public.assignments a
      LEFT JOIN public.groups g ON g.id=a.group_id LEFT JOIN public.profiles t ON t.id=a.teacher_id
      LEFT JOIN LATERAL (SELECT * FROM public.assignment_submissions
        WHERE assignment_id=a.id AND student_id=v_student
        ORDER BY attempt_number DESC LIMIT 1) sub ON true
      WHERE a.is_published AND (v_scope IS NULL OR a.teacher_id=v_scope)
        AND (sub.id IS NOT NULL OR EXISTS (SELECT 1 FROM public.group_members gm
              WHERE gm.group_id=a.group_id AND gm.student_id=v_student))
      ORDER BY COALESCE(a.due_at,a.created_at) DESC LIMIT 200) x), '[]'::jsonb),
    'quiz_attempts', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'submitted_at') DESC) FROM (
      SELECT jsonb_build_object('title',q.title,'session_title',s.title,'score',qa.score,
        'max_score',qa.max_score,'percent',qa.percent,'passed',qa.passed,
        'submitted_at',qa.submitted_at) AS row
      FROM public.session_quiz_attempts qa JOIN public.session_quizzes q ON q.id=qa.quiz_id
      JOIN public.sessions s ON s.id=qa.session_id
      WHERE qa.student_id=v_student AND (v_scope IS NULL OR s.teacher_id=v_scope)
      ORDER BY qa.submitted_at DESC LIMIT 200) x), '[]'::jsonb),
    'point_events', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'created_at') DESC) FROM (
      SELECT jsonb_build_object('event_type',pe.event_type,'points',pe.points,
        'created_at',pe.created_at,'session_title',s.title) AS row
      FROM public.point_events pe JOIN public.sessions s ON s.id=pe.session_id
      WHERE pe.student_id=v_student AND (v_scope IS NULL OR s.teacher_id=v_scope)
      ORDER BY pe.created_at DESC LIMIT 200) x), '[]'::jsonb),
    'activity_counts', jsonb_build_object(
      'chat_messages', (SELECT count(*) FROM public.chat_messages c JOIN public.sessions s ON s.id=c.session_id
        WHERE c.sender_id=v_student AND (v_scope IS NULL OR s.teacher_id=v_scope)),
      'hand_raises', (SELECT count(*) FROM public.engagement_logs e JOIN public.sessions s ON s.id=e.session_id
        WHERE e.student_id=v_student AND e.event_type='hand_raise' AND (v_scope IS NULL OR s.teacher_id=v_scope)),
      'draw_actions', (SELECT count(*) FROM public.engagement_logs e JOIN public.sessions s ON s.id=e.session_id
        WHERE e.student_id=v_student AND e.event_type='draw_action' AND (v_scope IS NULL OR s.teacher_id=v_scope)),
      'mic_active', (SELECT count(*) FROM public.engagement_logs e JOIN public.sessions s ON s.id=e.session_id
        WHERE e.student_id=v_student AND e.event_type='mic_active' AND (v_scope IS NULL OR s.teacher_id=v_scope))),
    'join_requests', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'group_name',g.name,'teacher_name',t.full_name,'status',r.status,
        'created_at',r.created_at,'reviewed_at',r.reviewed_at) ORDER BY r.created_at DESC)
      FROM public.student_join_requests r
      LEFT JOIN public.groups g ON g.id=r.group_id LEFT JOIN public.profiles t ON t.id=r.teacher_id
      WHERE r.student_id=v_student AND (v_scope IS NULL OR r.teacher_id=v_scope)), '[]'::jsonb),
    'server_now', now()
  );
END $$;

REVOKE ALL ON FUNCTION public.get_student_full_report(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_full_report(uuid) TO authenticated, service_role;
COMMIT;

SELECT p.proname AS function_name, p.prosecdef AS security_definer
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
 WHERE n.nspname='public' AND p.proname='get_student_full_report';
