-- =============================================================================
-- Nagy-Space — Live Room Fixes (admit / permissions / follow / chat / polls /
-- waiting-room names)
-- Run in Supabase SQL Editor (project: nagy-space). Idempotent; safe to re-run.
-- No data is deleted. This file only repairs drifted grants, RLS policies,
-- helper functions, realtime publication membership, and adds SECURITY
-- DEFINER RPCs the client can call instead of relying on direct table writes
-- (which silently affected 0 rows / failed RLS on the live database).
--
-- Assumes the core tables already exist: profiles, groups, group_members,
-- sessions, session_participants, polls, poll_responses, chat_messages.
-- Policy-related columns are added IF NOT EXISTS so a drifted live DB that
-- is missing one of them is repaired instead of aborting the migration.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. Repair drifted columns (only the ones the live-room features depend on)
-- =============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS avatar_url text;

-- profiles.role must allow 'admin' (older live DBs may still have the
-- teacher/student-only check from the original schema).
DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT c.conname
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE n.nspname = 'public'
      AND t.relname = 'profiles'
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ~* '\yrole\y'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('admin', 'teacher', 'student'));

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS requires_coupon boolean NOT NULL DEFAULT false;

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS scheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS media_provider text NOT NULL DEFAULT 'p2p',
  ADD COLUMN IF NOT EXISTS daily_room_url text,
  ADD COLUMN IF NOT EXISTS waiting_room_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS students_can_draw boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS allowed_tools jsonb NOT NULL DEFAULT '["selection","hand","laser"]'::jsonb,
  ADD COLUMN IF NOT EXISTS chat_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS follow_teacher boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS requires_coupon boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.session_participants
  ADD COLUMN IF NOT EXISTS can_draw_override boolean,
  ADD COLUMN IF NOT EXISTS allowed_tools_override jsonb,
  ADD COLUMN IF NOT EXISTS mic_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cam_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS screen_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS admitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS left_at timestamptz,
  ADD COLUMN IF NOT EXISTS total_seconds integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_consumed boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.polls
  ADD COLUMN IF NOT EXISTS allow_multiple boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz;

-- =============================================================================
-- 2. Helper functions (approved-aware, SECURITY DEFINER to avoid RLS recursion)
--    Signatures match the existing ones so CREATE OR REPLACE is safe.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role FROM public.profiles p WHERE p.id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.get_my_account_status()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.account_status FROM public.profiles p WHERE p.id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_admin(target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_user_id
      AND p.role = 'admin'
      AND p.account_status = 'approved'
  );
$$;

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

