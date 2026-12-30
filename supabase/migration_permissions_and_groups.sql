-- =============================================================================
-- Nagy-Board Classroom — Admin/Teacher Edit Permissions, Multi-Teacher/Group
-- Student Subscriptions & Rich Group Settings Migration
-- Run in Supabase SQL Editor AFTER migration_accounts_workflow.sql
-- Safe & Idempotent
-- =============================================================================

-- =============================================================================
-- 1. Extend public.groups with Capacity, Schedule & Enrollment Settings
-- =============================================================================

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS subject text,
  ADD COLUMN IF NOT EXISTS max_students integer DEFAULT NULL
    CHECK (max_students IS NULL OR max_students >= 1),
  ADD COLUMN IF NOT EXISTS schedule_days text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS schedule_time text,
  ADD COLUMN IF NOT EXISTS session_duration_minutes integer NOT NULL DEFAULT 60
    CHECK (session_duration_minutes BETWEEN 10 AND 480),
  ADD COLUMN IF NOT EXISTS is_open_for_join boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS auto_approve_override boolean DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS teacher_notes text;

-- =============================================================================
-- 2. Update Registration Directory RPC (Include Group Settings & Seat Counts)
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
                'name', g.name,
                'subject', g.subject,
                'description', g.description,
                'max_students', g.max_students,
                'current_students_count', (
                  SELECT count(*)::integer
                  FROM public.group_members gm
                  WHERE gm.group_id = g.id
                ),
                'schedule_days', COALESCE(to_jsonb(g.schedule_days), '[]'::jsonb),
                'schedule_time', g.schedule_time,
                'session_duration_minutes', g.session_duration_minutes,
                'is_open_for_join', g.is_open_for_join,
                'auto_approve', COALESCE(g.auto_approve_override, p.auto_approve_students, false),
                'is_full', (
                  g.max_students IS NOT NULL
                  AND (
                    SELECT count(*)::integer
                    FROM public.group_members gm
                    WHERE gm.group_id = g.id
                  ) >= g.max_students
                ),
                'teacher_notes', g.teacher_notes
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

-- =============================================================================
-- 3. Admin RPC: Edit Any Teacher or Student Profile Data
-- =============================================================================

