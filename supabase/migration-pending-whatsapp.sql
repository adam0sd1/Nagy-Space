-- Nagy-Space 2027-01-02: pending-review WhatsApp (message + copy + send).
-- Every pending case gets a ready message: student->teacher (group code),
-- private student->admin, teacher->admin. Idempotent.
-- 1) Remember WHY an account is pending when there is no join request
--    (private student), so the pending screen still shows the admin
--    WhatsApp message after a reload, not only right after submitting.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pending_review_kind text
  CHECK (pending_review_kind IN ('private_student', 'teacher'));

-- 2) complete_oauth_by_group_code: same as migration-oauth-signup-by-code,
--    plus pending_review_kind bookkeeping.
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
      pending_review_kind = 'private_student',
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
  UPDATE public.profiles SET role = 'student', pending_review_kind = NULL WHERE id = v_uid AND role <> 'admin';

  -- Reuses capacity / open-for-join / auto-approve / join-request logic and
  -- returns teacher_name + teacher_whatsapp + group_name for the ready message.
  RETURN public.submit_student_onboarding(v_teacher_id, v_group_id, p_whatsapp, p_student_note);
END;
$$;
REVOKE ALL ON FUNCTION public.complete_oauth_by_group_code(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_oauth_by_group_code(text, text, text, text) TO authenticated;

-- 3) Admin contact for pending accounts only (teacher awaiting review /
--    private student). Authenticated + own account pending; never anon.
CREATE OR REPLACE FUNCTION public.get_pending_review_contact()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me public.profiles%ROWTYPE;
  v_admin public.profiles%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR v_me.account_status <> 'pending' THEN
    RETURN 'null'::jsonb;
  END IF;
  SELECT * INTO v_admin FROM public.profiles
  WHERE role = 'admin' AND account_status = 'approved'
  ORDER BY (whatsapp_phone IS NULL), created_at
  LIMIT 1;
  RETURN jsonb_build_object(
    'admin_name', v_admin.full_name,
    'admin_whatsapp', v_admin.whatsapp_phone,
    'pending_review_kind', v_me.pending_review_kind,
    'role', v_me.role,
    'account_status', v_me.account_status
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_pending_review_contact() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_pending_review_contact() TO authenticated;

-- 4) ALL of my pending join requests with teacher WhatsApp (Settings /
--    student dashboard), without exposing other profiles.
CREATE OR REPLACE FUNCTION public.get_my_pending_join_requests()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'request_id', r.id,
      'status', r.status,
      'created_at', r.created_at,
      'teacher_id', t.id,
      'teacher_name', t.full_name,
      'teacher_whatsapp', t.whatsapp_phone,
      'group_id', g.id,
      'group_name', g.name,
      'subject', g.subject
    ) AS x, r.created_at
    FROM public.student_join_requests r
    JOIN public.profiles t ON t.id = r.teacher_id
    JOIN public.groups g ON g.id = r.group_id
    WHERE r.student_id = auth.uid() AND r.status = 'pending'
  ) s;
$$;
REVOKE ALL ON FUNCTION public.get_my_pending_join_requests() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_my_pending_join_requests() TO authenticated;

-- Verify
SELECT proname FROM pg_proc
WHERE proname IN ('get_pending_review_contact', 'get_my_pending_join_requests', 'complete_oauth_by_group_code');
