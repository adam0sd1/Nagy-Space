-- =============================================================================
-- Nagy-Board Classroom — Accounts, Admin Approval & Student Onboarding Migration
-- Run in Supabase SQL Editor AFTER supabase/schema.sql
-- Safe & Idempotent
-- =============================================================================

-- =============================================================================
-- 1. Extend public.profiles Table
-- =============================================================================

-- Replace role CHECK constraint safely to support ('admin', 'teacher', 'student')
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

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS account_status text NOT NULL DEFAULT 'approved'
    CHECK (account_status IN ('pending', 'approved', 'rejected', 'suspended')),
  ADD COLUMN IF NOT EXISTS whatsapp_phone text,
  ADD COLUMN IF NOT EXISTS auto_approve_students boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rejection_reason text,
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_profiles_account_status ON public.profiles(account_status);
CREATE INDEX IF NOT EXISTS idx_profiles_role_status ON public.profiles(role, account_status);

-- =============================================================================
-- 2. Create public.student_join_requests Table
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.student_join_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  student_note text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_join_requests_student_group UNIQUE (student_id, group_id)
);

CREATE INDEX IF NOT EXISTS idx_student_join_requests_teacher_status
  ON public.student_join_requests(teacher_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_student_join_requests_student_status
  ON public.student_join_requests(student_id, status);
CREATE INDEX IF NOT EXISTS idx_student_join_requests_group_id
  ON public.student_join_requests(group_id);

-- =============================================================================
-- 3. Utility & Normalization Helpers
-- =============================================================================

CREATE OR REPLACE FUNCTION public.normalize_whatsapp_phone(raw_phone text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_clean text;
BEGIN
  IF raw_phone IS NULL THEN
    RETURN NULL;
  END IF;

  -- Convert Arabic-Indic / Eastern Arabic digits to ASCII digits
  v_clean := translate(
    raw_phone,
    '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
    '01234567890123456789'
  );
  v_clean := regexp_replace(v_clean, '\D', '', 'g');

  IF v_clean = '' THEN
    RETURN NULL;
  END IF;

  IF v_clean LIKE '00%' THEN
    v_clean := substr(v_clean, 3);
  END IF;

  -- Normalize Egyptian mobile format: 010/011/012/015xxxxxxxx -> 201...
  IF v_clean ~ '^01[0125][0-9]{8}$' THEN
    v_clean := '2' || v_clean;
  END IF;

  IF char_length(v_clean) < 8 OR char_length(v_clean) > 16 THEN
    RETURN NULL;
  END IF;

  RETURN v_clean;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_account_status()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.account_status
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_approved_user(target_user_id uuid DEFAULT auth.uid())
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
      AND p.account_status = 'approved'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_admin(target_user_id uuid DEFAULT auth.uid())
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
      AND p.role = 'admin'
      AND p.account_status = 'approved'
  );
$$;

-- Update is_teacher() to require BOTH role = 'teacher' AND account_status = 'approved'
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
    SELECT 1
    FROM public.profiles p
    WHERE p.id = target_user_id
      AND p.role = 'student'
      AND p.account_status = 'approved'
  );
$$;