CREATE OR REPLACE FUNCTION public.admin_update_user_profile(
  p_user_id uuid,
  p_full_name text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_whatsapp text DEFAULT NULL,
  p_role text DEFAULT NULL,
  p_account_status text DEFAULT NULL,
  p_auto_approve_students boolean DEFAULT NULL,
  p_rejection_reason text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target public.profiles%ROWTYPE;
  v_updated public.profiles%ROWTYPE;
  v_next_name text;
  v_next_email text;
  v_next_whatsapp text;
  v_next_role text;
  v_next_status text;
  v_next_reason text;
  v_next_auto boolean;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Only approved platform administrators can edit user profiles';
  END IF;

  SELECT * INTO v_target FROM public.profiles p WHERE p.id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user profile not found';
  END IF;

  IF v_target.role = 'admin' AND p_user_id <> v_uid THEN
    RAISE EXCEPTION 'Cannot modify another administrator account';
  END IF;

  IF p_user_id = v_uid AND (p_role IS NOT NULL OR p_account_status IS NOT NULL) THEN
    RAISE EXCEPTION 'Administrators cannot alter their own role or approval status';
  END IF;

  -- Full name
  IF p_full_name IS NOT NULL THEN
    v_next_name := btrim(p_full_name);
    IF char_length(v_next_name) < 2 THEN
      RAISE EXCEPTION 'Full name must be at least 2 characters';
    END IF;
  ELSE
    v_next_name := v_target.full_name;
  END IF;

  -- Email (sync both auth.users and public.profiles)
  IF p_email IS NOT NULL THEN
    v_next_email := lower(btrim(p_email));
    IF v_next_email = '' OR v_next_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
      RAISE EXCEPTION 'Invalid email format';
    END IF;
    IF v_next_email IS DISTINCT FROM lower(v_target.email) THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE lower(p.email) = v_next_email AND p.id <> p_user_id
      ) THEN
        RAISE EXCEPTION 'Email address is already in use by another account';
      END IF;
      BEGIN
        IF EXISTS (
          SELECT 1 FROM auth.users u
          WHERE lower(u.email) = v_next_email AND u.id <> p_user_id
        ) THEN
          RAISE EXCEPTION 'Email address is already in use by another account';
        END IF;
      EXCEPTION
        WHEN insufficient_privilege THEN
          NULL;
      END;
    END IF;
  ELSE
    v_next_email := v_target.email;
  END IF;

  -- WhatsApp (empty string clears to NULL, NULL leaves unchanged)
  IF p_whatsapp IS NOT NULL THEN
    IF btrim(p_whatsapp) = '' THEN
      v_next_whatsapp := NULL;
    ELSE
      v_next_whatsapp := public.normalize_whatsapp_phone(p_whatsapp);
      IF v_next_whatsapp IS NULL THEN
        RAISE EXCEPTION 'Valid WhatsApp phone number is required';
      END IF;
    END IF;
  ELSE
    v_next_whatsapp := v_target.whatsapp_phone;
  END IF;

  -- Role (never promote to admin from RPC)
  IF p_role IS NOT NULL THEN
    v_next_role := lower(btrim(p_role));
    IF v_next_role NOT IN ('teacher', 'student') THEN
      RAISE EXCEPTION 'Invalid role. Allowed values are teacher or student';
    END IF;
  ELSE
    v_next_role := v_target.role;
  END IF;

  -- Account status
  IF p_account_status IS NOT NULL THEN
    v_next_status := lower(btrim(p_account_status));
    IF v_next_status NOT IN ('pending', 'approved', 'rejected', 'suspended') THEN
      RAISE EXCEPTION 'Invalid account status';
    END IF;
  ELSE
    v_next_status := v_target.account_status;
  END IF;

  -- Rejection reason
  IF p_rejection_reason IS NOT NULL THEN
    v_next_reason := NULLIF(btrim(p_rejection_reason), '');
  ELSIF v_next_status = 'approved' THEN
    v_next_reason := NULL;
  ELSE
    v_next_reason := v_target.rejection_reason;
  END IF;

  v_next_auto := COALESCE(p_auto_approve_students, v_target.auto_approve_students);

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  -- Best-effort sync to auth.users (some hosted projects restrict UPDATE on auth.users)
  BEGIN
    UPDATE auth.users
    SET
      email = CASE WHEN v_next_email IS DISTINCT FROM lower(v_target.email) THEN v_next_email ELSE email END,
      raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
        || jsonb_build_object(
          'full_name', v_next_name,
          'role', v_next_role
        )
        || CASE
          WHEN v_next_whatsapp IS NOT NULL THEN jsonb_build_object('whatsapp_phone', v_next_whatsapp)
          ELSE '{}'::jsonb
        END,
      updated_at = now()
    WHERE id = p_user_id;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  -- Update public.profiles
  UPDATE public.profiles
  SET
    full_name = v_next_name,
    email = v_next_email,
    whatsapp_phone = v_next_whatsapp,
    role = v_next_role,
    account_status = v_next_status,
    auto_approve_students = CASE WHEN v_next_role = 'teacher' THEN v_next_auto ELSE false END,
    rejection_reason = v_next_reason,
    approved_by = CASE
      WHEN v_next_status = 'approved' AND v_target.account_status <> 'approved' THEN v_uid
      ELSE approved_by
    END,
    approved_at = CASE
      WHEN v_next_status = 'approved' AND v_target.account_status <> 'approved' THEN now()
      ELSE approved_at
    END
  WHERE id = p_user_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_user_profile(uuid, text, text, text, text, text, boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_user_profile(uuid, text, text, text, text, text, boolean, text) TO authenticated;

-- Allow approved admins to also update non-admin profiles directly under RLS
DROP POLICY IF EXISTS profiles_update_admin ON public.profiles;
CREATE POLICY profiles_update_admin
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_admin(auth.uid()) AND role <> 'admin')
  WITH CHECK (public.is_admin(auth.uid()) AND role IN ('teacher', 'student'));

-- =============================================================================
-- 4. Teacher RPC: Edit Enrolled / Requesting Students' Profile Data
-- =============================================================================