CREATE OR REPLACE FUNCTION public.is_approved_user(target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles p
    WHERE p.id = target_user_id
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

CREATE OR REPLACE FUNCTION public.is_session_participant(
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
  );
$$;

CREATE OR REPLACE FUNCTION public.is_group_teacher(
  target_group_id uuid,
  target_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.groups g
    WHERE g.id = target_group_id
      AND g.teacher_id = target_user_id
      AND public.is_teacher(target_user_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.is_group_member(
  target_group_id uuid,
  target_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = target_group_id
      AND gm.student_id = target_user_id
  );
$$;

-- Helpers are used inside RLS policies, so `authenticated` needs EXECUTE.
-- Never expose them to PUBLIC/anon.
REVOKE ALL ON FUNCTION public.get_my_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_account_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_teacher(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_approved_student(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_approved_user(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_session_teacher(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admitted_participant(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_session_participant(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_group_teacher(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_group_member(uuid, uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_my_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_my_account_status() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_teacher(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_approved_student(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_approved_user(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_session_teacher(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admitted_participant(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_session_participant(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_group_teacher(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_group_member(uuid, uuid) TO authenticated, service_role;

-- =============================================================================
-- 3. Table grants (the likely root cause: missing grants make PostgREST
--    updates/inserts fail or silently touch 0 rows under RLS)
-- =============================================================================

GRANT USAGE ON SCHEMA public TO authenticated, service_role;

REVOKE ALL ON TABLE
  public.sessions,
  public.session_participants,
  public.polls,
  public.poll_responses,
  public.chat_messages,
  public.profiles
FROM PUBLIC, anon;

-- RLS below is what actually scopes every row; the grant only opens the door.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.sessions,
  public.session_participants,
  public.polls,
  public.poll_responses,
  public.chat_messages
TO authenticated;

-- profiles: read-only for authenticated at grant level is NOT enough for the
-- existing "edit my profile" flow, so allow UPDATE too and let the policies
-- (own row only / admin) scope it. No INSERT/DELETE for authenticated:
-- profile rows are created by the auth trigger, deleted via auth.users.
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;

GRANT ALL ON TABLE
  public.sessions,
  public.session_participants,
  public.polls,
  public.poll_responses,
  public.chat_messages,
  public.profiles
TO service_role;

-- =============================================================================
-- 4. RLS: enable (never FORCE, so SECURITY DEFINER helpers/RPCs owned by
--    postgres keep bypassing RLS), drop every existing policy on these tables
--    (drifted/unknown permissive policies included), then recreate the
--    secure set.
-- =============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.profiles NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.sessions NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.session_participants NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.polls NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.poll_responses NO FORCE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages NO FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT policyname, tablename
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'profiles', 'sessions', 'session_participants',
        'polls', 'poll_responses', 'chat_messages'
      )
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', r.policyname, r.tablename);
  END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 4.1 profiles — self, admin, the session/group teacher (this is what lets
--     the teacher see real waiting-room names), approved students seeing
--     their teacher and admitted co-participants.
-- -----------------------------------------------------------------------------
CREATE POLICY profiles_select_related
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.is_admin(auth.uid())
    OR (
      public.is_teacher(auth.uid())
      AND (
        EXISTS (
          SELECT 1
          FROM public.session_participants sp
          JOIN public.sessions s ON s.id = sp.session_id
          WHERE sp.user_id = profiles.id
            AND s.teacher_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
          FROM public.group_members gm
          JOIN public.groups g ON g.id = gm.group_id
          WHERE gm.student_id = profiles.id
            AND g.teacher_id = auth.uid()
        )
      )
    )
    OR (
      public.is_approved_student(auth.uid())
      AND (
        EXISTS (
          SELECT 1
          FROM public.sessions s
          JOIN public.session_participants sp ON sp.session_id = s.id
          WHERE s.teacher_id = profiles.id
            AND sp.user_id = auth.uid()
            AND sp.status IN ('waiting', 'admitted')
        )
        OR EXISTS (
          SELECT 1
          FROM public.groups g
          JOIN public.group_members gm ON gm.group_id = g.id
          WHERE g.teacher_id = profiles.id
            AND gm.student_id = auth.uid()
        )
        OR EXISTS (
          SELECT 1
          FROM public.session_participants sp_other
          JOIN public.session_participants sp_me
            ON sp_me.session_id = sp_other.session_id
          WHERE sp_other.user_id = profiles.id
            AND sp_other.status = 'admitted'
            AND sp_me.user_id = auth.uid()
            AND sp_me.status = 'admitted'
        )
      )
    )
  );

CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = public.get_my_role()
    AND account_status = public.get_my_account_status()
  );

CREATE POLICY profiles_update_admin
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_admin(auth.uid()) AND role <> 'admin')
  WITH CHECK (public.is_admin(auth.uid()) AND role IN ('teacher', 'student'));

-- -----------------------------------------------------------------------------
-- 4.2 sessions — own teacher or admin writes; participants/group members read.
-- -----------------------------------------------------------------------------
CREATE POLICY sessions_select_scoped
  ON public.sessions FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR (
      public.is_approved_student(auth.uid())
      AND (
        public.is_session_participant(id, auth.uid())
        OR (group_id IS NOT NULL AND public.is_group_member(group_id, auth.uid()))
      )
    )
  );

CREATE POLICY sessions_insert_teacher
  ON public.sessions FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_teacher(auth.uid())
      AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
    )
  );

CREATE POLICY sessions_update_teacher_or_admin
  ON public.sessions FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  )
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_teacher(auth.uid())
      AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
    )
  );

CREATE POLICY sessions_delete_teacher_or_admin
  ON public.sessions FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  );

-- -----------------------------------------------------------------------------
-- 4.3 session_participants — session teacher/admin manage everyone (admit,
--     reject, kick, permission overrides); a student sees/updates only their
--     own row (field-level limits enforced by the guard trigger in §5);
--     admitted students see the admitted roster.
-- -----------------------------------------------------------------------------
CREATE POLICY session_participants_select_scoped
  ON public.session_participants FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR (
      public.is_approved_student(auth.uid())
      AND (
        user_id = auth.uid()
        OR (
          status = 'admitted'
          AND public.is_admitted_participant(session_id, auth.uid())
        )
      )
    )
  );

CREATE POLICY session_participants_insert_scoped
  ON public.session_participants FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR (user_id = auth.uid() AND public.is_approved_student(auth.uid()))
  );

CREATE POLICY session_participants_update_scoped
  ON public.session_participants FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR (
      user_id = auth.uid()
      AND status = 'admitted'
      AND public.is_approved_student(auth.uid())
    )
  )
  WITH CHECK (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR (
      user_id = auth.uid()
      AND status = 'admitted'
      AND public.is_approved_student(auth.uid())
    )
  );

CREATE POLICY session_participants_delete_scoped
  ON public.session_participants FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR user_id = auth.uid()
  );

-- -----------------------------------------------------------------------------
-- 4.4 polls — session teacher/admin write; admitted students read.
-- -----------------------------------------------------------------------------
CREATE POLICY polls_select_scoped
  ON public.polls FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

CREATE POLICY polls_insert_teacher_or_admin
  ON public.polls FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  );

CREATE POLICY polls_update_teacher_or_admin
  ON public.polls FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  )
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (
      teacher_id = auth.uid()
      AND public.is_session_teacher(session_id, auth.uid())
    )
  );

