-- =============================================================================
-- Nagy-Space — Points / gamification for live sessions
-- Run in Supabase SQL Editor (project: nagy-space). Idempotent; safe to re-run.
-- Transactional: either the whole migration applies or nothing does.
--
-- Adds:
--   profiles.total_points                       (lifetime total, floored at 0)
--   sessions.points_enabled / points_correct / points_participation
--   public.session_points                       (per-session student balance)
--   public.poll_point_awards                    (one correct-answer award/poll)
--   RPCs: get_my_points, teacher_adjust_points,
--         teacher_set_points_settings, award_participation
--   Trigger: correct poll answer -> points_correct, once per (poll, student)
--
-- Conventions follow migration-live-room-fixes.sql: approved-aware SECURITY
-- DEFINER helpers (is_session_teacher / is_admitted_participant, identical
-- signatures and bodies so CREATE OR REPLACE is safe), RLS enabled but not
-- forced, Arabic exception messages, realtime publication guard.
--
-- Semantics worth knowing:
--   * Balances never go negative. teacher_adjust_points floors the session
--     balance at 0 and applies the *actual* session change to total_points
--     (also floored at 0), so deducting more than a student earned in this
--     session cannot eat points earned in other sessions.
--   * award_participation is a no-op (awarded=false, no error) when points
--     are disabled or the last participation award was <= 60 seconds ago,
--     so the client may call it blindly. A successful award consumes the
--     cooldown even when points_participation = 0.
--   * A correct poll answer awards at most once per (poll, student): a
--     wrong first answer followed by a correct update still awards; a
--     correct answer while points are disabled records no award, so
--     enabling points and re-submitting the answer would then award.
--   * No direct writes: authenticated/anon get SELECT only on the two new
--     tables (RLS-scoped), and a guard trigger stops a student inflating
--     profiles.total_points through the profiles_update_own policy. All
--     writes go through the SECURITY DEFINER RPCs / poll trigger below,
--     which set the transaction-local nb.bypass_points_guard flag (same
--     pattern as nb.bypass_participant_guard in the live-room migration).
-- =============================================================================

BEGIN;

-- Let this migration's own repair UPDATEs pass the total_points guard
-- trigger on re-runs (transaction-local; dies at COMMIT).
DO $$
BEGIN
  PERFORM set_config('nb.bypass_points_guard', '1', true);
END;
$$;

-- =============================================================================
-- 1. Columns on existing tables
-- =============================================================================

-- account_status is repaired too: the approved-aware helpers below read it,
-- and a database that only ever ran schema.sql does not have it yet.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS total_points integer NOT NULL DEFAULT 0;

UPDATE public.profiles
SET total_points = GREATEST(COALESCE(total_points, 0), 0)
WHERE total_points IS NULL OR total_points < 0;

ALTER TABLE public.profiles
  ALTER COLUMN total_points SET DEFAULT 0,
  ALTER COLUMN total_points SET NOT NULL;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_total_points_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_total_points_check CHECK (total_points >= 0);

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS points_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS points_correct integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS points_participation integer NOT NULL DEFAULT 2;

UPDATE public.sessions
SET points_enabled = COALESCE(points_enabled, true),
    points_correct = LEAST(1000, GREATEST(0, COALESCE(points_correct, 10))),
    points_participation = LEAST(1000, GREATEST(0, COALESCE(points_participation, 2)))
WHERE points_enabled IS NULL
   OR points_correct IS NULL OR points_correct NOT BETWEEN 0 AND 1000
   OR points_participation IS NULL OR points_participation NOT BETWEEN 0 AND 1000;

ALTER TABLE public.sessions
  ALTER COLUMN points_enabled SET DEFAULT true,
  ALTER COLUMN points_enabled SET NOT NULL,
  ALTER COLUMN points_correct SET DEFAULT 10,
  ALTER COLUMN points_correct SET NOT NULL,
  ALTER COLUMN points_participation SET DEFAULT 2,
  ALTER COLUMN points_participation SET NOT NULL;

ALTER TABLE public.sessions
  DROP CONSTRAINT IF EXISTS sessions_points_correct_check;
ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_points_correct_check
  CHECK (points_correct BETWEEN 0 AND 1000);