CREATE OR REPLACE FUNCTION public.teacher_update_student_profile(
  p_student_id uuid,
  p_full_name text DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_whatsapp text DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_student public.profiles%ROWTYPE;
  v_updated public.profiles%ROWTYPE;
  v_is_my_student boolean := false;
  v_next_name text;
  v_next_email text;
  v_next_whatsapp text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_teacher(v_uid) THEN
    RAISE EXCEPTION 'Only approved teachers can update their students';
  END IF;

  SELECT * INTO v_student FROM public.profiles p WHERE p.id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Student profile not found';
  END IF;

  IF v_student.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Target account is not a student profile';
  END IF;

  -- Verify strict relationship: student must belong to at least one of this teacher's groups, sessions, or join requests
  SELECT (
    EXISTS (
      SELECT 1
      FROM public.group_members gm
      JOIN public.groups g ON g.id = gm.group_id
      WHERE gm.student_id = p_student_id
        AND g.teacher_id = v_uid
    )
    OR EXISTS (
      SELECT 1
      FROM public.student_join_requests r
      WHERE r.student_id = p_student_id
        AND r.teacher_id = v_uid
    )
    OR EXISTS (
      SELECT 1
      FROM public.session_participants sp
      JOIN public.sessions s ON s.id = sp.session_id
      WHERE sp.user_id = p_student_id
        AND s.teacher_id = v_uid
    )
  ) INTO v_is_my_student;

  IF NOT v_is_my_student THEN
    RAISE EXCEPTION 'Access denied: this student is not enrolled with you';
  END IF;

  IF p_full_name IS NOT NULL THEN
    v_next_name := btrim(p_full_name);
    IF char_length(v_next_name) < 2 THEN
      RAISE EXCEPTION 'Full name must be at least 2 characters';
    END IF;
  ELSE
    v_next_name := v_student.full_name;
  END IF;

  IF p_email IS NOT NULL THEN
    v_next_email := lower(btrim(p_email));
    IF v_next_email = '' OR v_next_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
      RAISE EXCEPTION 'Invalid email format';
    END IF;
    IF v_next_email IS DISTINCT FROM lower(v_student.email) THEN
      IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE lower(p.email) = v_next_email AND p.id <> p_student_id
      ) THEN
        RAISE EXCEPTION 'Email address is already in use by another account';
      END IF;
      BEGIN
        IF EXISTS (
          SELECT 1 FROM auth.users u
          WHERE lower(u.email) = v_next_email AND u.id <> p_student_id
        ) THEN
          RAISE EXCEPTION 'Email address is already in use by another account';
        END IF;
      EXCEPTION
        WHEN insufficient_privilege THEN
          NULL;
      END;
    END IF;
  ELSE
    v_next_email := v_student.email;
  END IF;

  IF p_whatsapp IS NOT NULL THEN
    IF btrim(p_whatsapp) = '' THEN
      v_next_whatsapp := NULL;
    ELSE
      v_next_whatsapp := public.normalize_whatsapp_phone(p_whatsapp);
      IF v_next_whatsapp IS NULL THEN
        RAISE EXCEPTION 'Valid WhatsApp phone number is required';
      END IF;
    END IF;
  ELSE
    v_next_whatsapp := v_student.whatsapp_phone;
  END IF;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  BEGIN
    UPDATE auth.users
    SET
      email = CASE WHEN v_next_email IS DISTINCT FROM lower(v_student.email) THEN v_next_email ELSE email END,
      raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb)
        || jsonb_build_object('full_name', v_next_name)
        || CASE
          WHEN v_next_whatsapp IS NOT NULL THEN jsonb_build_object('whatsapp_phone', v_next_whatsapp)
          ELSE '{}'::jsonb
        END,
      updated_at = now()
    WHERE id = p_student_id;
  EXCEPTION
    WHEN insufficient_privilege THEN
      NULL;
  END;

  UPDATE public.profiles
  SET
    full_name = v_next_name,
    email = v_next_email,
    whatsapp_phone = v_next_whatsapp
  WHERE id = p_student_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_update_student_profile(uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.teacher_update_student_profile(uuid, text, text, text) TO authenticated;

-- =============================================================================
-- 5. Enforce Group Capacity, Open-for-Join & Per-Group Auto-Approve
-- =============================================================================

-- 5.1 Update submit_student_onboarding (supports initial onboarding AND multi-teacher/group joins)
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
  v_already_member boolean := false;
  v_current_count integer := 0;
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

  SELECT EXISTS (
    SELECT 1
    FROM public.group_members gm
    WHERE gm.group_id = v_group.id
      AND gm.student_id = v_uid
  ) INTO v_already_member;

  IF v_already_member THEN
    RETURN jsonb_build_object(
      'account_status', v_me.account_status,
      'request_status', 'approved',
      'auto_approved', true,
      'already_member', true,
      'teacher_id', v_teacher.id,
      'teacher_name', v_teacher.full_name,
      'teacher_whatsapp', v_teacher.whatsapp_phone,
      'group_id', v_group.id,
      'group_name', v_group.name
    );
  END IF;

  IF NOT COALESCE(v_group.is_open_for_join, true) THEN
    RAISE EXCEPTION 'This group is currently closed for new registrations';
  END IF;

  IF v_group.max_students IS NOT NULL THEN
    SELECT count(*)::integer INTO v_current_count
    FROM public.group_members gm
    WHERE gm.group_id = v_group.id;

    IF v_current_count >= v_group.max_students THEN
      RAISE EXCEPTION 'This group has reached its maximum student capacity';
    END IF;
  END IF;

  v_clean_phone := COALESCE(public.normalize_whatsapp_phone(p_whatsapp), v_me.whatsapp_phone);
  v_clean_note := NULLIF(btrim(COALESCE(p_student_note, '')), '');
  v_auto := COALESCE(v_group.auto_approve_override, v_teacher.auto_approve_students, false);

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  IF v_auto THEN
    v_req_status := 'approved';
    v_next_account_status := 'approved';

    UPDATE public.profiles
    SET
      account_status = 'approved',
      whatsapp_phone = v_clean_phone,
      rejection_reason = NULL,
      approved_by = COALESCE(approved_by, v_teacher.id),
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
    'already_member', false,
    'teacher_id', v_teacher.id,
    'teacher_name', v_teacher.full_name,
    'teacher_whatsapp', v_teacher.whatsapp_phone,
    'group_id', v_group.id,
    'group_name', v_group.name
  );
