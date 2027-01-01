-- Nagy-Space pivot 2027-01-01: signup by group code or private.
-- Run in Supabase SQL editor (project nagy-space). Idempotent.
-- 1) validate_group_code: anon-safe, returns ONLY the group matching the code
--    (no teacher/group directory exposure).
CREATE OR REPLACE FUNCTION public.validate_group_code(p_invite_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v jsonb;
BEGIN
  SELECT jsonb_build_object(
    'valid', true,
    'group_name', g.name,
    'subject', g.subject,
    'teacher_name', p.full_name,
    'is_open', COALESCE(g.is_open_for_join, true),
    'is_full', (g.max_students IS NOT NULL AND
      (SELECT count(*) FROM public.group_members gm WHERE gm.group_id = g.id) >= g.max_students),
    'auto_approve', COALESCE(g.auto_approve_override, p.auto_approve_students, false)
  ) INTO v
  FROM public.groups g
  JOIN public.profiles p ON p.id = g.teacher_id
  WHERE upper(btrim(g.invite_code)) = upper(btrim(COALESCE(p_invite_code, '')))
    AND btrim(COALESCE(p_invite_code, '')) <> ''
    AND p.role = 'teacher' AND p.account_status = 'approved';
  RETURN COALESCE(v, jsonb_build_object('valid', false));
END;
$$;
REVOKE ALL ON FUNCTION public.validate_group_code(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.validate_group_code(text) TO anon, authenticated;

-- 2) handle_new_user: resolve requested_group_code metadata to group+teacher.
--    Private signup (no code) => pending profile, no membership/request;
--    admin distributes the student to a teacher/group later.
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
  v_payment_plan text;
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
  v_payment_plan := lower(btrim(COALESCE(NEW.raw_user_meta_data ->> 'payment_plan', 'per_session')));
  IF v_payment_plan NOT IN ('bundle', 'per_session') THEN
    v_payment_plan := 'per_session';
  END IF;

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

  v_req_teacher_id := public.safe_uuid_from_text(NEW.raw_user_meta_data ->> 'requested_teacher_id');
  v_req_group_id := public.safe_uuid_from_text(NEW.raw_user_meta_data ->> 'requested_group_id');

  -- Pivot 2027-01-01: student signup by group CODE (no teacher/group lists).
  -- Code resolves to group+teacher server-side; private signup sends no code.
  IF v_req_group_id IS NULL THEN
    SELECT g.id, g.teacher_id INTO v_req_group_id, v_req_teacher_id
    FROM public.groups g
    WHERE upper(btrim(g.invite_code)) = upper(btrim(COALESCE(NEW.raw_user_meta_data ->> 'requested_group_code', '')))
      AND btrim(COALESCE(NEW.raw_user_meta_data ->> 'requested_group_code', '')) <> '';
  END IF;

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
      INSERT INTO public.group_members (group_id, student_id, payment_plan)
      VALUES (v_req_group_id, NEW.id, v_payment_plan)
      ON CONFLICT (group_id, student_id) DO NOTHING;

      INSERT INTO public.student_join_requests (
        student_id, teacher_id, group_id, status, student_note, payment_plan, reviewed_at
      )
      VALUES (
        NEW.id, v_req_teacher_id, v_req_group_id, 'approved', v_student_note, v_payment_plan, now()
      )
      ON CONFLICT (student_id, group_id) DO UPDATE SET
        status = 'approved',
        payment_plan = EXCLUDED.payment_plan,
        reviewed_at = now();
    ELSE
      INSERT INTO public.student_join_requests (
        student_id, teacher_id, group_id, status, student_note, payment_plan
      )
      VALUES (
        NEW.id, v_req_teacher_id, v_req_group_id, 'pending', v_student_note, v_payment_plan
      )
      ON CONFLICT (student_id, group_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
