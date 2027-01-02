-- Nagy-Space 2027-01-02: group pricing + join policy.
-- max_students (existing), bundle price + duration months and/or sessions,
-- per-session price, both options allowed in same group, no prices = free.
-- Join: open to any student (auto) vs teacher approval required; in the
-- approval case join-by-code creates a pending request (client then shows
-- ready WhatsApp message with copy + send). Idempotent.
BEGIN;
ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS bundle_duration_months integer
    CHECK (bundle_duration_months IS NULL OR bundle_duration_months BETWEEN 1 AND 36);
COMMIT;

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
    'session_duration_minutes', g.session_duration_minutes,
    'max_students', g.max_students,
    'price', COALESCE(g.price, 0),
    'per_session_price', COALESCE(g.per_session_price, 0),
    'bundle_sessions_count', COALESCE(g.bundle_sessions_count, 4),
    'bundle_duration_months', g.bundle_duration_months,
    'allow_bundle_payment', COALESCE(g.allow_bundle_payment, true),
    'allow_per_session_payment', COALESCE(g.allow_per_session_payment, true),
    'requires_coupon', COALESCE(g.requires_coupon, false),
    'is_free', (COALESCE(g.price,0) = 0 AND COALESCE(g.per_session_price,0) = 0 AND NOT COALESCE(g.requires_coupon,false))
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


CREATE OR REPLACE FUNCTION public.join_group_by_invite_code(
  p_invite_code text,
  p_payment_plan text DEFAULT NULL
)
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
  v_plan text := lower(btrim(COALESCE(p_payment_plan, '')));
  v_auto boolean := false;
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

  IF v_plan = '' THEN
    IF COALESCE(v_group.requires_coupon, false) AND NOT public.has_student_access_grant(v_user_id, 'group', v_group.id) THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:group:%:%', v_group.id, v_group.name;
    END IF;
    v_plan := CASE WHEN public.has_student_access_grant(v_user_id, 'group', v_group.id) THEN 'bundle' ELSE 'per_session' END;
  ELSIF v_plan = 'bundle' THEN
    IF NOT COALESCE(v_group.allow_bundle_payment, true) THEN
      RAISE EXCEPTION 'Bundle payment is not enabled for this group';
    END IF;
    IF COALESCE(v_group.requires_coupon, false) AND NOT public.has_student_access_grant(v_user_id, 'group', v_group.id) THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:group:%:%', v_group.id, v_group.name;
    END IF;
  ELSIF v_plan = 'per_session' THEN
    IF NOT COALESCE(v_group.allow_per_session_payment, true) THEN
      IF COALESCE(v_group.requires_coupon, false) AND NOT public.has_student_access_grant(v_user_id, 'group', v_group.id) THEN
        RAISE EXCEPTION 'COUPON_REQUIRED:group:%:%', v_group.id, v_group.name;
      END IF;
      v_plan := 'bundle';
    END IF;
  ELSE
    v_plan := 'per_session';
  END IF;

  -- Join policy: open (auto) vs teacher approval required.
  SELECT COALESCE(v_group.auto_approve_override, t.auto_approve_students, false)
  INTO v_auto FROM public.profiles t WHERE t.id = v_group.teacher_id;

  IF v_auto THEN
    INSERT INTO public.group_members (group_id, student_id, payment_plan)
    VALUES (v_group.id, v_user_id, v_plan)
    ON CONFLICT (group_id, student_id) DO UPDATE SET
      payment_plan = EXCLUDED.payment_plan;
    UPDATE public.student_join_requests
    SET status = 'approved', reviewed_at = now()
    WHERE student_id = v_user_id AND group_id = v_group.id AND status = 'pending';
  ELSE
    INSERT INTO public.student_join_requests (student_id, teacher_id, group_id, status, payment_plan)
    VALUES (v_user_id, v_group.teacher_id, v_group.id, 'pending', v_plan)
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'pending', payment_plan = EXCLUDED.payment_plan,
      teacher_id = EXCLUDED.teacher_id, reviewed_at = NULL;
  END IF;

  RETURN v_group.id;
END;
$$;

REVOKE ALL ON FUNCTION public.join_group_by_invite_code(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_group_by_invite_code(text, text) TO authenticated;

SELECT column_name FROM information_schema.columns
WHERE table_schema='public' AND table_name='groups' AND column_name='bundle_duration_months';
