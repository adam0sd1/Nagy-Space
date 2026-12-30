-- =============================================================================
-- Nagy-Board — Account Creation Permissions Migration (Admin & Teacher)
-- Enables:
--   1. Approved Platform Admin creating Teacher or Student accounts directly
--      (instant confirmed email + approved status; never creates admin accounts).
--   2. Approved Teacher creating Student accounts directly and optionally
--      enrolling them into one of their own groups (enforcing max_students).
--   3. Updated profiles_select_related RLS so teachers also see students they
--      created directly even before adding them to a group.
--
-- Safe & idempotent: execute in Supabase SQL Editor after:
--   schema.sql -> migration_accounts_workflow.sql -> migration_permissions_and_groups.sql
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Admin RPC: Create Teacher or Student account
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_create_user_account(
  p_role text,
  p_full_name text,
  p_email text,
  p_password text,
  p_whatsapp text DEFAULT NULL,
  p_auto_approve_students boolean DEFAULT false,
  p_group_id uuid DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text := lower(btrim(COALESCE(p_role, '')));
  v_name text := btrim(COALESCE(p_full_name, ''));
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_password text := COALESCE(p_password, '');
  v_raw_wa text := btrim(COALESCE(p_whatsapp, ''));
  v_wa text;
  v_new_id uuid := gen_random_uuid();
  v_encrypted_pw text;
  v_meta jsonb;
  v_group public.groups%ROWTYPE;
  v_current_count integer := 0;
  v_created public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin(v_uid) THEN
    RAISE EXCEPTION 'Only approved platform admins can create user accounts';
  END IF;

  IF v_role NOT IN ('teacher', 'student') THEN
    RAISE EXCEPTION 'Admins can only create teacher or student accounts';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Full name must be between 2 and 120 characters';
  END IF;

  IF v_email = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Please enter a valid email address';
  END IF;

  IF char_length(v_password) < 6 THEN
    RAISE EXCEPTION 'Password should be at least 6 characters';
  END IF;

  IF v_raw_wa <> '' THEN
    v_wa := public.normalize_whatsapp_phone(v_raw_wa);
    IF v_wa IS NULL THEN
      RAISE EXCEPTION 'Please enter a valid WhatsApp phone number';
    END IF;
  ELSE
    v_wa := NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = v_email)
     OR EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = v_email) THEN
    RAISE EXCEPTION 'This email is already in use by another account';
  END IF;

  IF v_role = 'student' AND p_group_id IS NOT NULL THEN
    SELECT * INTO v_group
    FROM public.groups g
    WHERE g.id = p_group_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected group not found';
    END IF;

    IF v_group.max_students IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.group_members gm
      WHERE gm.group_id = p_group_id;

      IF v_current_count >= v_group.max_students THEN
        RAISE EXCEPTION 'This group has reached its maximum student capacity';
      END IF;
    END IF;
  END IF;

  v_encrypted_pw := crypt(v_password, gen_salt('bf'));
  v_meta := jsonb_build_object(
    'full_name', v_name,
    'role', v_role
  );
  IF v_wa IS NOT NULL THEN
    v_meta := v_meta || jsonb_build_object('whatsapp_phone', v_wa);
  END IF;

  INSERT INTO auth.users (
    instance_id,
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    is_sso_user,
    created_at,
    updated_at,
    confirmation_token,
    recovery_token,
    email_change_token_new,
    email_change,
    email_change_token_current,
    reauthentication_token,
    phone_change,
    phone_change_token
  )
  VALUES (
    '00000000-0000-0000-0000-000000000000',
    v_new_id,
    'authenticated',
    'authenticated',
    v_email,
    v_encrypted_pw,
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    v_meta,
    false,
    now(),
    now(),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    ''
  );

  INSERT INTO auth.identities (
    id,
    user_id,
    provider_id,
    identity_data,
    provider,
    last_sign_in_at,
    created_at,
    updated_at
  )
  VALUES (
    gen_random_uuid(),
    v_new_id,
    v_new_id::text,
    jsonb_build_object(
      'sub', v_new_id::text,
      'email', v_email,
      'email_verified', true,
      'phone_verified', false
    ),
    'email',
    now(),
    now(),
    now()
  );

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  INSERT INTO public.profiles (
    id,
    full_name,
    email,
    role,
    account_status,
    whatsapp_phone,
    auto_approve_students,
    rejection_reason,
    approved_by,
    approved_at
  )
  VALUES (
    v_new_id,
    v_name,
    v_email,
    v_role,
    'approved',
    v_wa,
    CASE WHEN v_role = 'teacher' THEN COALESCE(p_auto_approve_students, false) ELSE false END,
    NULL,
    v_uid,
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    email = EXCLUDED.email,
    role = EXCLUDED.role,
    account_status = 'approved',
    whatsapp_phone = EXCLUDED.whatsapp_phone,
    auto_approve_students = EXCLUDED.auto_approve_students,
    rejection_reason = NULL,
    approved_by = v_uid,
    approved_at = now(),
    updated_at = now()
  RETURNING * INTO v_created;

  IF v_role = 'student' AND p_group_id IS NOT NULL THEN
    INSERT INTO public.group_members (group_id, student_id)
    VALUES (p_group_id, v_new_id)
    ON CONFLICT (group_id, student_id) DO NOTHING;

    INSERT INTO public.student_join_requests (
      student_id,
      teacher_id,
      group_id,
      status,
      reviewed_at
    )
    VALUES (
      v_new_id,
      v_group.teacher_id,
      p_group_id,
      'approved',
      now()
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'approved',
      reviewed_at = now();
  END IF;

  RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_create_user_account(text, text, text, text, text, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_create_user_account(text, text, text, text, text, boolean, uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Teacher RPC: Create Student account directly
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.teacher_create_student_account(
  p_full_name text,
  p_email text,
  p_password text,
  p_whatsapp text DEFAULT NULL,
  p_group_id uuid DEFAULT NULL
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_full_name, ''));
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_password text := COALESCE(p_password, '');
  v_raw_wa text := btrim(COALESCE(p_whatsapp, ''));
  v_wa text;
  v_new_id uuid := gen_random_uuid();
  v_encrypted_pw text;
  v_meta jsonb;
  v_group public.groups%ROWTYPE;
  v_current_count integer := 0;
  v_created public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public.is_teacher(v_uid) THEN
    RAISE EXCEPTION 'Only approved teachers can create student accounts';
  END IF;

  IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
    RAISE EXCEPTION 'Full name must be between 2 and 120 characters';
  END IF;

  IF v_email = '' OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Please enter a valid email address';
  END IF;

  IF char_length(v_password) < 6 THEN
    RAISE EXCEPTION 'Password should be at least 6 characters';
  END IF;

  IF v_raw_wa <> '' THEN
    v_wa := public.normalize_whatsapp_phone(v_raw_wa);
    IF v_wa IS NULL THEN
      RAISE EXCEPTION 'Please enter a valid WhatsApp phone number';
    END IF;
  ELSE
    v_wa := NULL;
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = v_email)
     OR EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = v_email) THEN
    RAISE EXCEPTION 'This email is already in use by another account';
  END IF;

  IF p_group_id IS NOT NULL THEN
    SELECT * INTO v_group
    FROM public.groups g
    WHERE g.id = p_group_id
    FOR UPDATE;

    IF NOT FOUND OR v_group.teacher_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'Only the owner teacher can enroll students into this group';
    END IF;

    IF v_group.max_students IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.group_members gm
      WHERE gm.group_id = p_group_id;

      IF v_current_count >= v_group.max_students THEN
        RAISE EXCEPTION 'This group has reached its maximum student capacity';
      END IF;
    END IF;
  END IF;

  v_encrypted_pw := crypt(v_password, gen_salt('bf'));
  v_meta := jsonb_build_object(
    'full_name', v_name,
    'role', 'student'
  );
  IF v_wa IS NOT NULL THEN
    v_meta := v_meta || jsonb_build_object('whatsapp_phone', v_wa);
  END IF;

  INSERT INTO auth.users (
    instance_id,
    id,
    aud,
    role,
    email,
    encrypted_password,
    email_confirmed_at,
    raw_app_meta_data,
    raw_user_meta_data,
    is_sso_user,
    created_at,
    updated_at,
    confirmation_token,
    recovery_token,
    email_change_token_new,
    email_change,
    email_change_token_current,
    reauthentication_token,
    phone_change,
    phone_change_token
  )
  VALUES (
    '00000000-0000-0000-0000-000000000000',
    v_new_id,
    'authenticated',
    'authenticated',
    v_email,
    v_encrypted_pw,
    now(),
    '{"provider":"email","providers":["email"]}'::jsonb,
    v_meta,
    false,
    now(),
    now(),
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    ''
  );

  INSERT INTO auth.identities (
    id,
    user_id,
    provider_id,
    identity_data,
    provider,
    last_sign_in_at,
    created_at,
    updated_at
  )
  VALUES (
    gen_random_uuid(),
    v_new_id,
    v_new_id::text,
    jsonb_build_object(
      'sub', v_new_id::text,
      'email', v_email,
      'email_verified', true,
      'phone_verified', false
    ),
    'email',
    now(),
    now(),
    now()
  );

  PERFORM set_config('nb.bypass_profile_guard', '1', true);

  INSERT INTO public.profiles (
    id,
    full_name,
    email,
    role,
    account_status,
    whatsapp_phone,
    auto_approve_students,
    rejection_reason,
    approved_by,
    approved_at
  )
  VALUES (
    v_new_id,
    v_name,
    v_email,
    'student',
    'approved',
    v_wa,
    false,
    NULL,
    v_uid,
    now()
  )
  ON CONFLICT (id) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    email = EXCLUDED.email,
    role = 'student',
    account_status = 'approved',
    whatsapp_phone = EXCLUDED.whatsapp_phone,
    auto_approve_students = false,
    rejection_reason = NULL,
    approved_by = v_uid,
    approved_at = now(),
    updated_at = now()
  RETURNING * INTO v_created;

  IF p_group_id IS NOT NULL THEN
    INSERT INTO public.group_members (group_id, student_id)
    VALUES (p_group_id, v_new_id)
    ON CONFLICT (group_id, student_id) DO NOTHING;

    INSERT INTO public.student_join_requests (
      student_id,
      teacher_id,
      group_id,
      status,
      reviewed_at
    )
    VALUES (
      v_new_id,
      v_uid,
      p_group_id,
      'approved',
      now()
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'approved',
      reviewed_at = now();
  END IF;

  RETURN v_created;
END;
$$;

REVOKE ALL ON FUNCTION public.teacher_create_student_account(text, text, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.teacher_create_student_account(text, text, text, text, uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. Ensure teachers can see students they created directly in profiles RLS
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS profiles_select_related ON public.profiles;
CREATE POLICY profiles_select_related
  ON public.profiles FOR SELECT
  TO authenticated
  USING (
    id = auth.uid()
    OR public.is_admin(auth.uid())
    OR (
      public.is_teacher(auth.uid())
      AND (
        (profiles.role = 'student' AND profiles.approved_by = auth.uid())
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
        OR EXISTS (
          SELECT 1
          FROM public.student_join_requests r
          WHERE r.student_id = profiles.id
            AND r.teacher_id = auth.uid()
        )
      )
    )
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
            AND sp.status = 'admitted'
        )
        OR EXISTS (
          SELECT 1
          FROM public.session_participants me
          JOIN public.session_participants other ON other.session_id = me.session_id
          WHERE me.user_id = auth.uid()
            AND me.status = 'admitted'
            AND other.user_id = profiles.id
            AND other.status = 'admitted'
        )
        OR EXISTS (
          SELECT 1
          FROM public.student_join_requests r
          WHERE r.student_id = auth.uid()
            AND r.teacher_id = profiles.id
        )
      )
    )
  );