CREATE POLICY polls_delete_teacher_or_admin
  ON public.polls FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 4.5 poll_responses — admitted student answers as themselves, only on an
--     active poll that belongs to that session; teacher/admin read all.
-- -----------------------------------------------------------------------------
CREATE POLICY poll_responses_select_scoped
  ON public.poll_responses FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR (student_id = auth.uid() AND public.is_approved_student(auth.uid()))
  );

CREATE POLICY poll_responses_insert_admitted_student
  ON public.poll_responses FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.polls p
      WHERE p.id = poll_responses.poll_id
        AND p.session_id = poll_responses.session_id
        AND p.is_active = true
    )
  );

CREATE POLICY poll_responses_update_own
  ON public.poll_responses FOR UPDATE
  TO authenticated
  USING (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
  )
  WITH CHECK (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.polls p
      WHERE p.id = poll_responses.poll_id
        AND p.session_id = poll_responses.session_id
        AND p.is_active = true
    )
  );

CREATE POLICY poll_responses_delete_teacher_or_admin
  ON public.poll_responses FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 4.6 chat_messages — teacher/admin/admitted read; sender must be the caller;
--     students additionally need chat_enabled and a non-ended session.
--     No UPDATE policy: messages are immutable.
-- -----------------------------------------------------------------------------
CREATE POLICY chat_messages_select_scoped
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

CREATE POLICY chat_messages_insert_scoped
  ON public.chat_messages FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND (
      public.is_admin(auth.uid())
      OR public.is_session_teacher(session_id, auth.uid())
      OR (
        public.is_admitted_participant(session_id, auth.uid())
        AND EXISTS (
          SELECT 1 FROM public.sessions s
          WHERE s.id = chat_messages.session_id
            AND s.chat_enabled = true
            AND s.status <> 'ended'
        )
      )
    )
  );

CREATE POLICY chat_messages_delete_scoped
  ON public.chat_messages FOR DELETE
  TO authenticated
  USING (
    sender_id = auth.uid()
    OR public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- =============================================================================
-- 5. Guard triggers (recreated so a drifted/missing trigger cannot let a
--    student self-admit or self-grant permissions via a direct table write,
--    and so admin writes are not blocked).
--    NOTE: privilege is decided from auth.uid()/auth.role()/session_user,
--    NOT current_user — inside a SECURITY DEFINER trigger current_user is
--    the function owner, which made the old guard a no-op.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_session_participant_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_is_privileged boolean;
  v_session public.sessions%ROWTYPE;
  v_group public.groups%ROWTYPE;
  v_has_session_grant boolean := false;
  v_has_group_grant boolean := false;
  v_needs_payment boolean := false;
BEGIN
  IF COALESCE(current_setting('nb.bypass_participant_guard', true), '') = '1' THEN
    RETURN NEW;
  END IF;
  v_is_privileged :=
    auth.role() = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR public.is_admin(v_uid)
    OR public.is_session_teacher(NEW.session_id, v_uid);

  IF v_is_privileged THEN
    RETURN NEW;
  END IF;

  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'لا يمكنك تعديل بيانات مشارك آخر';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_session.status = 'ended' THEN
      RAISE EXCEPTION 'انتهت هذه الحصة ولا يمكن الانضمام إليها';
    END IF;
    IF v_session.group_id IS NOT NULL THEN
      SELECT * INTO v_group FROM public.groups g WHERE g.id = v_session.group_id;
    END IF;
    IF to_regprocedure('public.has_student_access_grant(uuid,text,uuid)') IS NOT NULL THEN
      v_has_session_grant := public.has_student_access_grant(v_uid, 'session', v_session.id);
      IF v_session.group_id IS NOT NULL THEN
        v_has_group_grant := public.has_student_access_grant(v_uid, 'group', v_session.group_id);
      END IF;
    END IF;
    IF v_session.group_id IS NOT NULL
       AND NOT public.is_group_member(v_session.group_id, v_uid)
       AND NOT v_has_session_grant THEN
      RAISE EXCEPTION 'أنت غير مسجل في مجموعة هذه الحصة';
    END IF;
    v_needs_payment := COALESCE(v_session.requires_coupon, false)
      OR (v_session.group_id IS NOT NULL AND COALESCE(v_group.requires_coupon, false));
    IF v_needs_payment AND NOT v_has_session_grant AND NOT v_has_group_grant THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
    END IF;
    NEW.credit_consumed := false;
    -- Force safe defaults on student-initiated insert.
    NEW.status := CASE WHEN v_session.waiting_room_enabled THEN 'waiting' ELSE 'admitted' END;
    NEW.can_draw_override := NULL;
    NEW.allowed_tools_override := NULL;
    NEW.mic_allowed := false;
    NEW.cam_allowed := false;
    NEW.screen_allowed := false;
    NEW.admitted_at := CASE WHEN NEW.status = 'admitted' THEN now() ELSE NULL END;
    NEW.left_at := NULL;
    NEW.total_seconds := 0;
    RETURN NEW;
  END IF;

  -- UPDATE: students can never change admission status or permissions.
  IF NEW.session_id IS DISTINCT FROM OLD.session_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.can_draw_override IS DISTINCT FROM OLD.can_draw_override
     OR NEW.allowed_tools_override IS DISTINCT FROM OLD.allowed_tools_override
     OR NEW.mic_allowed IS DISTINCT FROM OLD.mic_allowed
     OR NEW.cam_allowed IS DISTINCT FROM OLD.cam_allowed
     OR NEW.screen_allowed IS DISTINCT FROM OLD.screen_allowed
     OR NEW.admitted_at IS DISTINCT FROM OLD.admitted_at
     OR NEW.credit_consumed IS DISTINCT FROM OLD.credit_consumed THEN
    RAISE EXCEPTION 'لا يمكنك تغيير حالة القبول أو الصلاحيات بنفسك';
  END IF;

  IF OLD.status <> 'admitted' THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة أولاً';
  END IF;

  IF NEW.total_seconds < OLD.total_seconds THEN
    RAISE EXCEPTION 'لا يمكن تقليل مدة الحضور المسجلة';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_session_participants_guard ON public.session_participants;
CREATE TRIGGER trg_session_participants_guard
  BEFORE INSERT OR UPDATE ON public.session_participants
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_session_participant_write();

-- admitted_at = actual entry time (joined_at is the waiting-room request).
CREATE OR REPLACE FUNCTION public.set_participant_admitted_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'admitted'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'admitted') THEN
    NEW.admitted_at := COALESCE(NEW.admitted_at, now());
  ELSIF NEW.status = 'waiting' THEN
    NEW.admitted_at := NULL;
    NEW.total_seconds := 0;
    NEW.left_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_session_participants_admitted_at ON public.session_participants;
