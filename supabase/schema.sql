-- =============================================================================
-- Nagy-Board Classroom — Phase 1 Complete Supabase PostgreSQL Schema & RLS
-- Free-Tier Serverless Architecture (Supabase + Daily.co + Gemini)
-- =============================================================================

-- Required extensions
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =============================================================================
-- 1. Utility Trigger Functions
-- =============================================================================

CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.safe_uuid_from_text(input_text text)
RETURNS uuid
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF input_text IS NULL OR btrim(input_text) = '' THEN
    RETURN NULL;
  END IF;
  RETURN input_text::uuid;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN NULL;
END;
$$;

-- =============================================================================
-- 2. Core Tables
-- =============================================================================

-- 2.1 profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL DEFAULT '',
  email text NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('teacher', 'student')),
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2.2 groups
CREATE TABLE IF NOT EXISTS public.groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '',
  invite_code text NOT NULL UNIQUE DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2.3 group_members
CREATE TABLE IF NOT EXISTS public.group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_group_members_group_student UNIQUE (group_id, student_id)
);

-- 2.4 sessions
CREATE TABLE IF NOT EXISTS public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  group_id uuid REFERENCES public.groups(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 180),
  room_code text NOT NULL UNIQUE DEFAULT upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'live', 'ended')),
  scheduled_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  media_provider text NOT NULL DEFAULT 'p2p' CHECK (media_provider IN ('p2p', 'daily')),
  daily_room_url text,
  waiting_room_enabled boolean NOT NULL DEFAULT true,
  students_can_draw boolean NOT NULL DEFAULT false,
  allowed_tools jsonb NOT NULL DEFAULT '["selection","hand","laser"]'::jsonb
    CHECK (jsonb_typeof(allowed_tools) = 'array'),
  chat_enabled boolean NOT NULL DEFAULT true,
  follow_teacher boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2.5 session_participants
CREATE TABLE IF NOT EXISTS public.session_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'admitted', 'rejected', 'kicked')),
  can_draw_override boolean,
  allowed_tools_override jsonb
    CHECK (allowed_tools_override IS NULL OR jsonb_typeof(allowed_tools_override) = 'array'),
  mic_allowed boolean NOT NULL DEFAULT false,
  cam_allowed boolean NOT NULL DEFAULT false,
  screen_allowed boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  total_seconds integer NOT NULL DEFAULT 0 CHECK (total_seconds >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_session_participants_session_user UNIQUE (session_id, user_id),
  CONSTRAINT chk_session_participants_times CHECK (left_at IS NULL OR left_at >= joined_at)
);

-- 2.6 teacher_hidden_elements (Strictly teacher-only — zero student access)
CREATE TABLE IF NOT EXISTS public.teacher_hidden_elements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  element_id text NOT NULL CHECK (char_length(btrim(element_id)) BETWEEN 1 AND 128),
  element_data jsonb NOT NULL,
  extra_registry jsonb NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(extra_registry) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_teacher_hidden_elements_session_el UNIQUE (session_id, element_id)
);

-- 2.7 board_snapshots
CREATE TABLE IF NOT EXISTS public.board_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  file_path text NOT NULL CHECK (char_length(btrim(file_path)) >= 3),
  summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2.8 polls
CREATE TABLE IF NOT EXISTS public.polls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question text NOT NULL CHECK (char_length(btrim(question)) BETWEEN 1 AND 500),
  options jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) >= 2),
  allow_multiple boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);

-- 2.9 poll_responses
CREATE TABLE IF NOT EXISTS public.poll_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id uuid NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  selected_options jsonb NOT NULL CHECK (jsonb_typeof(selected_options) = 'array' AND jsonb_array_length(selected_options) >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_poll_responses_poll_student UNIQUE (poll_id, student_id)
);

-- 2.10 chat_messages
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2.11 engagement_logs
CREATE TABLE IF NOT EXISTS public.engagement_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (
    event_type IN ('hand_raise', 'mic_active', 'draw_action', 'poll_answer', 'chat_msg')
  ),
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- =============================================================================
-- 3. Indexes
-- =============================================================================

CREATE INDEX IF NOT EXISTS idx_profiles_role ON public.profiles(role);