END;
$$;

-- 5.2 Update handle_new_user to respect per-group auto_approve_override & capacity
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
  v_group_auto_override boolean := NULL;
  v_group_open boolean := true;
  v_group_max integer := NULL;
  v_group_count integer := 0;
  v_valid_teacher boolean := false;
  v_valid_group boolean := false;
  v_effective_auto boolean := false;
  v_initial_status text := 'pending';
  v_approved_by uuid := NULL;
  v_approved_at timestamptz := NULL;
BEGIN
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
      SELECT
        true,
        g.auto_approve_override,
        COALESCE(g.is_open_for_join, true),
        g.max_students
      INTO v_valid_group, v_group_auto_override, v_group_open, v_group_max
      FROM public.groups g
      WHERE g.id = v_req_group_id
        AND g.teacher_id = v_req_teacher_id;
    END IF;
  END IF;

  IF v_valid_group AND v_group_max IS NOT NULL THEN
    SELECT count(*)::integer INTO v_group_count
    FROM public.group_members gm
    WHERE gm.group_id = v_req_group_id;
  END IF;

  v_effective_auto :=
    v_valid_teacher
    AND v_valid_group
    AND v_group_open
    AND (v_group_max IS NULL OR v_group_count < v_group_max)
    AND COALESCE(v_group_auto_override, v_teacher_auto_approve, false);

  IF v_effective_auto THEN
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

  IF v_valid_teacher AND v_valid_group AND v_group_open THEN
    IF v_effective_auto THEN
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