-- Tighten group/session helpers so suspended/pending/rejected accounts immediately lose access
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
      AND public.is_teacher(target_user_id)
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
      AND public.is_teacher(target_user_id)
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
      AND public.is_approved_student(target_user_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.can_access_session(target_session_id uuid, target_user_id uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_approved_user(target_user_id)
    AND EXISTS (
      SELECT 1
      FROM public.sessions s
      WHERE s.id = target_session_id
        AND (
          (s.teacher_id = target_user_id AND public.is_teacher(target_user_id))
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

-- =============================================================================
-- 4. Registration Security, Auto/Manual Approval & Field Guards
-- =============================================================================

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
  v_whatsapp text;
  v_req_teacher_id uuid;
  v_req_group_id uuid;
  v_student_note text;
  v_teacher_auto_approve boolean := false;
  v_valid_teacher boolean := false;
  v_valid_group boolean := false;
  v_initial_status text := 'pending';
  v_approved_by uuid := NULL;
  v_approved_at timestamptz := NULL;
BEGIN
  -- Strictly block admin self-registration; force anything other than 'teacher' or 'student' to 'student'
  v_raw_role := lower(btrim(COALESCE(NEW.raw_user_meta_data ->> 'role', '')));
  IF v_raw_role NOT IN ('teacher', 'student') THEN
    v_raw_role := 'student';
  END IF;

  v_full_name := btrim(
    COALESCE(
      NEW.raw_user_meta_data ->> 'full_name',
      NEW.raw_user_meta_data ->> 'name',
      split_part(COALESCE(NEW.email, ''), '@', 1),
      ''
    )
  );
  IF v_full_name = '' THEN
    v_full_name := 'مستخدم';
  END IF;

  v_avatar_url := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'avatar_url', '')), '');
  v_whatsapp := public.normalize_whatsapp_phone(NEW.raw_user_meta_data ->> 'whatsapp_phone');
  v_student_note := NULLIF(btrim(COALESCE(NEW.raw_user_meta_data ->> 'student_note', '')), '');

  IF v_raw_role = 'teacher' THEN
    -- Every newly registered teacher starts pending admin review
    v_initial_status := 'pending';

    INSERT INTO public.profiles (
      id, full_name, email, role, avatar_url,
      account_status, whatsapp_phone, auto_approve_students
    )
    VALUES (
      NEW.id,
      v_full_name,
      COALESCE(NEW.email, NEW.id::text || '@users.local'),
      'teacher',
      v_avatar_url,
      v_initial_status,
      v_whatsapp,
      false
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
  END IF;

  -- Student registration flow
  v_req_teacher_id := public.safe_uuid_from_text(NEW.raw_user_meta_data ->> 'requested_teacher_id');
  v_req_group_id := public.safe_uuid_from_text(NEW.raw_user_meta_data ->> 'requested_group_id');

  IF v_req_teacher_id IS NOT NULL THEN
    SELECT true, COALESCE(p.auto_approve_students, false)
    INTO v_valid_teacher, v_teacher_auto_approve
    FROM public.profiles p
    WHERE p.id = v_req_teacher_id
      AND p.role = 'teacher'
      AND p.account_status = 'approved';

    IF v_valid_teacher AND v_req_group_id IS NOT NULL THEN
      SELECT true INTO v_valid_group
      FROM public.groups g
      WHERE g.id = v_req_group_id
        AND g.teacher_id = v_req_teacher_id;
    END IF;
  END IF;

  IF v_valid_teacher AND v_valid_group AND v_teacher_auto_approve THEN
    v_initial_status := 'approved';
    v_approved_by := v_req_teacher_id;
    v_approved_at := now();
  ELSE
    v_initial_status := 'pending';
  END IF;

  INSERT INTO public.profiles (
    id, full_name, email, role, avatar_url,
    account_status, whatsapp_phone, approved_by, approved_at
  )
  VALUES (
    NEW.id,
    v_full_name,
    COALESCE(NEW.email, NEW.id::text || '@users.local'),
    'student',
    v_avatar_url,
    v_initial_status,
    v_whatsapp,
    v_approved_by,
    v_approved_at
  )
  ON CONFLICT (id) DO NOTHING;

  IF v_valid_teacher AND v_valid_group THEN
    IF v_teacher_auto_approve THEN
      INSERT INTO public.group_members (group_id, student_id)
      VALUES (v_req_group_id, NEW.id)
      ON CONFLICT (group_id, student_id) DO NOTHING;

      INSERT INTO public.student_join_requests (
        student_id, teacher_id, group_id, status, student_note, reviewed_at
      )
      VALUES (
        NEW.id, v_req_teacher_id, v_req_group_id, 'approved', v_student_note, now()
      )
      ON CONFLICT (student_id, group_id) DO UPDATE SET
        status = 'approved',
        reviewed_at = now();
    ELSE
      INSERT INTO public.student_join_requests (
        student_id, teacher_id, group_id, status, student_note
      )
      VALUES (
        NEW.id, v_req_teacher_id, v_req_group_id, 'pending', v_student_note
      )
      ON CONFLICT (student_id, group_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Prevent users from altering role, account_status, approved_by, approved_at, rejection_reason directly
CREATE OR REPLACE FUNCTION public.prevent_profile_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trusted_internal boolean;
BEGIN
  v_trusted_internal :=
    auth.role() = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin')
    OR current_setting('nb.bypass_profile_guard', true) = '1'
    OR public.is_admin(auth.uid());

  IF NOT v_trusted_internal THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.account_status IS DISTINCT FROM OLD.account_status
       OR NEW.approved_by IS DISTINCT FROM OLD.approved_by
       OR NEW.approved_at IS DISTINCT FROM OLD.approved_at
       OR NEW.rejection_reason IS DISTINCT FROM OLD.rejection_reason THEN
      RAISE EXCEPTION 'Updating profile role or approval status is strictly prohibited';
    END IF;
  END IF;

  IF NEW.whatsapp_phone IS DISTINCT FROM OLD.whatsapp_phone AND NEW.whatsapp_phone IS NOT NULL THEN
    NEW.whatsapp_phone := public.normalize_whatsapp_phone(NEW.whatsapp_phone);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_prevent_role_change ON public.profiles;
CREATE TRIGGER trg_profiles_prevent_role_change
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_role_change();

-- =============================================================================
-- 5. Public Registration Directory & Onboarding / Review RPCs
-- =============================================================================

CREATE OR REPLACE FUNCTION public.get_registration_directory()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'teacher_id', p.id,
        'full_name', p.full_name,
        'whatsapp_phone', p.whatsapp_phone,
        'auto_approve_students', p.auto_approve_students,
        'groups', COALESCE(
          (
            SELECT jsonb_agg(
              jsonb_build_object(
                'id', g.id,
                'name', g.name
              )
              ORDER BY g.name ASC
            )
            FROM public.groups g
            WHERE g.teacher_id = p.id
          ),
          '[]'::jsonb
        )
      )
      ORDER BY p.full_name ASC
    ),
    '[]'::jsonb
  )
  FROM public.profiles p
  WHERE p.role = 'teacher'
    AND p.account_status = 'approved';