CREATE INDEX IF NOT EXISTS idx_groups_teacher_id ON public.groups(teacher_id);
CREATE INDEX IF NOT EXISTS idx_groups_invite_code ON public.groups(invite_code);

CREATE INDEX IF NOT EXISTS idx_group_members_group_id ON public.group_members(group_id);
CREATE INDEX IF NOT EXISTS idx_group_members_student_id ON public.group_members(student_id);

CREATE INDEX IF NOT EXISTS idx_sessions_teacher_id ON public.sessions(teacher_id);
CREATE INDEX IF NOT EXISTS idx_sessions_group_id ON public.sessions(group_id);
CREATE INDEX IF NOT EXISTS idx_sessions_room_code ON public.sessions(room_code);
CREATE INDEX IF NOT EXISTS idx_sessions_status ON public.sessions(status);
CREATE INDEX IF NOT EXISTS idx_sessions_scheduled_at ON public.sessions(scheduled_at);

CREATE INDEX IF NOT EXISTS idx_session_participants_session_status ON public.session_participants(session_id, status);
CREATE INDEX IF NOT EXISTS idx_session_participants_user_id ON public.session_participants(user_id);

CREATE INDEX IF NOT EXISTS idx_teacher_hidden_elements_session_id ON public.teacher_hidden_elements(session_id);

