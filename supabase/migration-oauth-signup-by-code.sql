-- Nagy-Space 2027-01-02: Google/email signup — student never picks a teacher.
-- Student enters the teacher's GROUP CODE (or private); after finishing, the
-- client shows a ready WhatsApp message to that teacher (copy + send).
-- Run in Supabase SQL editor (project nagy-space). Idempotent.
--
-- 1) validate_group_code also returns teacher_whatsapp so the ready message
--    can be sent right after email signup (even before email confirmation).
--    Still ONLY for the group matching the code the teacher handed out.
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
    'teacher_whatsapp', p.whatsapp_phone,
    'is_open', COALESCE(g.is_open_for_join, true),
    'is_full', (g.max_students IS NOT NULL AND
      (SELECT count(*) FROM public.group_members gm WHERE gm.group_id = g.id) >= g.max_students),
    'auto_approve', COALESCE(g.auto_approve_override, p.auto_approve_students, false),
    'schedule_slots', COALESCE(g.schedule_slots, '[]'::jsonb),
    'schedule_days', COALESCE(to_jsonb(g.schedule_days), '[]'::jsonb),
    'schedule_time', g.schedule_time,
    'session_duration_minutes', g.session_duration_minutes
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

-- 2) complete_oauth_by_group_code: finish a Google (OAuth) signup by group
--    code or private — no teacher/group directory selection.
--    p_group_code NULL/empty + student => private (pending, admin distributes).
CREATE OR REPLACE FUNCTION public.complete_oauth_by_group_code(
  p_role text,
  p_whatsapp text DEFAULT NULL,
  p_group_code text DEFAULT NULL,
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
  v_code text := upper(btrim(COALESCE(p_group_code, '')));
  v_teacher_id uuid;
  v_group_id uuid;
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

  v_target_role := lower(btrim(COALESCE(p_role, '')));
  IF v_target_role NOT IN ('teacher', 'student') THEN
    v_target_role := 'student';
  END IF;

  -- Teacher path is unchanged (WhatsApp required, admin review).
  IF v_target_role = 'teacher' THEN
    RETURN public.complete_oauth_role('teacher', p_whatsapp, NULL, NULL, NULL);
  END IF;

  IF v_me.account_status = 'approved' AND v_me.role = 'teacher' THEN
    RAISE EXCEPTION 'Approved teacher accounts cannot switch role';
  END IF;

  v_clean_phone := COALESCE(public.normalize_whatsapp_phone(p_whatsapp), v_me.whatsapp_phone);

  -- Private student: no code, admin distributes later.
  IF v_code = '' THEN
    PERFORM set_config('nb.bypass_profile_guard', '1', true);
    UPDATE public.profiles
    SET
      role = 'student',
      account_status = CASE WHEN account_status = 'approved' THEN 'approved' ELSE 'pending' END,
      whatsapp_phone = v_clean_phone,
      rejection_reason = NULL
    WHERE id = v_uid;
    RETURN jsonb_build_object(
      'role', 'student',
      'account_status', CASE WHEN v_me.account_status = 'approved' THEN 'approved' ELSE 'pending' END,
      'auto_approved', false,
      'private', true
    );
  END IF;

  -- Resolve the code server-side to its group + teacher.
  SELECT g.id, g.teacher_id INTO v_group_id, v_teacher_id
  FROM public.groups g
  JOIN public.profiles p ON p.id = g.teacher_id
  WHERE upper(btrim(g.invite_code)) = v_code
    AND p.role = 'teacher' AND p.account_status = 'approved';

  IF v_group_id IS NULL THEN
    RAISE EXCEPTION 'Group code not found';
  END IF;

  PERFORM set_config('nb.bypass_profile_guard', '1', true);
  UPDATE public.profiles SET role = 'student' WHERE id = v_uid AND role <> 'admin';

  -- Reuses capacity / open-for-join / auto-approve / join-request logic and
  -- returns teacher_name + teacher_whatsapp + group_name for the ready message.
  RETURN public.submit_student_onboarding(v_teacher_id, v_group_id, p_whatsapp, p_student_note);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_oauth_by_group_code(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_oauth_by_group_code(text, text, text, text) TO authenticated;

-- Verify
SELECT proname FROM pg_proc
WHERE proname IN ('validate_group_code', 'complete_oauth_by_group_code');