$$;

REVOKE ALL ON FUNCTION public.get_registration_directory() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_registration_directory() TO anon, authenticated;

-- Safe RPC for students (especially Google OAuth first-time users) to submit onboarding
CREATE OR REPLACE FUNCTION public.submit_student_onboarding(
  p_teacher_id uuid,
  p_group_id uuid,
  p_whatsapp text DEFAULT NULL,
  p_student_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_me public.profiles%ROWTYPE;
  v_teacher public.profiles%ROWTYPE;
  v_group public.groups%ROWTYPE;
  v_clean_phone text;
  v_clean_note text;
  v_auto boolean;
  v_req_status text;
  v_next_account_status text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_me FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF v_me.role = 'admin' THEN
    RAISE EXCEPTION 'Admin accounts cannot submit student onboarding';
  END IF;

  IF v_me.role = 'teacher' THEN
    RAISE EXCEPTION 'Teacher accounts cannot submit student onboarding';
  END IF;

  IF v_me.account_status = 'suspended' THEN
    RAISE EXCEPTION 'Account is suspended';
  END IF;

  SELECT * INTO v_teacher
  FROM public.profiles p
  WHERE p.id = p_teacher_id
    AND p.role = 'teacher'
    AND p.account_status = 'approved';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected teacher is unavailable or not yet approved';
  END IF;

  SELECT * INTO v_group
  FROM public.groups g
  WHERE g.id = p_group_id
    AND g.teacher_id = p_teacher_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Selected group does not belong to the chosen teacher';
  END IF;

  v_clean_phone := COALESCE(public.normalize_whatsapp_phone(p_whatsapp), v_me.whatsapp_phone);
  v_clean_note := NULLIF(btrim(COALESCE(p_student_note, '')), '');
  v_auto := COALESCE(v_teacher.auto_approve_students, false);

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  IF v_auto THEN
    v_req_status := 'approved';
    v_next_account_status := 'approved';

    UPDATE public.profiles
    SET
      account_status = 'approved',
      whatsapp_phone = v_clean_phone,
      rejection_reason = NULL,
      approved_by = v_teacher.id,
      approved_at = COALESCE(approved_at, now())
    WHERE id = v_uid;

    INSERT INTO public.group_members (group_id, student_id)
    VALUES (v_group.id, v_uid)
    ON CONFLICT (group_id, student_id) DO NOTHING;

    INSERT INTO public.student_join_requests (
      student_id, teacher_id, group_id, status, student_note, reviewed_at
    )
    VALUES (
      v_uid, v_teacher.id, v_group.id, 'approved', v_clean_note, now()
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'approved',
      student_note = COALESCE(EXCLUDED.student_note, public.student_join_requests.student_note),
      reviewed_at = now();
  ELSE
    v_req_status := 'pending';
    v_next_account_status := CASE
      WHEN v_me.account_status = 'approved' THEN 'approved'
      ELSE 'pending'
    END;

    UPDATE public.profiles
    SET
      account_status = v_next_account_status,
      whatsapp_phone = v_clean_phone,
      rejection_reason = CASE WHEN v_next_account_status = 'pending' THEN NULL ELSE rejection_reason END
    WHERE id = v_uid;

    INSERT INTO public.student_join_requests (
      student_id, teacher_id, group_id, status, student_note, reviewed_at
    )
    VALUES (
      v_uid, v_teacher.id, v_group.id, 'pending', v_clean_note, NULL
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'pending',
      student_note = COALESCE(EXCLUDED.student_note, public.student_join_requests.student_note),
      reviewed_at = NULL;
  END IF;

  RETURN jsonb_build_object(
    'account_status', v_next_account_status,
    'request_status', v_req_status,
    'auto_approved', v_auto,
    'teacher_id', v_teacher.id,
    'teacher_name', v_teacher.full_name,
    'teacher_whatsapp', v_teacher.whatsapp_phone,
    'group_id', v_group.id,
    'group_name', v_group.name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_onboarding(uuid, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_student_onboarding(uuid, uuid, text, text) TO authenticated;

-- Complete Google OAuth role selection safely (never grants 'admin')
CREATE OR REPLACE FUNCTION public.complete_oauth_role(
  p_role text,
  p_whatsapp text DEFAULT NULL,
  p_teacher_id uuid DEFAULT NULL,
  p_group_id uuid DEFAULT NULL,
  p_student_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_me public.profiles%ROWTYPE;
  v_target_role text;
  v_clean_phone text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_me FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF v_me.role = 'admin' THEN
    RAISE EXCEPTION 'Admin role cannot be modified via onboarding';
  END IF;

  IF v_me.account_status = 'suspended' THEN
    RAISE EXCEPTION 'Account is suspended';
  END IF;

  -- Strictly disallow 'admin'; coerce anything other than 'teacher' or 'student' to 'student'
  v_target_role := lower(btrim(COALESCE(p_role, '')));
  IF v_target_role NOT IN ('teacher', 'student') THEN
    v_target_role := 'student';
  END IF;

  IF v_target_role = 'teacher' THEN
    -- Prevent an already-active student with memberships from switching to teacher after onboarding
    IF v_me.account_status = 'approved' AND v_me.role = 'student' THEN
      RAISE EXCEPTION 'Approved student accounts cannot switch role';
    END IF;

    v_clean_phone := public.normalize_whatsapp_phone(p_whatsapp);
    IF v_clean_phone IS NULL THEN
      RAISE EXCEPTION 'Valid WhatsApp phone number is required for teacher registration';
    END IF;

    PERFORM set_config('nb.bypass_profile_guard', '1', true);

    UPDATE public.profiles
    SET
      role = 'teacher',
      account_status = CASE WHEN v_me.role = 'teacher' AND v_me.account_status = 'approved' THEN 'approved' ELSE 'pending' END,
      whatsapp_phone = v_clean_phone,
      rejection_reason = NULL
    WHERE id = v_uid;

    RETURN jsonb_build_object(
      'role', 'teacher',
      'account_status', 'pending',
      'auto_approved', false
    );
  END IF;

  -- Student path
  IF p_teacher_id IS NULL OR p_group_id IS NULL THEN
    RAISE EXCEPTION 'Teacher and group selection are required for student onboarding';
  END IF;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  UPDATE public.profiles
  SET role = 'student'
  WHERE id = v_uid AND role <> 'admin';

  RETURN public.submit_student_onboarding(p_teacher_id, p_group_id, p_whatsapp, p_student_note);
END;
$$;

REVOKE ALL ON FUNCTION public.complete_oauth_role(text, text, uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_oauth_role(text, text, uuid, uuid, text) TO authenticated;

-- Safe RPC for pending students to read their join request + teacher WhatsApp without exposing other profiles
CREATE OR REPLACE FUNCTION public.get_my_join_request_details()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (
      SELECT jsonb_build_object(
        'request_id', r.id,
        'status', r.status,
        'created_at', r.created_at,
        'reviewed_at', r.reviewed_at,
        'student_note', r.student_note,
        'teacher_id', t.id,
        'teacher_name', t.full_name,
        'teacher_whatsapp', t.whatsapp_phone,
        'auto_approve_students', t.auto_approve_students,
        'group_id', g.id,
        'group_name', g.name
      )
      FROM public.student_join_requests r
      JOIN public.profiles t ON t.id = r.teacher_id
      JOIN public.groups g ON g.id = r.group_id
      WHERE r.student_id = auth.uid()
      ORDER BY
        CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
        r.created_at DESC
      LIMIT 1
    ),
    'null'::jsonb
  );
$$;

REVOKE ALL ON FUNCTION public.get_my_join_request_details() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_join_request_details() TO authenticated;

-- Admin review RPC: approve | reject | suspend | activate
CREATE OR REPLACE FUNCTION public.admin_review_account(
  p_user_id uuid,
  p_action text,
  p_reason text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_action text := lower(btrim(COALESCE(p_action, '')));
  v_target public.profiles%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_updated public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Only approved platform administrators can review accounts';
  END IF;

  IF p_user_id = v_uid THEN
    RAISE EXCEPTION 'Administrators cannot alter their own account status';
  END IF;

  IF v_action NOT IN ('approve', 'reject', 'suspend', 'activate') THEN
    RAISE EXCEPTION 'Invalid action "%". Expected approve, reject, suspend, or activate.', p_action;
  END IF;

  SELECT * INTO v_target FROM public.profiles p WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account profile not found';
  END IF;

  IF v_target.role = 'admin' THEN
    RAISE EXCEPTION 'Cannot modify another administrator account via this action';
  END IF;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  IF v_action IN ('approve', 'activate') THEN
    UPDATE public.profiles
    SET
      account_status = 'approved',
      rejection_reason = NULL,
      approved_by = v_uid,
      approved_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_updated;

    -- If activating a student who still has a pending request, admit them into the requested group too
    IF v_target.role = 'student' THEN
      INSERT INTO public.group_members (group_id, student_id)
      SELECT r.group_id, r.student_id
      FROM public.student_join_requests r
      WHERE r.student_id = p_user_id
        AND r.status = 'pending'
      ON CONFLICT (group_id, student_id) DO NOTHING;

      UPDATE public.student_join_requests
      SET status = 'approved', reviewed_at = now()
      WHERE student_id = p_user_id
        AND status = 'pending';
    END IF;
  ELSIF v_action = 'reject' THEN
    UPDATE public.profiles
    SET
      account_status = 'rejected',
      rejection_reason = COALESCE(v_reason, 'تم رفض طلب الحساب من قبل إدارة المنصة.'),
      approved_by = v_uid,
      approved_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_updated;
  ELSE
    -- suspend
    UPDATE public.profiles
    SET
      account_status = 'suspended',
      rejection_reason = COALESCE(v_reason, 'تم تعليق الحساب من قبل إدارة المنصة.'),
      approved_by = v_uid,
      approved_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_updated;
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_review_account(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_review_account(uuid, text, text) TO authenticated;

-- Admin delete user RPC (removes from auth.users -> cascades cleanly to profiles & data)
CREATE OR REPLACE FUNCTION public.admin_delete_account(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Only approved platform administrators can delete accounts';
  END IF;

  IF p_user_id = v_uid THEN
    RAISE EXCEPTION 'Administrators cannot delete their own account';
  END IF;

  SELECT * INTO v_target FROM public.profiles p WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target account not found';
  END IF;

  IF v_target.role = 'admin' THEN
    RAISE EXCEPTION 'Cannot delete administrator accounts';
  END IF;

  DELETE FROM auth.users WHERE id = p_user_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_delete_account(uuid) TO authenticated;

-- Teacher review student join request RPC
CREATE OR REPLACE FUNCTION public.teacher_review_student_request(
  p_request_id uuid,
  p_action text,
  p_reason text DEFAULT NULL
)
RETURNS public.student_join_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_action text := lower(btrim(COALESCE(p_action, '')));
  v_req public.student_join_requests%ROWTYPE;
  v_student public.profiles%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_has_other_approved boolean := false;
  v_updated public.student_join_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_teacher(v_uid) THEN
    RAISE EXCEPTION 'Only approved teachers can review student join requests';
  END IF;

  IF v_action NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid action "%". Expected approve or reject.', p_action;
  END IF;

  SELECT * INTO v_req
  FROM public.student_join_requests r
  WHERE r.id = p_request_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student join request not found';
  END IF;

  IF v_req.teacher_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Access denied: this request belongs to another teacher';
  END IF;

  SELECT * INTO v_student FROM public.profiles p WHERE p.id = v_req.student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found';
  END IF;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  IF v_action = 'approve' THEN
    IF v_student.account_status = 'suspended' THEN
      RAISE EXCEPTION 'This student account is currently suspended by platform administration';
    END IF;

    UPDATE public.student_join_requests
    SET status = 'approved', reviewed_at = now()
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    INSERT INTO public.group_members (group_id, student_id)
    VALUES (v_req.group_id, v_req.student_id)
    ON CONFLICT (group_id, student_id) DO NOTHING;

    UPDATE public.profiles
    SET
      account_status = 'approved',
      rejection_reason = NULL,
      approved_by = v_uid,
      approved_at = COALESCE(approved_at, now())
    WHERE id = v_req.student_id
      AND role = 'student';
  ELSE
    UPDATE public.student_join_requests
    SET status = 'rejected', reviewed_at = now()
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    -- Remove from group if previously added
    DELETE FROM public.group_members
    WHERE group_id = v_req.group_id
      AND student_id = v_req.student_id;

    -- Only mark student profile rejected if they have no other approved memberships
    SELECT EXISTS (
      SELECT 1 FROM public.group_members gm WHERE gm.student_id = v_req.student_id
    ) INTO v_has_other_approved;

    IF NOT v_has_other_approved AND v_student.account_status <> 'suspended' THEN
      UPDATE public.profiles
      SET
        account_status = 'rejected',
        rejection_reason = COALESCE(v_reason, 'لم يتم قبول طلب الانضمام من قبل المعلم.'),
        approved_by = v_uid,
        approved_at = now()
      WHERE id = v_req.student_id
        AND role = 'student';
    END IF;
  END IF;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_review_student_request(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.teacher_review_student_request(uuid, text, text) TO authenticated;

-- Update existing invite/room join RPCs to strictly require account_status = 'approved'
CREATE OR REPLACE FUNCTION public.join_group_by_invite_code(p_invite_code text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_status text;
  v_group_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT p.role, p.account_status INTO v_role, v_status
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only student accounts can join a group by invite code';
  END IF;

  IF v_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Your account must be approved before joining groups';
  END IF;

  SELECT g.id INTO v_group_id
  FROM public.groups g
  JOIN public.profiles t ON t.id = g.teacher_id
  WHERE g.invite_code = upper(btrim(COALESCE(p_invite_code, '')))
    AND t.account_status = 'approved';

  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'Invalid group invite code';
  END IF;

  INSERT INTO public.group_members (group_id, student_id)
  VALUES (v_group_id, v_user_id)
  ON CONFLICT (group_id, student_id) DO NOTHING;

  RETURN v_group_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.join_session_by_room_code(p_room_code text)
RETURNS public.session_participants
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_role text;
  v_status text;
  v_session public.sessions%ROWTYPE;
  v_existing public.session_participants%ROWTYPE;
  v_initial_status text;
  v_result public.session_participants%ROWTYPE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT p.role, p.account_status INTO v_role, v_status
  FROM public.profiles p
  WHERE p.id = v_user_id;

  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only students can join a classroom session via room code';
  END IF;

  IF v_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Your account is not approved yet';
  END IF;

  SELECT s.* INTO v_session
  FROM public.sessions s
  JOIN public.profiles t ON t.id = s.teacher_id
  WHERE s.room_code = upper(btrim(COALESCE(p_room_code, '')))
    AND t.account_status = 'approved';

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

-- =============================================================================
-- 6. Updated Row Level Security (RLS) Policies
-- =============================================================================

ALTER TABLE public.student_join_requests ENABLE ROW LEVEL SECURITY;

-- 6.1 student_join_requests policies
DROP POLICY IF EXISTS student_join_requests_select_scoped ON public.student_join_requests;
CREATE POLICY student_join_requests_select_scoped
  ON public.student_join_requests FOR SELECT
  TO authenticated
  USING (
    student_id = auth.uid()
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  );

DROP POLICY IF EXISTS student_join_requests_insert_self ON public.student_join_requests;
CREATE POLICY student_join_requests_insert_self
  ON public.student_join_requests FOR INSERT
  TO authenticated
  WITH CHECK (
    student_id = auth.uid()
    AND public.get_my_role() = 'student'
  );

DROP POLICY IF EXISTS student_join_requests_delete_scoped ON public.student_join_requests;
CREATE POLICY student_join_requests_delete_scoped
  ON public.student_join_requests FOR DELETE
  TO authenticated
  USING (
    student_id = auth.uid()
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  );

-- 6.2 profiles policies (include admin SELECT + teacher visibility over requesting students)
DROP POLICY IF EXISTS profiles_select_related ON public.profiles;
CREATE POLICY profiles_select_related
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.is_admin(auth.uid())
    -- Teacher sees students in their groups, participants in their sessions, or pending/reviewed join requests
    OR (
      public.is_teacher(auth.uid())
      AND (
        EXISTS (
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
        OR EXISTS (
          SELECT 1
          FROM public.student_join_requests r
          WHERE r.student_id = profiles.id
            AND r.teacher_id = auth.uid()
        )
      )
    )
    -- Approved student sees teachers of their groups/sessions and admitted co-participants
    OR (
      public.is_approved_student(auth.uid())
      AND (
        EXISTS (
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
      )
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
    AND account_status = public.get_my_account_status()
  );

-- 6.3 groups policies (approved required + admin SELECT)
DROP POLICY IF EXISTS groups_select_member_or_teacher ON public.groups;
CREATE POLICY groups_select_member_or_teacher
  ON public.groups FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR (public.is_approved_student(auth.uid()) AND public.is_group_member(id, auth.uid()))
  );

-- 6.4 group_members policies (approved required + admin SELECT)
DROP POLICY IF EXISTS group_members_select_scoped ON public.group_members;
CREATE POLICY group_members_select_scoped
  ON public.group_members FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (student_id = auth.uid() AND public.is_approved_student(auth.uid()))
    OR public.is_group_teacher(group_id, auth.uid())
  );

-- 6.5 sessions policies (approved required + admin SELECT)
DROP POLICY IF EXISTS sessions_select_scoped ON public.sessions;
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

DROP POLICY IF EXISTS sessions_update_teacher ON public.sessions;
CREATE POLICY sessions_update_teacher
  ON public.sessions FOR UPDATE
  TO authenticated
  USING (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  WITH CHECK (
    teacher_id = auth.uid()
    AND public.is_teacher(auth.uid())
    AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
  );

DROP POLICY IF EXISTS sessions_delete_teacher ON public.sessions;
CREATE POLICY sessions_delete_teacher
  ON public.sessions FOR DELETE
  TO authenticated
  USING (teacher_id = auth.uid() AND public.is_teacher(auth.uid()));

-- 6.6 session_participants policies (approved required + admin SELECT)
DROP POLICY IF EXISTS session_participants_select_scoped ON public.session_participants;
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

DROP POLICY IF EXISTS session_participants_insert_teacher_or_self ON public.session_participants;
CREATE POLICY session_participants_insert_teacher_or_self
  ON public.session_participants FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_session_teacher(session_id, auth.uid())
    OR (
      user_id = auth.uid()
      AND public.is_approved_student(auth.uid())
    )
  );

DROP POLICY IF EXISTS session_participants_update_teacher_or_self ON public.session_participants;
CREATE POLICY session_participants_update_teacher_or_self
  ON public.session_participants FOR UPDATE
  TO authenticated
  USING (
    public.is_session_teacher(session_id, auth.uid())
    OR (user_id = auth.uid() AND status = 'admitted' AND public.is_approved_student(auth.uid()))
  )
  WITH CHECK (
    public.is_session_teacher(session_id, auth.uid())
    OR (user_id = auth.uid() AND status = 'admitted' AND public.is_approved_student(auth.uid()))
  );

-- 6.7 Admin SELECT visibility on snapshots, polls, responses, chat, and engagement logs
DROP POLICY IF EXISTS board_snapshots_select_scoped ON public.board_snapshots;
CREATE POLICY board_snapshots_select_scoped
  ON public.board_snapshots FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS polls_select_scoped ON public.polls;
CREATE POLICY polls_select_scoped
  ON public.polls FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS poll_responses_select_scoped ON public.poll_responses;
CREATE POLICY poll_responses_select_scoped
  ON public.poll_responses FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (student_id = auth.uid() AND public.is_approved_student(auth.uid()))
    OR public.is_session_teacher(session_id, auth.uid())
  );

DROP POLICY IF EXISTS chat_messages_select_scoped ON public.chat_messages;
CREATE POLICY chat_messages_select_scoped
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR public.is_session_teacher(session_id, auth.uid())
    OR public.is_admitted_participant(session_id, auth.uid())
  );

DROP POLICY IF EXISTS engagement_logs_select_scoped ON public.engagement_logs;
CREATE POLICY engagement_logs_select_scoped
  ON public.engagement_logs FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (student_id = auth.uid() AND public.is_approved_student(auth.uid()))
    OR public.is_session_teacher(session_id, auth.uid())
  );

-- 6.8 Realtime publication for student_join_requests
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'student_join_requests'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.student_join_requests;
  END IF;
END;
$$;