ALTER TABLE public.sessions
  DROP CONSTRAINT IF EXISTS sessions_points_participation_check;
ALTER TABLE public.sessions
  ADD CONSTRAINT sessions_points_participation_check
  CHECK (points_participation BETWEEN 0 AND 1000);

-- =============================================================================
-- 2. New tables
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.session_points (
  session_id uuid NOT NULL,
  student_id uuid NOT NULL,
  points integer NOT NULL DEFAULT 0,
  last_participation_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT session_points_pkey PRIMARY KEY (session_id, student_id),
  CONSTRAINT session_points_session_id_fkey
    FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE,
  CONSTRAINT session_points_student_id_fkey
    FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
  CONSTRAINT session_points_points_check CHECK (points >= 0)
);

CREATE TABLE IF NOT EXISTS public.poll_point_awards (
  poll_id uuid NOT NULL,
  student_id uuid NOT NULL,
  points integer NOT NULL DEFAULT 0,
  CONSTRAINT poll_point_awards_pkey PRIMARY KEY (poll_id, student_id),
  CONSTRAINT poll_point_awards_poll_id_fkey
    FOREIGN KEY (poll_id) REFERENCES public.polls(id) ON DELETE CASCADE,
  CONSTRAINT poll_point_awards_student_id_fkey
    FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
  CONSTRAINT poll_point_awards_points_check CHECK (points >= 0)
);

-- Repair drift if either table already existed in a partial shape.
ALTER TABLE public.session_points
  ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_participation_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

UPDATE public.session_points
SET points = GREATEST(COALESCE(points, 0), 0),
    updated_at = COALESCE(updated_at, now())
WHERE points IS NULL OR points < 0 OR updated_at IS NULL;

ALTER TABLE public.session_points
  ALTER COLUMN session_id SET NOT NULL,
  ALTER COLUMN student_id SET NOT NULL,
  ALTER COLUMN points SET DEFAULT 0,
  ALTER COLUMN points SET NOT NULL,
  ALTER COLUMN updated_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET NOT NULL;

ALTER TABLE public.session_points
  DROP CONSTRAINT IF EXISTS session_points_points_check;
ALTER TABLE public.session_points
  ADD CONSTRAINT session_points_points_check CHECK (points >= 0);

ALTER TABLE public.poll_point_awards
  ADD COLUMN IF NOT EXISTS points integer NOT NULL DEFAULT 0;

UPDATE public.poll_point_awards
SET points = GREATEST(COALESCE(points, 0), 0)
WHERE points IS NULL OR points < 0;

ALTER TABLE public.poll_point_awards
  ALTER COLUMN poll_id SET NOT NULL,
  ALTER COLUMN student_id SET NOT NULL,
  ALTER COLUMN points SET DEFAULT 0,
  ALTER COLUMN points SET NOT NULL;

ALTER TABLE public.poll_point_awards
  DROP CONSTRAINT IF EXISTS poll_point_awards_points_check;
ALTER TABLE public.poll_point_awards
  ADD CONSTRAINT poll_point_awards_points_check CHECK (points >= 0);

-- PK / FK guards for a pre-existing table created without them.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.session_points'::regclass AND contype = 'p'
  ) THEN
    ALTER TABLE public.session_points
      ADD CONSTRAINT session_points_pkey PRIMARY KEY (session_id, student_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.session_points'::regclass
      AND conname = 'session_points_session_id_fkey'
  ) THEN
    ALTER TABLE public.session_points
      ADD CONSTRAINT session_points_session_id_fkey
      FOREIGN KEY (session_id) REFERENCES public.sessions(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.session_points'::regclass
      AND conname = 'session_points_student_id_fkey'
  ) THEN
    ALTER TABLE public.session_points
      ADD CONSTRAINT session_points_student_id_fkey
      FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.poll_point_awards'::regclass AND contype = 'p'
  ) THEN
    ALTER TABLE public.poll_point_awards
      ADD CONSTRAINT poll_point_awards_pkey PRIMARY KEY (poll_id, student_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.poll_point_awards'::regclass
      AND conname = 'poll_point_awards_poll_id_fkey'
  ) THEN
    ALTER TABLE public.poll_point_awards
      ADD CONSTRAINT poll_point_awards_poll_id_fkey
      FOREIGN KEY (poll_id) REFERENCES public.polls(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.poll_point_awards'::regclass
      AND conname = 'poll_point_awards_student_id_fkey'
  ) THEN
    ALTER TABLE public.poll_point_awards
      ADD CONSTRAINT poll_point_awards_student_id_fkey
      FOREIGN KEY (student_id) REFERENCES public.profiles(id) ON DELETE CASCADE;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_session_points_student_id
  ON public.session_points(student_id);