CREATE TRIGGER trg_session_participants_admitted_at
  BEFORE INSERT OR UPDATE OF status ON public.session_participants
  FOR EACH ROW
  EXECUTE FUNCTION public.set_participant_admitted_at();

-- =============================================================================
-- 6. Realtime publication + full replica identity (so UPDATE/DELETE payloads
--    carry the old row and the teacher UI reacts to admit/permission changes)
-- =============================================================================

ALTER TABLE public.sessions REPLICA IDENTITY FULL;
ALTER TABLE public.session_participants REPLICA IDENTITY FULL;
ALTER TABLE public.polls REPLICA IDENTITY FULL;
ALTER TABLE public.poll_responses REPLICA IDENTITY FULL;
ALTER TABLE public.chat_messages REPLICA IDENTITY FULL;
ALTER TABLE public.profiles REPLICA IDENTITY FULL;

DO $$
DECLARE
  tbl text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    RAISE NOTICE 'supabase_realtime publication not found; skipping realtime setup';
    RETURN;
  END IF;

  FOREACH tbl IN ARRAY ARRAY[
    'sessions', 'session_participants', 'polls',
    'poll_responses', 'chat_messages', 'profiles'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END;
$$;

-- =============================================================================
-- 7. SECURITY DEFINER RPCs (auth-checked; the client should prefer these over
--    direct writes so failures raise a clear Arabic error instead of
--    silently affecting 0 rows)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 7.1 update_session_policy — teacher (own session) or admin.
--     Whitelisted keys only; unknown keys / wrong types are rejected.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_session_policy(
  p_session_id uuid,
  p_patch jsonb
)
RETURNS public.sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_unknown text;
  v_key text;
  v_result public.sessions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_session_id IS NULL THEN
    RAISE EXCEPTION 'معرّف الحصة مفقود';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'بيانات التعديل غير صحيحة';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF NOT (public.is_admin(v_uid) OR public.is_session_teacher(p_session_id, v_uid)) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تعديل إعدادات هذه الحصة' USING ERRCODE = '42501';
  END IF;

  SELECT string_agg(k, '، ') INTO v_unknown
  FROM jsonb_object_keys(p_patch) AS k
  WHERE k NOT IN (
    'title', 'status', 'scheduled_at', 'started_at', 'ended_at',
    'media_provider', 'daily_room_url',
    'waiting_room_enabled', 'students_can_draw', 'allowed_tools',
    'chat_enabled', 'follow_teacher'
  );
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'حقول غير مسموح بتعديلها: %', v_unknown;
  END IF;

  -- Type validation for every supplied key.
  FOREACH v_key IN ARRAY ARRAY[
    'waiting_room_enabled', 'students_can_draw', 'chat_enabled', 'follow_teacher'
  ]
  LOOP
    IF p_patch ? v_key AND jsonb_typeof(p_patch -> v_key) <> 'boolean' THEN
      RAISE EXCEPTION 'قيمة الحقل % يجب أن تكون true أو false', v_key;
    END IF;
  END LOOP;

  IF p_patch ? 'title'
     AND (jsonb_typeof(p_patch -> 'title') <> 'string'
          OR char_length(btrim(p_patch ->> 'title')) NOT BETWEEN 1 AND 180) THEN
    RAISE EXCEPTION 'عنوان الحصة يجب أن يكون نصاً من 1 إلى 180 حرفاً';
  END IF;

  IF p_patch ? 'status'
     AND (jsonb_typeof(p_patch -> 'status') <> 'string'
          OR (p_patch ->> 'status') NOT IN ('scheduled', 'live', 'ended')) THEN
    RAISE EXCEPTION 'حالة الحصة غير صحيحة';
  END IF;

  IF p_patch ? 'media_provider'
     AND (jsonb_typeof(p_patch -> 'media_provider') <> 'string'
          OR (p_patch ->> 'media_provider') NOT IN ('p2p', 'daily')) THEN
    RAISE EXCEPTION 'طريقة البث غير صحيحة';
  END IF;

  IF p_patch ? 'daily_room_url'
     AND jsonb_typeof(p_patch -> 'daily_room_url') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'رابط غرفة البث غير صحيح';
  END IF;

  IF p_patch ? 'allowed_tools' THEN
    IF jsonb_typeof(p_patch -> 'allowed_tools') <> 'array'
       OR jsonb_array_length(p_patch -> 'allowed_tools') > 30
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_patch -> 'allowed_tools') AS e
         WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = ''
       ) THEN
      RAISE EXCEPTION 'قائمة الأدوات المسموحة غير صحيحة';
    END IF;
  END IF;

  FOREACH v_key IN ARRAY ARRAY['scheduled_at', 'started_at', 'ended_at']
  LOOP
    IF p_patch ? v_key AND jsonb_typeof(p_patch -> v_key) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'قيمة الحقل % يجب أن تكون تاريخاً ووقتاً', v_key;
    END IF;
    IF p_patch ? v_key AND jsonb_typeof(p_patch -> v_key) = 'string' THEN
      BEGIN
        PERFORM (p_patch ->> v_key)::timestamptz;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'قيمة الحقل % ليست تاريخاً صحيحاً', v_key;
      END;
    END IF;
  END LOOP;

  UPDATE public.sessions s
  SET
    title = CASE WHEN p_patch ? 'title'
                 THEN btrim(p_patch ->> 'title') ELSE s.title END,
    status = CASE WHEN p_patch ? 'status'
                  THEN p_patch ->> 'status' ELSE s.status END,
    scheduled_at = CASE WHEN p_patch ? 'scheduled_at'
                        THEN (p_patch ->> 'scheduled_at')::timestamptz
                        ELSE s.scheduled_at END,
    started_at = CASE
      WHEN p_patch ? 'started_at' THEN (p_patch ->> 'started_at')::timestamptz
      WHEN (p_patch ->> 'status') = 'live' AND s.started_at IS NULL THEN now()
      ELSE s.started_at END,
    ended_at = CASE
      WHEN p_patch ? 'ended_at' THEN (p_patch ->> 'ended_at')::timestamptz
      WHEN (p_patch ->> 'status') = 'ended' AND s.ended_at IS NULL THEN now()
      ELSE s.ended_at END,
    media_provider = CASE WHEN p_patch ? 'media_provider'
                          THEN p_patch ->> 'media_provider' ELSE s.media_provider END,
    daily_room_url = CASE WHEN p_patch ? 'daily_room_url'
                          THEN NULLIF(btrim(p_patch ->> 'daily_room_url'), '')
                          ELSE s.daily_room_url END,
    waiting_room_enabled = CASE WHEN p_patch ? 'waiting_room_enabled'
                                THEN (p_patch ->> 'waiting_room_enabled')::boolean
                                ELSE s.waiting_room_enabled END,
    students_can_draw = CASE WHEN p_patch ? 'students_can_draw'
                             THEN (p_patch ->> 'students_can_draw')::boolean
                             ELSE s.students_can_draw END,
    allowed_tools = CASE WHEN p_patch ? 'allowed_tools'
                         THEN p_patch -> 'allowed_tools' ELSE s.allowed_tools END,
    chat_enabled = CASE WHEN p_patch ? 'chat_enabled'
                        THEN (p_patch ->> 'chat_enabled')::boolean
                        ELSE s.chat_enabled END,
    follow_teacher = CASE WHEN p_patch ? 'follow_teacher'
                          THEN (p_patch ->> 'follow_teacher')::boolean
                          ELSE s.follow_teacher END,
    updated_at = now()
  WHERE s.id = p_session_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.2 update_participant_override — session teacher or admin.