-- 5.3 Update teacher_review_student_request to enforce max_students capacity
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
  v_group public.groups%ROWTYPE;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_has_other_approved boolean := false;
  v_already_member boolean := false;
  v_current_count integer := 0;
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

  SELECT * INTO v_group FROM public.groups g WHERE g.id = v_req.group_id;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  IF v_action = 'approve' THEN
    IF v_student.account_status = 'suspended' THEN
      RAISE EXCEPTION 'This student account is currently suspended by platform administration';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = v_req.group_id
        AND gm.student_id = v_req.student_id
    ) INTO v_already_member;

    IF NOT v_already_member AND v_group.max_students IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.group_members gm
      WHERE gm.group_id = v_req.group_id;

      IF v_current_count >= v_group.max_students THEN
        RAISE EXCEPTION 'This group has reached its maximum student capacity';
      END IF;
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
      approved_by = COALESCE(approved_by, v_uid),
      approved_at = COALESCE(approved_at, now())
    WHERE id = v_req.student_id
      AND role = 'student';
  ELSE
    UPDATE public.student_join_requests
    SET status = 'rejected', reviewed_at = now()
    WHERE id = p_request_id
    RETURNING * INTO v_updated;

    DELETE FROM public.group_members
    WHERE group_id = v_req.group_id
      AND student_id = v_req.student_id;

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

-- 5.4 Update join_group_by_invite_code to enforce max_students & is_open_for_join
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
  v_group public.groups%ROWTYPE;
  v_already_member boolean := false;
  v_current_count integer := 0;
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

  SELECT g.* INTO v_group
  FROM public.groups g
  JOIN public.profiles t ON t.id = g.teacher_id
  WHERE g.invite_code = upper(btrim(COALESCE(p_invite_code, '')))
    AND t.account_status = 'approved';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid group invite code';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = v_group.id
      AND gm.student_id = v_user_id
  ) INTO v_already_member;

  IF v_already_member THEN
    RETURN v_group.id;
  END IF;

  IF NOT COALESCE(v_group.is_open_for_join, true) THEN
    RAISE EXCEPTION 'This group is currently closed for new registrations';
  END IF;

  IF v_group.max_students IS NOT NULL THEN
    SELECT count(*)::integer INTO v_current_count
    FROM public.group_members gm
    WHERE gm.group_id = v_group.id;

    IF v_current_count >= v_group.max_students THEN
      RAISE EXCEPTION 'This group has reached its maximum student capacity';
    END IF;
  END IF;

  INSERT INTO public.group_members (group_id, student_id)
  VALUES (v_group.id, v_user_id)
  ON CONFLICT (group_id, student_id) DO NOTHING;

  RETURN v_group.id;
END;
$$;

-- 5.5 Update add_student_to_group_by_email to enforce max_students capacity
CREATE OR REPLACE FUNCTION public.add_student_to_group_by_email(p_group_id uuid, p_email text)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_student public.profiles%ROWTYPE;
  v_group public.groups%ROWTYPE;
  v_already_member boolean := false;
  v_current_count integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF NOT public.is_group_teacher(p_group_id, v_user_id) THEN
    RAISE EXCEPTION 'Only the owner teacher can add students to this group';
  END IF;

  SELECT * INTO v_group FROM public.groups g WHERE g.id = p_group_id;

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

  SELECT EXISTS (
    SELECT 1 FROM public.group_members gm
    WHERE gm.group_id = p_group_id
      AND gm.student_id = v_student.id
  ) INTO v_already_member;

  IF NOT v_already_member AND v_group.max_students IS NOT NULL THEN
    SELECT count(*)::integer INTO v_current_count
    FROM public.group_members gm
    WHERE gm.group_id = p_group_id;

    IF v_current_count >= v_group.max_students THEN
      RAISE EXCEPTION 'This group has reached its maximum student capacity';
    END IF;
  END IF;

  INSERT INTO public.group_members (group_id, student_id)
  VALUES (p_group_id, v_student.id)
  ON CONFLICT (group_id, student_id) DO NOTHING;

  -- Approve any pending join request for this student/group
  UPDATE public.student_join_requests
  SET status = 'approved', reviewed_at = now()
  WHERE group_id = p_group_id
    AND student_id = v_student.id
    AND status = 'pending';

  IF v_student.account_status = 'pending' THEN
    PERFORM set_config('nb.bypass_profile_guard', '1', true);
    UPDATE public.profiles
    SET
      account_status = 'approved',
      rejection_reason = NULL,
      approved_by = COALESCE(approved_by, v_user_id),
      approved_at = COALESCE(approved_at, now())
    WHERE id = v_student.id
    RETURNING * INTO v_student;
  END IF;

  RETURN v_student;
END;
$$;