CREATE INDEX IF NOT EXISTS idx_poll_point_awards_student_id
  ON public.poll_point_awards(student_id);

-- =============================================================================
-- 3. Helper functions (approved-aware, SECURITY DEFINER to avoid RLS
--    recursion). Bodies/signatures are identical to
--    migration-live-room-fixes.sql, so CREATE OR REPLACE is safe whether
--    or not that migration has already run.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.is_teacher(target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_user_id
      AND p.role = 'teacher'
      AND p.account_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_approved_student(target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_user_id
      AND p.role = 'student'
      AND p.account_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_session_teacher(
  target_session_id uuid,
  target_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sessions s
    WHERE s.id = target_session_id
      AND s.teacher_id = target_user_id
      AND public.is_teacher(target_user_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admitted_participant(
  target_session_id uuid,
  target_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.session_participants sp
    WHERE sp.session_id = target_session_id
      AND sp.user_id = target_user_id
      AND sp.status = 'admitted'
      AND public.is_approved_student(target_user_id)
  );
$$;

-- Helpers are used inside RLS policies, so `authenticated` needs EXECUTE.
-- Never expose them to PUBLIC/anon. (service_role kept per the existing
-- live-room convention; the points RPCs in section 6 are authenticated-only.)
REVOKE ALL ON FUNCTION public.is_teacher(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_approved_student(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_session_teacher(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admitted_participant(uuid, uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_teacher(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_approved_student(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_session_teacher(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admitted_participant(uuid, uuid) TO authenticated, service_role;

-- =============================================================================
-- 4. RLS + grants: students read their own rows, the session teacher reads
--    their session's rows, nobody writes directly.
-- =============================================================================

ALTER TABLE public.session_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_point_awards ENABLE ROW LEVEL SECURITY;

-- Never FORCE, so the SECURITY DEFINER RPCs/trigger (owned by postgres)
-- keep bypassing RLS while doing the writes.
ALTER TABLE public.session_points NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.poll_point_awards NO FORCE ROW LEVEL SECURITY;

-- Drop every existing policy on these tables (drifted permissive ones
-- included), then recreate the secure set.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT policyname, tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('session_points', 'poll_point_awards')
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END;
$$;

CREATE POLICY session_points_select_own_or_teacher
  ON public.session_points FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_session_teacher(session_id, auth.uid())
  );

CREATE POLICY poll_point_awards_select_own_or_teacher
  ON public.poll_point_awards FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.polls p
      WHERE p.id = poll_point_awards.poll_id
        AND public.is_session_teacher(p.session_id, auth.uid())
    )
  );

-- No INSERT/UPDATE/DELETE policies exist, and the write privileges are
-- revoked at grant level too: writes only happen inside the SECURITY
-- DEFINER RPCs / poll trigger. anon gets nothing at all.
REVOKE ALL ON TABLE public.session_points, public.poll_point_awards
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.session_points, public.poll_point_awards
  TO authenticated;
GRANT ALL ON TABLE public.session_points, public.poll_point_awards
  TO service_role;

-- =============================================================================
-- 5. Guard: profiles.total_points is not directly writable.
--    profiles_update_own (live-room migration) pins role/account_status
--    but would otherwise let a student set their own total_points.
--    Privilege is decided from auth.role()/session_user + the
--    transaction-local bypass flag our RPCs set, NOT current_user (inside
--    a SECURITY DEFINER function current_user is the owner).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_profile_total_points()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF COALESCE(current_setting('nb.bypass_points_guard', true), '') = '1'
     OR auth.role() = 'service_role'
     OR session_user IN ('postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- New profiles always start at 0, whoever creates the row.
    NEW.total_points := 0;
    RETURN NEW;
  END IF;

  IF NEW.total_points IS DISTINCT FROM OLD.total_points THEN
    RAISE EXCEPTION 'لا يمكن تعديل إجمالي النقاط مباشرة' USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_total_points ON public.profiles;
CREATE TRIGGER trg_profiles_guard_total_points
  BEFORE INSERT OR UPDATE OF total_points ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_profile_total_points();

REVOKE ALL ON FUNCTION public.guard_profile_total_points()
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 6. SECURITY DEFINER RPCs (auth-checked, Arabic errors)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 6.1 get_my_points — admitted student or the session teacher.
--     Lazily creates the student's session_points row so the client has a
--     row to subscribe to over realtime. Teachers get their own profile
--     total and a session_points of 0 (no row is created for them).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_points(p_session_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_is_teacher boolean;
  v_session_points integer;
  v_total_points integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الحصة مفقود';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  v_is_teacher := public.is_session_teacher(p_session_id, v_uid);
  IF NOT v_is_teacher
     AND NOT public.is_admitted_participant(p_session_id, v_uid) THEN
    RAISE EXCEPTION 'يجب أن تكون مقبولاً في الحصة أو معلمها لعرض النقاط'
      USING ERRCODE = '42501';
  END IF;

  IF NOT v_is_teacher THEN
    INSERT INTO public.session_points (session_id, student_id)
    VALUES (p_session_id, v_uid)
    ON CONFLICT (session_id, student_id) DO NOTHING;
  END IF;

  SELECT COALESCE((
           SELECT sp.points FROM public.session_points sp
           WHERE sp.session_id = p_session_id AND sp.student_id = v_uid
         ), 0),
         COALESCE((
           SELECT p.total_points FROM public.profiles p WHERE p.id = v_uid
         ), 0)
  INTO v_session_points, v_total_points;

  RETURN jsonb_build_object(
    'session_points', v_session_points,
    'total_points', v_total_points,
    'points_enabled', v_session.points_enabled,
    'points_correct', v_session.points_correct,
    'points_participation', v_session.points_participation
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6.2 teacher_adjust_points — session teacher (owner) only.
--     p_student_id NULL adjusts every admitted student. Session balance is
--     floored at 0; total_points moves by the actual session change and is
--     also floored at 0. Works whether or not points_enabled is on
--     (manual teacher adjustment). Returns per-student results, plus
--     top-level student_id/session_points/total_points/applied_delta when
--     a single student was adjusted.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teacher_adjust_points(
  p_session_id uuid,
  p_student_id uuid,
  p_delta integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target record;
  v_new_session_points integer;
  v_applied_delta integer;
  v_new_total_points integer;
  v_students jsonb := '[]'::jsonb;
  v_single jsonb := '{}'::jsonb;
  v_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الحصة مفقود';
  END IF;
  IF p_delta IS NULL THEN
    RAISE EXCEPTION 'قيمة تعديل النقاط مفقودة';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = p_session_id) THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF NOT public.is_session_teacher(p_session_id, v_uid) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تعديل نقاط هذه الحصة'
      USING ERRCODE = '42501';
  END IF;

  IF p_student_id IS NOT NULL
     AND NOT public.is_admitted_participant(p_session_id, p_student_id) THEN
    RAISE EXCEPTION 'الطالب غير مقبول في هذه الحصة';
  END IF;

  PERFORM set_config('nb.bypass_points_guard', '1', true);

  -- Make sure every target has a balance row before locking/updating.
  INSERT INTO public.session_points (session_id, student_id)
  SELECT p_session_id, sp.user_id
  FROM public.session_participants sp
  JOIN public.profiles pr ON pr.id = sp.user_id
  WHERE sp.session_id = p_session_id
    AND sp.status = 'admitted'
    AND pr.role = 'student'
    AND pr.account_status = 'approved'
    AND (p_student_id IS NULL OR sp.user_id = p_student_id)
  ON CONFLICT (session_id, student_id) DO NOTHING;

  FOR v_target IN
    SELECT sp.student_id,
           sp.points AS session_points,
           pr.total_points
    FROM public.session_points sp
    JOIN public.profiles pr ON pr.id = sp.student_id
    JOIN public.session_participants part
      ON part.session_id = sp.session_id
     AND part.user_id = sp.student_id
    WHERE sp.session_id = p_session_id
      AND part.status = 'admitted'
      AND pr.role = 'student'
      AND pr.account_status = 'approved'
      AND (p_student_id IS NULL OR sp.student_id = p_student_id)
    ORDER BY sp.student_id
    FOR UPDATE OF sp, pr
  LOOP
    v_new_session_points := LEAST(
      2147483647::bigint,
      GREATEST(0::bigint, v_target.session_points::bigint + p_delta::bigint)
    )::integer;
    v_applied_delta := v_new_session_points - v_target.session_points;
    v_new_total_points := LEAST(
      2147483647::bigint,
      GREATEST(0::bigint, v_target.total_points::bigint + v_applied_delta::bigint)
    )::integer;

    UPDATE public.session_points
    SET points = v_new_session_points,
        updated_at = now()
    WHERE session_id = p_session_id
      AND student_id = v_target.student_id;

    UPDATE public.profiles
    SET total_points = v_new_total_points
    WHERE id = v_target.student_id;

    v_count := v_count + 1;
    v_single := jsonb_build_object(
      'student_id', v_target.student_id,
      'session_points', v_new_session_points,
      'total_points', v_new_total_points,
      'applied_delta', v_applied_delta
    );
    v_students := v_students || jsonb_build_array(v_single);
  END LOOP;

  RETURN jsonb_build_object(
    'session_id', p_session_id,
    'delta', p_delta,
    'adjusted_count', v_count,
    'students', v_students
  ) || CASE WHEN p_student_id IS NOT NULL THEN v_single ELSE '{}'::jsonb END;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6.3 teacher_set_points_settings — session teacher (owner) only.
--     All three values are required (NULL is an error, not "keep current").
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teacher_set_points_settings(
  p_session_id uuid,
  p_enabled boolean,
  p_correct integer,
  p_participation integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الحصة مفقود';
  END IF;
  IF p_enabled IS NULL OR p_correct IS NULL OR p_participation IS NULL THEN
    RAISE EXCEPTION 'إعدادات النقاط غير مكتملة';
  END IF;
  IF p_correct NOT BETWEEN 0 AND 1000
     OR p_participation NOT BETWEEN 0 AND 1000 THEN
    RAISE EXCEPTION 'قيمة النقاط يجب أن تكون بين 0 و1000';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = p_session_id) THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF NOT public.is_session_teacher(p_session_id, v_uid) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تعديل إعدادات نقاط هذه الحصة'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.sessions
  SET points_enabled = p_enabled,
      points_correct = p_correct,
      points_participation = p_participation
  WHERE id = p_session_id
  RETURNING * INTO v_session;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'points_enabled', v_session.points_enabled,
    'points_correct', v_session.points_correct,
    'points_participation', v_session.points_participation
  );
END;
$$;

-- -----------------------------------------------------------------------------
-- 6.4 award_participation — admitted student only, for themselves.
--     Adds points_participation when points are enabled and the previous
--     participation award is more than 60 seconds old (or never happened).
--     Disabled / still cooling down is awarded=false, not an error.
--     p_reason is free-form client context (e.g. 'chat', 'hand_raise');
--     it is echoed back, not stored.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.award_participation(
  p_session_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_row public.session_points%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_awarded boolean := false;
  v_points_awarded integer := 0;
  v_total_points integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الحصة مفقود';
  END IF;
  IF p_reason IS NOT NULL AND char_length(p_reason) > 200 THEN
    RAISE EXCEPTION 'سبب منح النقاط طويل جداً';
  END IF;

  SELECT * INTO v_session
  FROM public.sessions s
  WHERE s.id = p_session_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF NOT public.is_admitted_participant(p_session_id, v_uid) THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة أولاً لمنح نقاط المشاركة'
      USING ERRCODE = '42501';
  END IF;

  -- Hold the participant row so a concurrent kick cannot slip between the
  -- admission check and the award.
  PERFORM 1
  FROM public.session_participants sp
  WHERE sp.session_id = p_session_id
    AND sp.user_id = v_uid
    AND sp.status = 'admitted'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة أولاً لمنح نقاط المشاركة'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.session_points (session_id, student_id)
  VALUES (p_session_id, v_uid)
  ON CONFLICT (session_id, student_id) DO NOTHING;

  -- Row lock serialises concurrent calls so the 60s cooldown cannot be
  -- raced by two simultaneous requests.
  SELECT * INTO v_row
  FROM public.session_points sp
  WHERE sp.session_id = p_session_id
    AND sp.student_id = v_uid
  FOR UPDATE;

  IF v_session.points_enabled
     AND (v_row.last_participation_at IS NULL
          OR v_row.last_participation_at < v_now - interval '60 seconds') THEN
    v_awarded := true;
    v_points_awarded := v_session.points_participation;

    PERFORM set_config('nb.bypass_points_guard', '1', true);

    UPDATE public.session_points
    SET points = LEAST(
          2147483647::bigint,
          points::bigint + v_points_awarded::bigint
        )::integer,
        last_participation_at = v_now,
        updated_at = now()
    WHERE session_id = p_session_id
      AND student_id = v_uid
    RETURNING * INTO v_row;

    UPDATE public.profiles
    SET total_points = LEAST(
          2147483647::bigint,
          total_points::bigint + v_points_awarded::bigint
        )::integer
    WHERE id = v_uid
    RETURNING total_points INTO v_total_points;
  ELSE
    SELECT p.total_points INTO v_total_points
    FROM public.profiles p
    WHERE p.id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'awarded', v_awarded,
    'points_awarded', v_points_awarded,
    'session_points', v_row.points,
    'total_points', COALESCE(v_total_points, 0),
    'points_enabled', v_session.points_enabled,
    'points_correct', v_session.points_correct,
    'points_participation', v_session.points_participation,
    'last_participation_at', v_row.last_participation_at,
    'next_participation_at', CASE
      WHEN v_row.last_participation_at IS NULL THEN NULL
      ELSE v_row.last_participation_at + interval '60 seconds'
    END,
    'reason', p_reason
  );
END;
$$;

-- RPCs are callable by signed-in users only (auth is checked inside each
-- one); never PUBLIC/anon, and not service_role (it has no auth.uid(), so
-- these would only raise anyway).
REVOKE ALL ON FUNCTION public.get_my_points(uuid)
  FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.teacher_adjust_points(uuid, uuid, integer)
  FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.teacher_set_points_settings(uuid, boolean, integer, integer)
  FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.award_participation(uuid, text)
  FROM PUBLIC, anon, service_role;

GRANT EXECUTE ON FUNCTION public.get_my_points(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.teacher_adjust_points(uuid, uuid, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.teacher_set_points_settings(uuid, boolean, integer, integer)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.award_participation(uuid, text)
  TO authenticated;

-- =============================================================================
-- 7. Poll trigger: correct answer -> points_correct, once per (poll, student)
--    polls.options is [{label, isCorrect}, ...] and
--    poll_responses.selected_options is a jsonb array of 0-based option
--    indexes (numeric strings are tolerated too).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.award_poll_correct_points()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_poll public.polls%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_is_correct boolean;
  v_award_points integer;
BEGIN
  IF NEW.selected_options IS NULL
     OR jsonb_typeof(NEW.selected_options) <> 'array' THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_poll FROM public.polls p WHERE p.id = NEW.poll_id;
  IF NOT FOUND OR v_poll.session_id IS DISTINCT FROM NEW.session_id THEN
    RETURN NEW;
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = v_poll.session_id;
  IF NOT FOUND OR NOT v_session.points_enabled THEN
    RETURN NEW;
  END IF;

  IF v_poll.options IS NULL OR jsonb_typeof(v_poll.options) <> 'array' THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_poll.options) WITH ORDINALITY AS o(opt, ord)
    WHERE lower(COALESCE(o.opt ->> 'isCorrect', 'false'))
            IN ('true', 't', 'yes', '1')
      AND (
        NEW.selected_options @> jsonb_build_array((o.ord - 1)::integer)
        OR NEW.selected_options @> jsonb_build_array((o.ord - 1)::text)
      )
  ) INTO v_is_correct;

  IF NOT v_is_correct THEN
    RETURN NEW;
  END IF;

  -- The PK insert is the once-only gate: a prior award (even a 0-point
  -- one) makes this a no-op, including under concurrent updates.
  INSERT INTO public.poll_point_awards (poll_id, student_id, points)
  VALUES (NEW.poll_id, NEW.student_id, v_session.points_correct)
  ON CONFLICT (poll_id, student_id) DO NOTHING
  RETURNING points INTO v_award_points;

  IF v_award_points IS NULL THEN
    RETURN NEW;
  END IF;

  PERFORM set_config('nb.bypass_points_guard', '1', true);

  INSERT INTO public.session_points (session_id, student_id, points, updated_at)
  VALUES (v_poll.session_id, NEW.student_id, v_award_points, now())
  ON CONFLICT (session_id, student_id) DO UPDATE
  SET points = LEAST(
        2147483647::bigint,
        session_points.points::bigint + EXCLUDED.points::bigint
      )::integer,
      updated_at = now();

  UPDATE public.profiles
  SET total_points = LEAST(
        2147483647::bigint,
        total_points::bigint + v_award_points::bigint
      )::integer
  WHERE id = NEW.student_id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_poll_responses_award_points ON public.poll_responses;
CREATE TRIGGER trg_poll_responses_award_points
  AFTER INSERT OR UPDATE ON public.poll_responses
  FOR EACH ROW
  EXECUTE FUNCTION public.award_poll_correct_points();

REVOKE ALL ON FUNCTION public.award_poll_correct_points()
  FROM PUBLIC, anon, authenticated, service_role;

-- =============================================================================
-- 8. Realtime: session_points in supabase_realtime + full replica identity
--    (so UPDATE payloads carry the old row for balance animations).
-- =============================================================================

ALTER TABLE public.session_points REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'supabase_realtime publication not found; skipping realtime setup';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'session_points'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.session_points;
  END IF;
END;
$$;

COMMIT;

-- =============================================================================
-- 9. Verify (read-only; run after the migration)
-- =============================================================================

-- 9.1 New columns with defaults / nullability.
SELECT table_name, column_name, data_type, column_default, is_nullable
FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'profiles' AND column_name = 'total_points')
    OR (table_name = 'sessions'
        AND column_name IN ('points_enabled', 'points_correct', 'points_participation'))
    OR table_name IN ('session_points', 'poll_point_awards'))
ORDER BY table_name, ordinal_position;

-- 9.2 RLS enabled, not forced; expect exactly one SELECT policy per table.
SELECT c.relname AS table_name,
       c.relrowsecurity AS rls_enabled,
       c.relforcerowsecurity AS rls_forced,
       c.relreplident AS replica_identity
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace
  AND c.relname IN ('session_points', 'poll_point_awards')
ORDER BY c.relname;

SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('session_points', 'poll_point_awards')
ORDER BY tablename, policyname;

-- 9.3 Table grants (expect authenticated = SELECT only, no anon/PUBLIC rows).
SELECT table_name, grantee,
       string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN ('session_points', 'poll_point_awards')
  AND grantee IN ('authenticated', 'service_role', 'anon', 'PUBLIC')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- 9.4 RPCs exist, are SECURITY DEFINER, executable by authenticated only.
SELECT p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       pg_get_function_result(p.oid) AS returns,
       p.prosecdef AS security_definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'get_my_points', 'teacher_adjust_points',
    'teacher_set_points_settings', 'award_participation'
  )
ORDER BY p.proname, arguments;

-- 9.5 Triggers present.
SELECT tgname AS trigger_name, tgrelid::regclass AS on_table
FROM pg_trigger
WHERE tgname IN ('trg_poll_responses_award_points', 'trg_profiles_guard_total_points')
  AND NOT tgisinternal
ORDER BY tgname;

-- 9.6 Realtime publication membership (expect session_points).
SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
  AND tablename = 'session_points';