--     Covers admit/reject/kick (status) and per-student permission overrides.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_participant_override(
  p_participant_id uuid,
  p_patch jsonb
)
RETURNS public.session_participants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_participant public.session_participants%ROWTYPE;
  v_unknown text;
  v_key text;
  v_result public.session_participants%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF p_participant_id IS NULL THEN
    RAISE EXCEPTION 'معرّف المشارك مفقود';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' THEN
    RAISE EXCEPTION 'بيانات التعديل غير صحيحة';
  END IF;

  SELECT * INTO v_participant
  FROM public.session_participants sp
  WHERE sp.id = p_participant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'المشارك غير موجود في هذه الحصة';
  END IF;

  IF NOT (
    public.is_admin(v_uid)
    OR public.is_session_teacher(v_participant.session_id, v_uid)
  ) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية تعديل صلاحيات هذا الطالب' USING ERRCODE = '42501';
  END IF;

  SELECT string_agg(k, '، ') INTO v_unknown
  FROM jsonb_object_keys(p_patch) AS k
  WHERE k NOT IN (
    'status', 'can_draw_override', 'allowed_tools_override',
    'mic_allowed', 'cam_allowed', 'screen_allowed',
    'left_at', 'total_seconds'
  );
  IF v_unknown IS NOT NULL THEN
    RAISE EXCEPTION 'حقول غير مسموح بتعديلها: %', v_unknown;
  END IF;

  IF p_patch ? 'status'
     AND (jsonb_typeof(p_patch -> 'status') <> 'string'
          OR (p_patch ->> 'status') NOT IN ('waiting', 'admitted', 'rejected', 'kicked')) THEN
    RAISE EXCEPTION 'حالة المشارك غير صحيحة';
  END IF;

  IF p_patch ? 'can_draw_override'
     AND jsonb_typeof(p_patch -> 'can_draw_override') NOT IN ('boolean', 'null') THEN
    RAISE EXCEPTION 'قيمة صلاحية الرسم يجب أن تكون true أو false أو null';
  END IF;

  FOREACH v_key IN ARRAY ARRAY['mic_allowed', 'cam_allowed', 'screen_allowed']
  LOOP
    IF p_patch ? v_key AND jsonb_typeof(p_patch -> v_key) <> 'boolean' THEN
      RAISE EXCEPTION 'قيمة الحقل % يجب أن تكون true أو false', v_key;
    END IF;
  END LOOP;

  IF p_patch ? 'allowed_tools_override'
     AND jsonb_typeof(p_patch -> 'allowed_tools_override') NOT IN ('array', 'null') THEN
    RAISE EXCEPTION 'قائمة الأدوات المسموحة لهذا الطالب غير صحيحة';
  END IF;
  IF jsonb_typeof(p_patch -> 'allowed_tools_override') = 'array'
     AND (
       jsonb_array_length(p_patch -> 'allowed_tools_override') > 30
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_patch -> 'allowed_tools_override') AS e
         WHERE jsonb_typeof(e) <> 'string' OR btrim(e #>> '{}') = ''
       )
     ) THEN
    RAISE EXCEPTION 'قائمة الأدوات المسموحة لهذا الطالب غير صحيحة';
  END IF;

  IF p_patch ? 'left_at'
     AND jsonb_typeof(p_patch -> 'left_at') NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'وقت المغادرة غير صحيح';
  END IF;
  IF jsonb_typeof(p_patch -> 'left_at') = 'string' THEN
    BEGIN
      PERFORM (p_patch ->> 'left_at')::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION 'وقت المغادرة ليس تاريخاً صحيحاً';
    END;
  END IF;

  IF p_patch ? 'total_seconds'
     AND (
       jsonb_typeof(p_patch -> 'total_seconds') <> 'number'
       OR (p_patch ->> 'total_seconds')::numeric
            <> floor((p_patch ->> 'total_seconds')::numeric)
       OR (p_patch ->> 'total_seconds')::numeric NOT BETWEEN 0 AND 604800
     ) THEN
    RAISE EXCEPTION 'مدة الحضور يجب أن تكون عدداً صحيحاً من الثواني';
  END IF;

  UPDATE public.session_participants sp
  SET
    status = CASE WHEN p_patch ? 'status'
                  THEN p_patch ->> 'status' ELSE sp.status END,
    can_draw_override = CASE WHEN p_patch ? 'can_draw_override'
                             THEN (p_patch ->> 'can_draw_override')::boolean
                             ELSE sp.can_draw_override END,
    allowed_tools_override = CASE
      WHEN p_patch ? 'allowed_tools_override'
           AND jsonb_typeof(p_patch -> 'allowed_tools_override') = 'array'
        THEN p_patch -> 'allowed_tools_override'
      WHEN p_patch ? 'allowed_tools_override' THEN NULL
      ELSE sp.allowed_tools_override END,
    mic_allowed = CASE WHEN p_patch ? 'mic_allowed'
                       THEN (p_patch ->> 'mic_allowed')::boolean
                       ELSE sp.mic_allowed END,
    cam_allowed = CASE WHEN p_patch ? 'cam_allowed'
                       THEN (p_patch ->> 'cam_allowed')::boolean
                       ELSE sp.cam_allowed END,
    screen_allowed = CASE WHEN p_patch ? 'screen_allowed'
                          THEN (p_patch ->> 'screen_allowed')::boolean
                          ELSE sp.screen_allowed END,
    left_at = CASE WHEN p_patch ? 'left_at'
                   THEN (p_patch ->> 'left_at')::timestamptz
                   ELSE sp.left_at END,
    total_seconds = CASE WHEN p_patch ? 'total_seconds'
                         THEN (p_patch ->> 'total_seconds')::integer
                         ELSE sp.total_seconds END,
    updated_at = now()
  WHERE sp.id = p_participant_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.3 admit_all_waiting — session teacher or admin. Returns how many were