CREATE INDEX IF NOT EXISTS idx_board_snapshots_session_created ON public.board_snapshots(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_board_snapshots_teacher_id ON public.board_snapshots(teacher_id);

CREATE INDEX IF NOT EXISTS idx_polls_session_active ON public.polls(session_id, is_active, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_poll_responses_poll_id ON public.poll_responses(poll_id);
CREATE INDEX IF NOT EXISTS idx_poll_responses_session_student ON public.poll_responses(session_id, student_id);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON public.chat_messages(session_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_chat_messages_sender_id ON public.chat_messages(sender_id);

CREATE INDEX IF NOT EXISTS idx_engagement_logs_session_created ON public.engagement_logs(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_engagement_logs_student_session ON public.engagement_logs(student_id, session_id);
CREATE INDEX IF NOT EXISTS idx_engagement_logs_event_type ON public.engagement_logs(session_id, event_type);

-- =============================================================================
-- 4. SQL Helper Functions & Views (SECURITY DEFINER to prevent RLS recursion)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_my_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_teacher(target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = target_user_id
      AND p.role = 'teacher'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_group_teacher(target_group_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.groups g
    WHERE g.id = target_group_id
      AND g.teacher_id = target_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_group_member(target_group_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = target_group_id
      AND gm.student_id = target_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_session_teacher(target_session_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sessions s
    WHERE s.id = target_session_id
      AND s.teacher_id = target_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admitted_participant(target_session_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.session_participants sp
    WHERE sp.session_id = target_session_id
      AND sp.user_id = target_user_id
      AND sp.status = 'admitted'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_session_participant(target_session_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.session_participants sp
    WHERE sp.session_id = target_session_id
      AND sp.user_id = target_user_id
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_session(target_session_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.sessions s
    WHERE s.id = target_session_id
      AND (
        s.teacher_id = target_user_id
        OR EXISTS (
          SELECT 1
          FROM public.session_participants sp
          WHERE sp.session_id = s.id
            AND sp.user_id = target_user_id
            AND sp.status IN ('waiting', 'admitted')
        )
        OR (
          s.group_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM public.group_members gm
            WHERE gm.group_id = s.group_id
              AND gm.student_id = target_user_id
          )
        )
      )
  );
$$;

-- Exact student count helper for media_provider decision (< 3 -> 'p2p', >= 3 -> 'daily')
CREATE OR REPLACE FUNCTION public.get_group_student_count(group_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(COUNT(DISTINCT gm.student_id), 0)::integer
  FROM public.group_members gm
  JOIN public.profiles p ON p.id = gm.student_id
  WHERE gm.group_id = get_group_student_count.group_id
    AND p.role = 'student';
$$;

CREATE OR REPLACE VIEW public.group_broadcast_modes
WITH (security_invoker = true) AS
SELECT
  g.id AS group_id,
  g.teacher_id,
  g.name,
  public.get_group_student_count(g.id) AS student_count,
  CASE
    WHEN public.get_group_student_count(g.id) < 3 THEN 'p2p'
    ELSE 'daily'
  END AS recommended_media_provider
FROM public.groups g;

-- Safe RPC for students to join a group via invite_code without exposing all groups
CREATE OR REPLACE FUNCTION public.join_group_by_invite_code(p_invite_code text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_group_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_user_id;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only student accounts can join a group by invite code';
  END IF;

  SELECT g.id INTO v_group_id
  FROM public.groups g
  WHERE g.invite_code = upper(btrim(COALESCE(p_invite_code, '')));

  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'Invalid group invite code';
  END IF;

  INSERT INTO public.group_members (group_id, student_id)
  VALUES (v_group_id, v_user_id)
  ON CONFLICT (group_id, student_id) DO NOTHING;

  RETURN v_group_id;
END;
$$;

-- Safe RPC for students to join a session via room_code without exposing all sessions
CREATE OR REPLACE FUNCTION public.join_session_by_room_code(p_room_code text)
RETURNS public.session_participants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_session public.sessions%ROWTYPE;
  v_existing public.session_participants%ROWTYPE;
  v_initial_status text;
  v_result public.session_participants%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = v_user_id;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only students can join a classroom session via room code';
  END IF;

  SELECT * INTO v_session
  FROM public.sessions s
  WHERE s.room_code = upper(btrim(COALESCE(p_room_code, '')));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session room code not found';
  END IF;

  IF v_session.status = 'ended' THEN
    RAISE EXCEPTION 'This session has already ended';
  END IF;

  IF v_session.group_id IS NOT NULL AND NOT public.is_group_member(v_session.group_id, v_user_id) THEN
    RAISE EXCEPTION 'Access denied: you are not enrolled in this session group';
  END IF;

  SELECT * INTO v_existing
  FROM public.session_participants sp
  WHERE sp.session_id = v_session.id
    AND sp.user_id = v_user_id;

  IF FOUND THEN
    IF v_existing.status IN ('rejected', 'kicked') THEN
      RAISE EXCEPTION 'You are not permitted to re-enter this session';
    END IF;
    RETURN v_existing;
  END IF;

  v_initial_status := CASE
    WHEN v_session.waiting_room_enabled THEN 'waiting'
    ELSE 'admitted'
  END;

  INSERT INTO public.session_participants (session_id, user_id, status)
  VALUES (v_session.id, v_user_id, v_initial_status)
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- Safe RPC for teachers to add an existing student account to their group by email
CREATE OR REPLACE FUNCTION public.add_student_to_group_by_email(p_group_id uuid, p_email text)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_student public.profiles%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_teacher(p_group_id, v_user_id) THEN
    RAISE EXCEPTION 'Only the owner teacher can add students to this group';
  END IF;

  SELECT * INTO v_student
  FROM public.profiles p
  WHERE lower(p.email) = lower(btrim(COALESCE(p_email, '')))
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student email not found';
  END IF;

  IF v_student.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Target account is not a student profile';
  END IF;

  INSERT INTO public.group_members (group_id, student_id)
  VALUES (p_group_id, v_student.id)
  ON CONFLICT (group_id, student_id) DO NOTHING;

  RETURN v_student;
END;
$$;

-- =============================================================================
-- 5. Domain Validation & Security Triggers
-- =============================================================================

-- 5.1 Sync auth.users -> public.profiles with strict role enforcement
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_role text;
  v_full_name text;
  v_avatar_url text;
BEGIN
  v_raw_role := lower(btrim(COALESCE(NEW.raw_user_meta_data ->> 'role', '')));

  IF v_raw_role NOT IN ('teacher', 'student') THEN
    RAISE EXCEPTION 'Invalid or missing user role "%". Allowed values are teacher or student.', v_raw_role;
  END IF;

  v_full_name := btrim(
    COALESCE(
      NEW.raw_user_meta_data ->> 'full_name',
      NEW.raw_user_meta_data ->> 'name',
      split_part(COALESCE(NEW.email, ''), '@', 1),
      ''
    )
  );
  v_avatar_url := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', '')), '');

  INSERT INTO public.profiles (id, full_name, email, role, avatar_url)
  VALUES (
    NEW.id,
    v_full_name,
    COALESCE(NEW.email, NEW.id::text || '@users.local'),
    v_raw_role,
    v_avatar_url
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- 5.2 Prevent any user from changing profiles.role after account creation
CREATE OR REPLACE FUNCTION public.prevent_profile_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF auth.role() <> 'service_role' AND current_user NOT IN ('postgres', 'supabase_admin') THEN
      RAISE EXCEPTION 'Updating profile role is strictly prohibited';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_prevent_role_change ON public.profiles;
CREATE TRIGGER trg_profiles_prevent_role_change
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_role_change();

-- 5.3 Validate group_members belongs to a student account
CREATE OR REPLACE FUNCTION public.validate_group_member_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_role text;
BEGIN
  SELECT p.role INTO v_role FROM public.profiles p WHERE p.id = NEW.student_id;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only users with role student can be added to group_members';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_group_members_validate_role ON public.group_members;
CREATE TRIGGER trg_group_members_validate_role
  BEFORE INSERT OR UPDATE ON public.group_members
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_group_member_role();

-- 5.4 Validate sessions ownership & automatically derive initial media_provider from group student count
CREATE OR REPLACE FUNCTION public.prepare_session_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_student_count integer;
BEGIN
  IF NOT public.is_teacher(NEW.teacher_id) THEN
    RAISE EXCEPTION 'Session teacher_id must belong to a teacher profile';
  END IF;

  IF NEW.group_id IS NOT NULL AND NOT public.is_group_teacher(NEW.group_id, NEW.teacher_id) THEN
    RAISE EXCEPTION 'Session group_id must belong to the same teacher';
  END IF;

  IF TG_OP = 'INSERT' AND NEW.group_id IS NOT NULL THEN
    v_student_count := public.get_group_student_count(NEW.group_id);
    NEW.media_provider := CASE WHEN v_student_count < 3 THEN 'p2p' ELSE 'daily' END;
  END IF;

  IF NEW.status = 'live' AND NEW.started_at IS NULL THEN
    NEW.started_at := now();
  END IF;

  IF NEW.status = 'ended' AND NEW.ended_at IS NULL THEN
    NEW.ended_at := now();
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sessions_prepare_write ON public.sessions;
CREATE TRIGGER trg_sessions_prepare_write
  BEFORE INSERT OR UPDATE ON public.sessions
  FOR EACH ROW
  EXECUTE FUNCTION public.prepare_session_write();

-- 5.5 Guard session_participants against privilege escalation by students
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
BEGIN
  v_is_privileged :=
    auth.role() = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin')
    OR public.is_session_teacher(NEW.session_id, v_uid);

  IF v_is_privileged THEN
    RETURN NEW;
  END IF;

  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Participants can only manage their own record';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_session.status = 'ended' THEN
      RAISE EXCEPTION 'Cannot join an ended session';
    END IF;
    IF v_session.group_id IS NOT NULL AND NOT public.is_group_member(v_session.group_id, v_uid) THEN
      RAISE EXCEPTION 'You are not a member of this session group';
    END IF;

    -- Force safe defaults on student-initiated insert
    NEW.status := CASE WHEN v_session.waiting_room_enabled THEN 'waiting' ELSE 'admitted' END;
    NEW.can_draw_override := NULL;
    NEW.allowed_tools_override := NULL;
    NEW.mic_allowed := false;
    NEW.cam_allowed := false;
    NEW.screen_allowed := false;
    NEW.left_at := NULL;
    NEW.total_seconds := 0;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    -- Students can never change admission status or permissions
    IF NEW.session_id IS DISTINCT FROM OLD.session_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.can_draw_override IS DISTINCT FROM OLD.can_draw_override
       OR NEW.allowed_tools_override IS DISTINCT FROM OLD.allowed_tools_override
       OR NEW.mic_allowed IS DISTINCT FROM OLD.mic_allowed
       OR NEW.cam_allowed IS DISTINCT FROM OLD.cam_allowed
       OR NEW.screen_allowed IS DISTINCT FROM OLD.screen_allowed THEN
      RAISE EXCEPTION 'Students cannot modify participant status or permissions';
    END IF;

    IF OLD.status <> 'admitted' THEN
      RAISE EXCEPTION 'Only admitted participants can update attendance timing';
    END IF;

    IF NEW.total_seconds < OLD.total_seconds THEN
      RAISE EXCEPTION 'total_seconds cannot decrease';
    END IF;

    RETURN NEW;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_session_participants_guard ON public.session_participants;
CREATE TRIGGER trg_session_participants_guard
  BEFORE INSERT OR UPDATE ON public.session_participants
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_session_participant_write();

-- 5.6 Validate poll_responses match active poll and session
CREATE OR REPLACE FUNCTION public.validate_poll_response_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_poll public.polls%ROWTYPE;
BEGIN
  SELECT * INTO v_poll FROM public.polls p WHERE p.id = NEW.poll_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Poll not found';
  END IF;

  IF v_poll.session_id IS DISTINCT FROM NEW.session_id THEN
    RAISE EXCEPTION 'Poll does not belong to the specified session';
  END IF;

  IF NOT v_poll.is_active THEN
    RAISE EXCEPTION 'This poll is closed';
  END IF;

  IF NOT v_poll.allow_multiple AND jsonb_array_length(NEW.selected_options) > 1 THEN
    RAISE EXCEPTION 'Multiple options are not allowed for this poll';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_poll_responses_validate ON public.poll_responses;
CREATE TRIGGER trg_poll_responses_validate
  BEFORE INSERT OR UPDATE ON public.poll_responses
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_poll_response_insert();

-- 5.7 updated_at triggers
DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_groups_updated_at ON public.groups;
CREATE TRIGGER trg_groups_updated_at
  BEFORE UPDATE ON public.groups
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_sessions_updated_at ON public.sessions;
CREATE TRIGGER trg_sessions_updated_at
  BEFORE UPDATE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_session_participants_updated_at ON public.session_participants;
CREATE TRIGGER trg_session_participants_updated_at
  BEFORE UPDATE ON public.session_participants
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

DROP TRIGGER IF EXISTS trg_teacher_hidden_elements_updated_at ON public.teacher_hidden_elements;
CREATE TRIGGER trg_teacher_hidden_elements_updated_at
  BEFORE UPDATE ON public.teacher_hidden_elements
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- =============================================================================
-- 6. Row Level Security (RLS) — Enabled on ALL Tables
-- =============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.teacher_hidden_elements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.board_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engagement_logs ENABLE ROW LEVEL SECURITY;

-- -----------------------------------------------------------------------------
-- 6.1 profiles policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_related ON public.profiles;
CREATE POLICY profiles_select_related
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    -- Teacher sees students in their groups or participants in their sessions
    OR EXISTS (
      SELECT 1
      FROM public.group_members gm
      JOIN public.groups g ON g.id = gm.group_id
      WHERE gm.student_id = profiles.id
        AND g.teacher_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.session_participants sp
      JOIN public.sessions s ON s.id = sp.session_id
      WHERE sp.user_id = profiles.id
        AND s.teacher_id = auth.uid()
    )
    -- Student sees teacher of their groups/sessions and co-participants in admitted sessions
    OR EXISTS (
      SELECT 1
      FROM public.groups g
      JOIN public.group_members gm ON gm.group_id = g.id
      WHERE g.teacher_id = profiles.id
        AND gm.student_id = auth.uid()
    )
    OR EXISTS (
      SELECT 1
      FROM public.sessions s
      JOIN public.session_participants sp ON sp.session_id = s.id
      WHERE s.teacher_id = profiles.id
        AND sp.user_id = auth.uid()
        AND sp.status IN ('waiting', 'admitted')
    )
    OR EXISTS (
      SELECT 1
      FROM public.session_participants sp_other
      JOIN public.session_participants sp_me ON sp_me.session_id = sp_other.session_id
      WHERE sp_other.user_id = profiles.id
        AND sp_other.status = 'admitted'
        AND sp_me.user_id = auth.uid()
        AND sp_me.status = 'admitted'
    )
  );

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = public.get_my_role()
  );

-- -----------------------------------------------------------------------------
-- 6.2 groups policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS groups_select_member_or_teacher ON public.groups;
CREATE POLICY groups_select_member_or_teacher
  ON public.groups FOR SELECT
  TO authenticated
  USING (
    teacher_id = auth.uid()
    OR public.is_group_member(id, auth.uid())
  );

DROP POLICY IF EXISTS groups_insert_teacher ON public.groups;
CREATE POLICY groups_insert_teacher
  ON public.groups FOR INSERT
  TO authenticated
  WITH CHECK (
    teacher_id = auth.uid()
    AND public.is_teacher(auth.uid())
  );

DROP POLICY IF EXISTS groups_update_teacher ON public.groups;
CREATE POLICY groups_update_teacher
  ON public.groups FOR UPDATE
  TO authenticated
  USING (teacher_id = auth.uid())
  WITH CHECK (teacher_id = auth.uid() AND public.is_teacher(auth.uid()));

DROP POLICY IF EXISTS groups_delete_teacher ON public.groups;
CREATE POLICY groups_delete_teacher
  ON public.groups FOR DELETE
  TO authenticated
  USING (teacher_id = auth.uid());

-- -----------------------------------------------------------------------------
-- 6.3 group_members policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS group_members_select_scoped ON public.group_members;
CREATE POLICY group_members_select_scoped
  ON public.group_members FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_group_teacher(group_id, auth.uid())
  );

DROP POLICY IF EXISTS group_members_insert_teacher ON public.group_members;
CREATE POLICY group_members_insert_teacher
  ON public.group_members FOR INSERT
  TO authenticated
  WITH CHECK (public.is_group_teacher(group_id, auth.uid()));

DROP POLICY IF EXISTS group_members_delete_teacher_or_self ON public.group_members;
CREATE POLICY group_members_delete_teacher_or_self
  ON public.group_members FOR DELETE
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_group_teacher(group_id, auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 6.4 sessions policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS sessions_select_scoped ON public.sessions;
CREATE POLICY sessions_select_scoped
  ON public.sessions FOR SELECT
  TO authenticated
  USING (
    teacher_id = auth.uid()
    OR public.is_session_participant(id, auth.uid())
    OR (group_id IS NOT NULL AND public.is_group_member(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS sessions_insert_teacher ON public.sessions;
CREATE POLICY sessions_insert_teacher
  ON public.sessions FOR INSERT
  TO authenticated
  WITH CHECK (
    teacher_id = auth.uid()
    AND public.is_teacher(auth.uid())
    AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS sessions_update_teacher ON public.sessions;
CREATE POLICY sessions_update_teacher
  ON public.sessions FOR UPDATE
  TO authenticated
  USING (teacher_id = auth.uid())
  WITH CHECK (
    teacher_id = auth.uid()
    AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS sessions_delete_teacher ON public.sessions;
CREATE POLICY sessions_delete_teacher
  ON public.sessions FOR DELETE
  TO authenticated
  USING (teacher_id = auth.uid());

-- -----------------------------------------------------------------------------
-- 6.5 session_participants policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS session_participants_select_scoped ON public.session_participants;
CREATE POLICY session_participants_select_scoped
  ON public.session_participants FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR public.is_session_teacher(session_id, auth.uid())
    OR (
      status = 'admitted'
      AND public.is_admitted_participant(session_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS session_participants_insert_teacher_or_self ON public.session_participants;
CREATE POLICY session_participants_insert_teacher_or_self
  ON public.session_participants FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_session_teacher(session_id, auth.uid())
    OR (
      user_id = auth.uid()
      AND public.get_my_role() = 'student'
    )
  );

DROP POLICY IF EXISTS session_participants_update_teacher_or_self ON public.session_participants;
CREATE POLICY session_participants_update_teacher_or_self
  ON public.session_participants FOR UPDATE
  TO authenticated
  USING (
    public.is_session_teacher(session_id, auth.uid())
    OR (user_id = auth.uid() AND status = 'admitted')
  )
  WITH CHECK (
    public.is_session_teacher(session_id, auth.uid())
    OR (user_id = auth.uid() AND status = 'admitted')
  );

DROP POLICY IF EXISTS session_participants_delete_teacher ON public.session_participants;
CREATE POLICY session_participants_delete_teacher
  ON public.session_participants FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 6.6 teacher_hidden_elements policies (STRICT TEACHER-ONLY LOCKDOWN)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS teacher_hidden_elements_teacher_select ON public.teacher_hidden_elements;
CREATE POLICY teacher_hidden_elements_teacher_select
  ON public.teacher_hidden_elements FOR SELECT
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

DROP POLICY IF EXISTS teacher_hidden_elements_teacher_insert ON public.teacher_hidden_elements;
CREATE POLICY teacher_hidden_elements_teacher_insert
  ON public.teacher_hidden_elements FOR INSERT
  TO authenticated
  WITH CHECK (public.is_session_teacher(session_id, auth.uid()));

DROP POLICY IF EXISTS teacher_hidden_elements_teacher_update ON public.teacher_hidden_elements;
CREATE POLICY teacher_hidden_elements_teacher_update
  ON public.teacher_hidden_elements FOR UPDATE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()))
  WITH CHECK (public.is_session_teacher(session_id, auth.uid()));

DROP POLICY IF EXISTS teacher_hidden_elements_teacher_delete ON public.teacher_hidden_elements;
CREATE POLICY teacher_hidden_elements_teacher_delete
  ON public.teacher_hidden_elements FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 6.7 board_snapshots policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS board_snapshots_select_scoped ON public.board_snapshots;
CREATE POLICY board_snapshots_select_scoped
  ON public.board_snapshots FOR SELECT
  TO authenticated
  USING (
    public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS board_snapshots_insert_teacher ON public.board_snapshots;
CREATE POLICY board_snapshots_insert_teacher
  ON public.board_snapshots FOR INSERT
  TO authenticated
  WITH CHECK (
    teacher_id = auth.uid()
    AND public.is_session_teacher(session_id, auth.uid())
  );

DROP POLICY IF EXISTS board_snapshots_update_teacher ON public.board_snapshots;
CREATE POLICY board_snapshots_update_teacher
  ON public.board_snapshots FOR UPDATE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()))
  WITH CHECK (teacher_id = auth.uid() AND public.is_session_teacher(session_id, auth.uid()));

DROP POLICY IF EXISTS board_snapshots_delete_teacher ON public.board_snapshots;
CREATE POLICY board_snapshots_delete_teacher
  ON public.board_snapshots FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 6.8 polls policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS polls_select_scoped ON public.polls;
CREATE POLICY polls_select_scoped
  ON public.polls FOR SELECT
  TO authenticated
  USING (
    public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS polls_insert_teacher ON public.polls;
CREATE POLICY polls_insert_teacher
  ON public.polls FOR INSERT
  TO authenticated
  WITH CHECK (
    teacher_id = auth.uid()
    AND public.is_session_teacher(session_id, auth.uid())
  );

DROP POLICY IF EXISTS polls_update_teacher ON public.polls;
CREATE POLICY polls_update_teacher
  ON public.polls FOR UPDATE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()))
  WITH CHECK (teacher_id = auth.uid() AND public.is_session_teacher(session_id, auth.uid()));

DROP POLICY IF EXISTS polls_delete_teacher ON public.polls;
CREATE POLICY polls_delete_teacher
  ON public.polls FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 6.9 poll_responses policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS poll_responses_select_scoped ON public.poll_responses;
CREATE POLICY poll_responses_select_scoped
  ON public.poll_responses FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_session_teacher(session_id, auth.uid())
  );

DROP POLICY IF EXISTS poll_responses_insert_student ON public.poll_responses;
CREATE POLICY poll_responses_insert_student
  ON public.poll_responses FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS poll_responses_update_student ON public.poll_responses;
CREATE POLICY poll_responses_update_student
  ON public.poll_responses FOR UPDATE
  TO authenticated
  USING (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
  )
  WITH CHECK (
    student_id = auth.uid()
    AND public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS poll_responses_delete_teacher ON public.poll_responses;
CREATE POLICY poll_responses_delete_teacher
  ON public.poll_responses FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 6.10 chat_messages policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS chat_messages_select_scoped ON public.chat_messages;
CREATE POLICY chat_messages_select_scoped
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING (
    public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS chat_messages_insert_scoped ON public.chat_messages;
CREATE POLICY chat_messages_insert_scoped
  ON public.chat_messages FOR INSERT
  TO authenticated
  WITH CHECK (
    sender_id = auth.uid()
    AND (
      public.is_session_teacher(session_id, auth.uid())
      OR (
        public.is_admitted_participant(session_id, auth.uid())
        AND EXISTS (
          SELECT 1
          FROM public.sessions s
          WHERE s.id = chat_messages.session_id
            AND s.chat_enabled = true
            AND s.status <> 'ended'
        )
      )
    )
  );

DROP POLICY IF EXISTS chat_messages_delete_teacher_or_sender ON public.chat_messages;
CREATE POLICY chat_messages_delete_teacher_or_sender
  ON public.chat_messages FOR DELETE
  TO authenticated
  USING (
    sender_id = auth.uid()
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- -----------------------------------------------------------------------------
-- 6.11 engagement_logs policies
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS engagement_logs_select_scoped ON public.engagement_logs;
CREATE POLICY engagement_logs_select_scoped
  ON public.engagement_logs FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_session_teacher(session_id, auth.uid())
  );

DROP POLICY IF EXISTS engagement_logs_insert_admitted_student ON public.engagement_logs;
CREATE POLICY engagement_logs_insert_admitted_student
  ON public.engagement_logs FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND (
      public.is_admitted_participant(session_id, auth.uid())
      OR public.is_session_teacher(session_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS engagement_logs_delete_teacher ON public.engagement_logs;
CREATE POLICY engagement_logs_delete_teacher
  ON public.engagement_logs FOR DELETE
  TO authenticated
  USING (public.is_session_teacher(session_id, auth.uid()));

-- =============================================================================
-- 7. Storage Bucket: board-assets & Storage Object RLS Policies
--    Object path convention: <session_id>/<uploader_user_id>/<filename>
-- =============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'board-assets',
  'board-assets',
  false,
  26214400, -- 25 MiB per file (Free-tier friendly)
  NULL -- Allow images, PDFs, voice notes, documents, archives, and any file attachment
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS board_assets_select_session_members ON storage.objects;
CREATE POLICY board_assets_select_session_members
  ON storage.objects FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'board-assets'
    AND (
      public.is_session_teacher(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
      OR public.is_admitted_participant(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS board_assets_insert_session_members ON storage.objects;
CREATE POLICY board_assets_insert_session_members
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'board-assets'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND (
      public.is_session_teacher(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
      OR public.is_admitted_participant(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
    )
  );

DROP POLICY IF EXISTS board_assets_update_owner_or_teacher ON storage.objects;
CREATE POLICY board_assets_update_owner_or_teacher
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'board-assets'
    AND (
      public.is_session_teacher(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
      OR (
        owner = auth.uid()
        AND public.is_admitted_participant(
          public.safe_uuid_from_text((storage.foldername(name))[1]),
          auth.uid()
        )
      )
    )
  )
  WITH CHECK (
    bucket_id = 'board-assets'
    AND (
      public.is_session_teacher(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
      OR (
        owner = auth.uid()
        AND public.is_admitted_participant(
          public.safe_uuid_from_text((storage.foldername(name))[1]),
          auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS board_assets_delete_owner_or_teacher ON storage.objects;
CREATE POLICY board_assets_delete_owner_or_teacher
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'board-assets'
    AND (
      public.is_session_teacher(
        public.safe_uuid_from_text((storage.foldername(name))[1]),
        auth.uid()
      )
      OR (
        owner = auth.uid()
        AND public.is_admitted_participant(
          public.safe_uuid_from_text((storage.foldername(name))[1]),
          auth.uid()
        )
      )
    )
  );

-- =============================================================================
-- 8. Realtime Publication (Notice: teacher_hidden_elements is intentionally omitted)
-- =============================================================================

DO $$
DECLARE
  tbl text;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'sessions',
      'session_participants',
      'polls',
      'poll_responses',
      'chat_messages',
      'engagement_logs'
    ])
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = tbl
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
    END IF;
  END LOOP;
END;
$$;