--     admitted (0 when the waiting room is empty; that is not an error).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admit_all_waiting(p_session_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_count integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sessions s WHERE s.id = p_session_id) THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;
  IF NOT (public.is_admin(v_uid) OR public.is_session_teacher(p_session_id, v_uid)) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية قبول الطلاب في هذه الحصة' USING ERRCODE = '42501';
  END IF;

  UPDATE public.session_participants sp
  SET status = 'admitted',
      admitted_at = COALESCE(sp.admitted_at, now()),
      updated_at = now()
  WHERE sp.session_id = p_session_id
    AND sp.status = 'waiting';

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.4 create_poll — session teacher or admin (poll is owned by the session's
--     teacher either way, so RLS/realtime treat it uniformly).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_poll(
  p_session_id uuid,
  p_question text,
  p_options jsonb,
  p_allow_multiple boolean
)
RETURNS public.polls
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_question text := btrim(COALESCE(p_question, ''));
  v_options jsonb;
  v_result public.polls%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;
  IF NOT (public.is_admin(v_uid) OR public.is_session_teacher(p_session_id, v_uid)) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية إنشاء استطلاع في هذه الحصة' USING ERRCODE = '42501';
  END IF;
  IF v_session.status = 'ended' THEN
    RAISE EXCEPTION 'انتهت هذه الحصة ولا يمكن إنشاء استطلاع جديد';
  END IF;

  IF char_length(v_question) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'سؤال الاستطلاع يجب أن يكون من 1 إلى 500 حرف';
  END IF;

  IF p_options IS NULL
     OR jsonb_typeof(p_options) <> 'array'
     OR jsonb_array_length(p_options) NOT BETWEEN 2 AND 10
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_options) AS e
       WHERE char_length(btrim(COALESCE(
               CASE WHEN jsonb_typeof(e) = 'object' THEN e ->> 'label' ELSE e #>> '{}' END, ''
             ))) NOT BETWEEN 1 AND 200
     ) THEN
    RAISE EXCEPTION 'اختيارات الاستطلاع يجب أن تكون من اختيارين إلى 10 اختيارات، وكل اختيار مكتوب (حتى 200 حرف)';
  END IF;

  -- Store normalized {label,isCorrect} objects (accept objects or strings).
  SELECT jsonb_agg(
           jsonb_build_object(
             'label', btrim(CASE WHEN jsonb_typeof(e) = 'object' THEN e ->> 'label' ELSE e #>> '{}' END),
             'isCorrect', COALESCE((e ->> 'isCorrect')::boolean, false)
           ) ORDER BY ord)
  INTO v_options
  FROM jsonb_array_elements(p_options) WITH ORDINALITY AS t(e, ord);

  INSERT INTO public.polls (
    session_id, teacher_id, question, options, allow_multiple, is_active
  )
  VALUES (
    p_session_id,
    v_session.teacher_id,
    v_question,
    v_options,
    COALESCE(p_allow_multiple, false),
    true
  )
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.5 close_poll — session teacher or admin. Idempotent: closing an already
--     closed poll returns it unchanged.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_poll(p_poll_id uuid)
RETURNS public.polls
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_poll public.polls%ROWTYPE;
  v_result public.polls%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_poll FROM public.polls p WHERE p.id = p_poll_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الاستطلاع غير موجود';
  END IF;
  IF NOT (
    public.is_admin(v_uid)
    OR public.is_session_teacher(v_poll.session_id, v_uid)
  ) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية إغلاق هذا الاستطلاع' USING ERRCODE = '42501';
  END IF;

  UPDATE public.polls p
  SET is_active = false,
      closed_at = COALESCE(p.closed_at, now())
  WHERE p.id = p_poll_id
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.6 send_chat_message — session teacher/admin always; admitted students
--     only while chat is enabled and the session has not ended.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.send_chat_message(
  p_session_id uuid,
  p_content text
)
RETURNS public.chat_messages
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_content text := btrim(COALESCE(p_content, ''));
  v_result public.chat_messages%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  IF NOT (
    public.is_admin(v_uid)
    OR public.is_session_teacher(p_session_id, v_uid)
    OR public.is_admitted_participant(p_session_id, v_uid)
  ) THEN
    RAISE EXCEPTION 'يجب أن يتم قبولك في الحصة قبل إرسال رسائل' USING ERRCODE = '42501';
  END IF;

  IF v_session.status = 'ended' THEN
    RAISE EXCEPTION 'انتهت هذه الحصة وتم إغلاق المحادثة';
  END IF;

  IF NOT v_session.chat_enabled
     AND NOT (
       public.is_admin(v_uid)
       OR public.is_session_teacher(p_session_id, v_uid)
     ) THEN
    RAISE EXCEPTION 'المحادثة مغلقة حالياً من المعلم';
  END IF;

  IF char_length(v_content) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'الرسالة يجب أن تكون من 1 إلى 2000 حرف';
  END IF;

  INSERT INTO public.chat_messages (session_id, sender_id, content)
  VALUES (p_session_id, v_uid, v_content)
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- -----------------------------------------------------------------------------
-- 7.7 get_session_participant_profiles — real names for the waiting room /
--     roster / chat, without depending on profiles RLS visibility.
--     Teacher/admin see everyone (waiting included) with emails; admitted
--     students see the teacher + admitted roster, emails withheld.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_session_participant_profiles(
  p_session_id uuid
)
RETURNS TABLE (id uuid, full_name text, email text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_privileged boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  v_privileged :=
    public.is_admin(v_uid)
    OR public.is_session_teacher(p_session_id, v_uid);

  IF NOT v_privileged
     AND NOT public.is_admitted_participant(p_session_id, v_uid) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية عرض أسماء المشاركين في هذه الحصة'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    COALESCE(
      NULLIF(btrim(p.full_name), ''),
      NULLIF(split_part(COALESCE(p.email, ''), '@', 1), ''),
      'طالب'
    ) AS full_name,
    CASE WHEN v_privileged THEN p.email ELSE NULL END AS email
  FROM public.profiles p
  WHERE p.id = v_session.teacher_id
     OR EXISTS (
       SELECT 1 FROM public.session_participants sp
       WHERE sp.session_id = p_session_id
         AND sp.user_id = p.id
         AND (v_privileged OR sp.status = 'admitted')
     )
  ORDER BY
    CASE WHEN p.id = v_session.teacher_id THEN 0 ELSE 1 END,
    2;
END;
$$;

-- RPC execution: authenticated only (auth is re-checked inside each RPC).
REVOKE ALL ON FUNCTION public.update_session_policy(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.update_participant_override(uuid, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admit_all_waiting(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_poll(uuid, text, jsonb, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.close_poll(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.send_chat_message(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_session_participant_profiles(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.update_session_policy(uuid, jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_participant_override(uuid, jsonb)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admit_all_waiting(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_poll(uuid, text, jsonb, boolean)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_poll(uuid)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.send_chat_message(uuid, text)
  TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_session_participant_profiles(uuid)
  TO authenticated, service_role;

COMMIT;

-- =============================================================================
-- 8. Verify (read-only; run after the migration — every check should return
--    rows, and the counts should match the expectations in the comments)
-- =============================================================================

-- 8.1 RLS enabled and not forced on all six tables.
SELECT relname AS table_name,
       relrowsecurity AS rls_enabled,
       relforcerowsecurity AS rls_forced
FROM pg_class
WHERE relnamespace = 'public'::regnamespace
  AND relname IN (
    'profiles', 'sessions', 'session_participants',
    'polls', 'poll_responses', 'chat_messages'
  )
ORDER BY relname;

-- 8.2 Policies now in place (expect: profiles 3, sessions 4,
--     session_participants 4, polls 4, poll_responses 4, chat_messages 3).
SELECT tablename, policyname, cmd, roles
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
    'profiles', 'sessions', 'session_participants',
    'polls', 'poll_responses', 'chat_messages'
  )
ORDER BY tablename, cmd, policyname;

-- 8.3 Table grants for authenticated / service_role (no anon/PUBLIC rows).
SELECT table_name, grantee, string_agg(privilege_type, ', ' ORDER BY privilege_type) AS privileges
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name IN (
    'profiles', 'sessions', 'session_participants',
    'polls', 'poll_responses', 'chat_messages'
  )
  AND grantee IN ('authenticated', 'service_role', 'anon', 'PUBLIC')
GROUP BY table_name, grantee
ORDER BY table_name, grantee;

-- 8.4 Helper + RPC functions exist, are SECURITY DEFINER, and are executable
--     by authenticated (expect 18 rows, all security_definer = true).
SELECT p.proname AS function_name,
       pg_get_function_identity_arguments(p.oid) AS arguments,
       p.prosecdef AS security_definer,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN (
    'get_my_role', 'get_my_account_status',
    'is_admin', 'is_teacher', 'is_approved_student', 'is_approved_user',
    'is_session_teacher', 'is_admitted_participant',
    'is_session_participant', 'is_group_teacher', 'is_group_member',
    'update_session_policy', 'update_participant_override',
    'admit_all_waiting', 'create_poll', 'close_poll',
    'send_chat_message', 'get_session_participant_profiles'
  )
ORDER BY p.proname, arguments;

-- 8.5 Realtime publication membership (expect all six tables).
SELECT tablename
FROM pg_publication_tables
WHERE pubname = 'supabase_realtime'
  AND schemaname = 'public'
  AND tablename IN (
    'profiles', 'sessions', 'session_participants',
    'polls', 'poll_responses', 'chat_messages'
  )
ORDER BY tablename;

-- 8.6 Guard triggers present on session_participants.
SELECT tgname AS trigger_name
FROM pg_trigger
WHERE tgrelid = 'public.session_participants'::regclass
  AND NOT tgisinternal
ORDER BY tgname;
