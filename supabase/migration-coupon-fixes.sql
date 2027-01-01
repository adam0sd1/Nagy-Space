-- =============================================================================
-- Nagy-Space 2027-01-01: coupon gap fixes.
-- Run in Supabase SQL editor (project nagy-space) AFTER
-- migration_admin_schedule_coupons.sql, migration_assessments_banks_homework.sql
-- and migration-conflicts-attendance.sql. Idempotent.
--
-- 1) Partial-discount coupon = pending partial payment, NO access granted.
--    Access opens only when a complementary coupon covers the remainder OR
--    the teacher/admin confirms the remainder was received
--    (confirm_coupon_remainder). Full coupons behave exactly as before.
-- 2) Bundle credit is deducted at ADMISSION (status -> admitted), not at the
--    waiting-room request. Refunded if the admitted student is sent back to
--    waiting / rejected, or the (not-yet-ended) session is deleted.
-- 3) Revoke access: revoke_coupon_access (whole coupon) and
--    revoke_coupon_redemption (one student) subtract the sessions that
--    redemption granted. Deleting a coupon still does NOT revoke access.
-- 5) A general ('all') coupon must be bound to a teacher unless it is
--    explicitly platform-wide (is_platform_wide = true, admin only in UI).
-- (4 is client-side: low-balance notifications + revenue report.)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 0. Schema additions
-- -----------------------------------------------------------------------------
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS is_platform_wide boolean NOT NULL DEFAULT false;

-- Existing teacher-less general coupons were platform-wide by construction.
UPDATE public.coupons
SET is_platform_wide = true
WHERE scope_type = 'all' AND teacher_id IS NULL AND is_platform_wide = false;

ALTER TABLE public.coupon_redemptions
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS amount_covered numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS amount_remaining numeric(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS granted_sessions_count integer,
  ADD COLUMN IF NOT EXISTS confirmed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_coupon_redemption_status'
  ) THEN
    ALTER TABLE public.coupon_redemptions
      ADD CONSTRAINT chk_coupon_redemption_status
      CHECK (status IN ('completed', 'pending_partial', 'partial_applied', 'revoked'));
  END IF;
END $$;

-- Legacy redemptions already granted access: recorded revenue = full price,
-- granted sessions = coupon bundle size (or group bundle / 1 for a session).
UPDATE public.coupon_redemptions cr
SET amount_covered = cr.original_price,
    amount_remaining = 0,
    granted_sessions_count = COALESCE(
      cr.granted_sessions_count,
      (SELECT c.granted_sessions_count FROM public.coupons c WHERE c.id = cr.coupon_id),
      CASE WHEN cr.target_type = 'session' THEN 1
           ELSE (SELECT g.bundle_sessions_count FROM public.groups g WHERE g.id = cr.target_id)
      END,
      4
    )
WHERE cr.status = 'completed' AND cr.amount_covered = 0;

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_pending
  ON public.coupon_redemptions (student_id, target_type, target_id)
  WHERE status = 'pending_partial';

-- -----------------------------------------------------------------------------
-- 1. General coupons must be teacher-bound unless explicitly platform-wide
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prepare_coupon_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group_teacher uuid;
  v_session_teacher uuid;
BEGIN
  NEW.code := upper(btrim(COALESCE(NEW.code, '')));
  IF char_length(NEW.code) < 3 THEN
    RAISE EXCEPTION 'Coupon code must be at least 3 characters';
  END IF;

  IF NEW.scope_type = 'all' THEN
    NEW.group_id := NULL;
    NEW.session_id := NULL;
    IF NEW.is_platform_wide THEN
      NEW.teacher_id := NULL;
    ELSIF NEW.teacher_id IS NULL THEN
      RAISE EXCEPTION 'General coupon must be bound to a teacher (or explicitly platform-wide)';
    END IF;
  ELSIF NEW.scope_type = 'group' THEN
    IF NEW.group_id IS NULL THEN
      RAISE EXCEPTION 'Group is required when coupon scope is group';
    END IF;
    NEW.session_id := NULL;
    NEW.is_platform_wide := false;
    SELECT g.teacher_id INTO v_group_teacher FROM public.groups g WHERE g.id = NEW.group_id;
    IF v_group_teacher IS NULL THEN
      RAISE EXCEPTION 'Target group not found';
    END IF;
    IF NEW.teacher_id IS NULL THEN
      NEW.teacher_id := v_group_teacher;
    ELSIF NEW.teacher_id IS DISTINCT FROM v_group_teacher THEN
      RAISE EXCEPTION 'Coupon group does not belong to selected teacher';
    END IF;
  ELSIF NEW.scope_type = 'session' THEN
    IF NEW.session_id IS NULL THEN
      RAISE EXCEPTION 'Session is required when coupon scope is session';
    END IF;
    NEW.group_id := NULL;
    NEW.is_platform_wide := false;
    SELECT s.teacher_id INTO v_session_teacher FROM public.sessions s WHERE s.id = NEW.session_id;
    IF v_session_teacher IS NULL THEN
      RAISE EXCEPTION 'Target session not found';
    END IF;
    IF NEW.teacher_id IS NULL THEN
      NEW.teacher_id := v_session_teacher;
    ELSIF NEW.teacher_id IS DISTINCT FROM v_session_teacher THEN
      RAISE EXCEPTION 'Coupon session does not belong to selected teacher';
    END IF;
  END IF;

  IF NEW.discount_type = 'full' THEN
    NEW.discount_value := 100;
  ELSIF NEW.discount_type = 'percent' AND NEW.discount_value > 100 THEN
    NEW.discount_value := 100;
  END IF;

  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 2. Helpers: grant access / manage permission
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.grant_coupon_access(
  p_student_id uuid,
  p_target_type text,
  p_target_id uuid,
  p_plan_type text,
  p_granted_sessions integer,
  p_coupon_id uuid,
  p_granted_by uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_group public.groups%ROWTYPE;
  v_status text;
BEGIN
  INSERT INTO public.student_access_grants (
    student_id, target_type, target_id, plan_type,
    total_sessions, remaining_sessions, coupon_id, granted_by
  )
  VALUES (
    p_student_id, p_target_type, p_target_id, p_plan_type,
    p_granted_sessions, p_granted_sessions, p_coupon_id, p_granted_by
  )
  ON CONFLICT (student_id, target_type, target_id) DO UPDATE SET
    plan_type = EXCLUDED.plan_type,
    total_sessions = CASE
      WHEN EXCLUDED.total_sessions IS NULL THEN NULL
      ELSE GREATEST(0, COALESCE(public.student_access_grants.remaining_sessions, 0)) + EXCLUDED.total_sessions
    END,
    remaining_sessions = CASE
      WHEN EXCLUDED.remaining_sessions IS NULL THEN NULL
      ELSE GREATEST(0, COALESCE(public.student_access_grants.remaining_sessions, 0)) + EXCLUDED.remaining_sessions
    END,
    coupon_id = COALESCE(EXCLUDED.coupon_id, public.student_access_grants.coupon_id),
    granted_at = now();

  IF p_target_type = 'group' THEN
    SELECT * INTO v_group FROM public.groups g WHERE g.id = p_target_id;
    INSERT INTO public.group_members (group_id, student_id, payment_plan)
    VALUES (p_target_id, p_student_id, 'bundle')
    ON CONFLICT (group_id, student_id) DO UPDATE SET payment_plan = 'bundle';

    UPDATE public.student_join_requests
    SET status = 'approved', payment_plan = 'bundle', reviewed_at = now()
    WHERE group_id = p_target_id AND student_id = p_student_id AND status = 'pending';

    SELECT account_status INTO v_status FROM public.profiles WHERE id = p_student_id;
    IF v_status IN ('pending', 'rejected') THEN
      PERFORM set_config('nb.bypass_profile_guard', '1', true);
      UPDATE public.profiles
      SET account_status = 'approved',
          rejection_reason = NULL,
          approved_by = COALESCE(approved_by, v_group.teacher_id),
          approved_at = COALESCE(approved_at, now())
      WHERE id = p_student_id;
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_coupon_access(uuid, text, uuid, text, integer, uuid, uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.can_manage_coupon(p_coupon_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.is_admin(auth.uid())
      OR public.is_coupon_teacher(p_coupon_id, auth.uid());
$$;
REVOKE ALL ON FUNCTION public.can_manage_coupon(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_manage_coupon(uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. Redeem: partial discount -> pending partial payment (no access);
--    complementary coupon covering the remainder completes it.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_payment_coupon(
  p_code text,
  p_target_type text DEFAULT NULL,
  p_target_id uuid DEFAULT NULL,
  p_plan_type text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_me public.profiles%ROWTYPE;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_coupon public.coupons%ROWTYPE;
  v_target_type text := lower(btrim(COALESCE(p_target_type, '')));
  v_target_id uuid := p_target_id;
  v_plan_type text := lower(btrim(COALESCE(p_plan_type, '')));
  v_group public.groups%ROWTYPE;
  v_session public.sessions%ROWTYPE;
  v_target_title text := '';
  v_original_price numeric(10,2) := 0;
  v_discount_applied numeric(10,2) := 0;
  v_final_price numeric(10,2) := 0;
  v_granted_sessions integer := NULL;
  v_already_member boolean := false;
  v_current_count integer := 0;
  v_existing public.coupon_redemptions%ROWTYPE;
  v_pending public.coupon_redemptions%ROWTYPE;
  v_covered numeric(10,2) := 0;
  v_remaining numeric(10,2) := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT * INTO v_me FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Profile not found'; END IF;
  IF v_me.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only student accounts can redeem payment coupons';
  END IF;
  IF v_me.account_status = 'suspended' THEN
    RAISE EXCEPTION 'Your account is suspended';
  END IF;
  IF char_length(v_code) < 3 THEN
    RAISE EXCEPTION 'Please enter a valid coupon code';
  END IF;

  SELECT * INTO v_coupon FROM public.coupons c
  WHERE upper(btrim(c.code)) = v_code FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Coupon code not found'; END IF;
  IF NOT v_coupon.is_active THEN RAISE EXCEPTION 'This coupon is currently disabled'; END IF;
  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at <= now() THEN
    RAISE EXCEPTION 'This coupon has expired';
  END IF;
  IF v_coupon.used_count >= v_coupon.max_uses THEN
    RAISE EXCEPTION 'This coupon has reached its maximum usage limit';
  END IF;
  IF v_coupon.target_student_id IS NOT NULL AND v_coupon.target_student_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'This coupon is assigned to a specific student account';
  END IF;

  IF v_coupon.scope_type = 'group' THEN
    IF v_target_type <> '' AND (v_target_type <> 'group' OR v_target_id IS DISTINCT FROM v_coupon.group_id) THEN
      RAISE EXCEPTION 'This coupon is only valid for its assigned group';
    END IF;
    v_target_type := 'group'; v_target_id := v_coupon.group_id;
  ELSIF v_coupon.scope_type = 'session' THEN
    IF v_target_type <> '' AND (v_target_type <> 'session' OR v_target_id IS DISTINCT FROM v_coupon.session_id) THEN
      RAISE EXCEPTION 'This coupon is only valid for its assigned session';
    END IF;
    v_target_type := 'session'; v_target_id := v_coupon.session_id;
  ELSE
    IF v_target_type NOT IN ('group', 'session') OR v_target_id IS NULL THEN
      RAISE EXCEPTION 'Please specify the group or session you want to unlock with this coupon';
    END IF;
  END IF;

  IF v_target_type = 'group' THEN
    SELECT * INTO v_group FROM public.groups g WHERE g.id = v_target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Target group not found'; END IF;
    IF v_coupon.teacher_id IS NOT NULL AND v_group.teacher_id IS DISTINCT FROM v_coupon.teacher_id THEN
      RAISE EXCEPTION 'This coupon is only valid for the issuing teacher groups';
    END IF;
    SELECT EXISTS (SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = v_group.id AND gm.student_id = v_uid) INTO v_already_member;
    IF NOT v_already_member AND v_group.max_students IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.group_members gm WHERE gm.group_id = v_group.id;
      IF v_current_count >= v_group.max_students THEN
        RAISE EXCEPTION 'This group has reached its maximum student capacity';
      END IF;
    END IF;
    IF v_plan_type NOT IN ('bundle', 'per_session') THEN v_plan_type := 'bundle'; END IF;
    v_target_title := v_group.name;
    v_original_price := COALESCE(v_group.price, 0);
    v_granted_sessions := COALESCE(v_coupon.granted_sessions_count, v_group.bundle_sessions_count, 4);
  ELSE
    SELECT * INTO v_session FROM public.sessions s WHERE s.id = v_target_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Target session not found'; END IF;
    IF v_coupon.teacher_id IS NOT NULL AND v_session.teacher_id IS DISTINCT FROM v_coupon.teacher_id THEN
      RAISE EXCEPTION 'This coupon is only valid for the issuing teacher sessions';
    END IF;
    v_plan_type := 'session';
    v_target_title := v_session.title;
    v_original_price := COALESCE(v_session.price, 0);
    IF v_original_price <= 0 AND v_session.group_id IS NOT NULL THEN
      SELECT COALESCE(g.per_session_price, 0) INTO v_original_price
      FROM public.groups g WHERE g.id = v_session.group_id;
    END IF;
    v_granted_sessions := 1;
  END IF;

  -- Same coupon + target already redeemed by this student?
  SELECT * INTO v_existing FROM public.coupon_redemptions cr
  WHERE cr.coupon_id = v_coupon.id AND cr.student_id = v_uid
    AND cr.target_type = v_target_type AND cr.target_id = v_target_id;
  IF FOUND THEN
    IF v_existing.status = 'revoked' THEN
      RAISE EXCEPTION 'This coupon access was revoked by the teacher';
    END IF;
    RETURN jsonb_build_object(
      'ok', true, 'already_redeemed', true,
      'status', v_existing.status,
      'partial_pending', v_existing.status IN ('pending_partial', 'partial_applied'),
      'access_granted', v_existing.status = 'completed',
      'amount_remaining', v_existing.amount_remaining,
      'coupon_code', v_coupon.code,
      'target_type', v_target_type, 'target_id', v_target_id,
      'target_title', v_target_title, 'plan_type', v_plan_type,
      'granted_sessions', v_existing.granted_sessions_count
    );
  END IF;

  IF v_coupon.discount_type = 'full' THEN
    v_discount_applied := v_original_price; v_final_price := 0;
  ELSIF v_coupon.discount_type = 'percent' THEN
    v_discount_applied := round((v_original_price * LEAST(v_coupon.discount_value, 100) / 100.0)::numeric, 2);
    v_final_price := GREATEST(0, v_original_price - v_discount_applied);
  ELSE
    v_discount_applied := LEAST(v_original_price, v_coupon.discount_value);
    v_final_price := GREATEST(0, v_original_price - v_discount_applied);
  END IF;

  -- An earlier partial payment still waiting on this target?
  SELECT * INTO v_pending FROM public.coupon_redemptions cr
  WHERE cr.student_id = v_uid AND cr.target_type = v_target_type
    AND cr.target_id = v_target_id AND cr.status = 'pending_partial'
  ORDER BY cr.redeemed_at ASC LIMIT 1 FOR UPDATE;

  UPDATE public.coupons SET used_count = used_count + 1 WHERE id = v_coupon.id;

  IF v_pending.id IS NOT NULL THEN
    -- Complementary coupon toward the remainder.
    v_covered := LEAST(v_discount_applied, v_pending.amount_remaining);
    v_remaining := GREATEST(0, v_pending.amount_remaining - v_discount_applied);
    IF v_remaining <= 0 THEN
      INSERT INTO public.coupon_redemptions (
        coupon_id, student_id, target_type, target_id, plan_type,
        original_price, discount_applied, final_price,
        status, amount_covered, amount_remaining, granted_sessions_count)
      VALUES (v_coupon.id, v_uid, v_target_type, v_target_id, v_plan_type,
        v_original_price, v_discount_applied, 0,
        'completed', v_covered, 0, v_pending.granted_sessions_count);
      UPDATE public.coupon_redemptions
      SET status = 'completed', amount_remaining = 0,
          confirmed_at = now()
      WHERE id = v_pending.id
         OR (student_id = v_uid AND target_type = v_target_type
             AND target_id = v_target_id AND status = 'partial_applied');
      PERFORM public.grant_coupon_access(
        v_uid, v_target_type, v_target_id, v_pending.plan_type,
        GREATEST(COALESCE(v_pending.granted_sessions_count, 0), COALESCE(v_granted_sessions, 0)),
        v_coupon.id, v_coupon.created_by);
      RETURN jsonb_build_object(
        'ok', true, 'already_redeemed', false, 'status', 'completed',
        'partial_pending', false, 'access_granted', true, 'amount_remaining', 0,
        'coupon_code', v_coupon.code, 'coupon_title', v_coupon.title,
        'discount_type', v_coupon.discount_type, 'discount_value', v_coupon.discount_value,
        'original_price', v_original_price, 'discount_applied', v_discount_applied,
        'final_price', 0, 'target_type', v_target_type, 'target_id', v_target_id,
        'target_title', v_target_title, 'plan_type', v_plan_type,
        'granted_sessions', GREATEST(COALESCE(v_pending.granted_sessions_count,0), COALESCE(v_granted_sessions,0)),
        'total_sessions', GREATEST(COALESCE(v_pending.granted_sessions_count,0), COALESCE(v_granted_sessions,0)));
    ELSE
      INSERT INTO public.coupon_redemptions (
        coupon_id, student_id, target_type, target_id, plan_type,
        original_price, discount_applied, final_price,
        status, amount_covered, amount_remaining, granted_sessions_count)
      VALUES (v_coupon.id, v_uid, v_target_type, v_target_id, v_plan_type,
        v_original_price, v_discount_applied, v_remaining,
        'partial_applied', v_covered, v_remaining, v_pending.granted_sessions_count);
      UPDATE public.coupon_redemptions
      SET amount_remaining = v_remaining WHERE id = v_pending.id;
      RETURN jsonb_build_object(
        'ok', true, 'already_redeemed', false, 'status', 'partial_applied',
        'partial_pending', true, 'access_granted', false,
        'amount_remaining', v_remaining,
        'coupon_code', v_coupon.code, 'coupon_title', v_coupon.title,
        'discount_type', v_coupon.discount_type, 'discount_value', v_coupon.discount_value,
        'original_price', v_original_price, 'discount_applied', v_discount_applied,
        'final_price', v_remaining, 'target_type', v_target_type,
        'target_id', v_target_id, 'target_title', v_target_title,
        'plan_type', v_plan_type, 'granted_sessions', v_pending.granted_sessions_count);
    END IF;
  END IF;

  IF v_final_price > 0 THEN
    -- Partial discount: record the partial payment, grant NOTHING yet.
    INSERT INTO public.coupon_redemptions (
      coupon_id, student_id, target_type, target_id, plan_type,
      original_price, discount_applied, final_price,
      status, amount_covered, amount_remaining, granted_sessions_count)
    VALUES (v_coupon.id, v_uid, v_target_type, v_target_id, v_plan_type,
      v_original_price, v_discount_applied, v_final_price,
      'pending_partial', v_discount_applied, v_final_price, v_granted_sessions);
    RETURN jsonb_build_object(
      'ok', true, 'already_redeemed', false, 'status', 'pending_partial',
      'partial_pending', true, 'access_granted', false,
      'amount_remaining', v_final_price,
      'coupon_code', v_coupon.code, 'coupon_title', v_coupon.title,
      'discount_type', v_coupon.discount_type, 'discount_value', v_coupon.discount_value,
      'original_price', v_original_price, 'discount_applied', v_discount_applied,
      'final_price', v_final_price, 'target_type', v_target_type,
      'target_id', v_target_id, 'target_title', v_target_title,
      'plan_type', v_plan_type, 'granted_sessions', v_granted_sessions);
  END IF;

  -- Full coverage: exactly the previous behaviour.
  INSERT INTO public.coupon_redemptions (
    coupon_id, student_id, target_type, target_id, plan_type,
    original_price, discount_applied, final_price,
    status, amount_covered, amount_remaining, granted_sessions_count)
  VALUES (v_coupon.id, v_uid, v_target_type, v_target_id, v_plan_type,
    v_original_price, v_discount_applied, 0,
    'completed', v_original_price, 0, v_granted_sessions);
  PERFORM public.grant_coupon_access(
    v_uid, v_target_type, v_target_id, v_plan_type,
    v_granted_sessions, v_coupon.id, v_coupon.created_by);
  RETURN jsonb_build_object(
    'ok', true, 'already_redeemed', false, 'status', 'completed',
    'partial_pending', false, 'access_granted', true, 'amount_remaining', 0,
    'coupon_code', v_coupon.code, 'coupon_title', v_coupon.title,
    'discount_type', v_coupon.discount_type, 'discount_value', v_coupon.discount_value,
    'original_price', v_original_price, 'discount_applied', v_discount_applied,
    'final_price', 0, 'target_type', v_target_type, 'target_id', v_target_id,
    'target_title', v_target_title, 'plan_type', v_plan_type,
    'granted_sessions', v_granted_sessions, 'total_sessions', v_granted_sessions);
END;
$$;
REVOKE ALL ON FUNCTION public.redeem_payment_coupon(text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_payment_coupon(text, text, uuid, text) TO authenticated;

-- Teacher/admin confirms the remainder was received outside the platform.
CREATE OR REPLACE FUNCTION public.confirm_coupon_remainder(p_redemption_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r public.coupon_redemptions%ROWTYPE;
  v_coupon public.coupons%ROWTYPE;
BEGIN
  SELECT * INTO v_r FROM public.coupon_redemptions WHERE id = p_redemption_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Redemption not found'; END IF;
  IF NOT public.can_manage_coupon(v_r.coupon_id) THEN
    RAISE EXCEPTION 'Not allowed to confirm this payment';
  END IF;
  IF v_r.status <> 'pending_partial' THEN
    RAISE EXCEPTION 'This redemption is not waiting for a remainder payment';
  END IF;
  SELECT * INTO v_coupon FROM public.coupons WHERE id = v_r.coupon_id;

  UPDATE public.coupon_redemptions
  SET status = 'completed',
      amount_covered = amount_covered + amount_remaining,
      amount_remaining = 0, final_price = 0,
      confirmed_by = auth.uid(), confirmed_at = now()
  WHERE id = v_r.id;
  UPDATE public.coupon_redemptions
  SET status = 'completed', amount_remaining = 0, final_price = 0,
      confirmed_by = auth.uid(), confirmed_at = now()
  WHERE student_id = v_r.student_id AND target_type = v_r.target_type
    AND target_id = v_r.target_id AND status = 'partial_applied';

  PERFORM public.grant_coupon_access(
    v_r.student_id, v_r.target_type, v_r.target_id, v_r.plan_type,
    v_r.granted_sessions_count, v_r.coupon_id, COALESCE(v_coupon.created_by, auth.uid()));

  RETURN jsonb_build_object('ok', true, 'redemption_id', v_r.id,
    'student_id', v_r.student_id, 'granted_sessions', v_r.granted_sessions_count);
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_coupon_remainder(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_coupon_remainder(uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Revoke access (whole coupon / one redemption)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_one_redemption(p_redemption_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_r public.coupon_redemptions%ROWTYPE;
BEGIN
  SELECT * INTO v_r FROM public.coupon_redemptions WHERE id = p_redemption_id FOR UPDATE;
  IF NOT FOUND OR v_r.status = 'revoked' THEN RETURN false; END IF;

  IF v_r.status = 'completed' AND COALESCE(v_r.granted_sessions_count, 0) > 0 THEN
    -- Subtract exactly the sessions this redemption granted (top-ups from
    -- other coupons stay). Unlimited (NULL) grants become locked at 0.
    UPDATE public.student_access_grants
    SET remaining_sessions = CASE
          WHEN remaining_sessions IS NULL THEN 0
          ELSE GREATEST(0, remaining_sessions - v_r.granted_sessions_count) END,
        total_sessions = CASE
          WHEN total_sessions IS NULL THEN 0
          ELSE GREATEST(0, total_sessions - v_r.granted_sessions_count) END
    WHERE student_id = v_r.student_id
      AND target_type = v_r.target_type AND target_id = v_r.target_id;
  ELSIF v_r.status = 'partial_applied' THEN
    -- Give its contribution back to the still-pending remainder.
    UPDATE public.coupon_redemptions
    SET amount_remaining = amount_remaining + v_r.amount_covered
    WHERE student_id = v_r.student_id AND target_type = v_r.target_type
      AND target_id = v_r.target_id AND status = 'pending_partial';
  ELSIF v_r.status = 'pending_partial' THEN
    -- Cancelling the pending payment also cancels partial contributions.
    UPDATE public.coupon_redemptions
    SET status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
    WHERE student_id = v_r.student_id AND target_type = v_r.target_type
      AND target_id = v_r.target_id AND status = 'partial_applied';
  END IF;

  UPDATE public.coupon_redemptions
  SET status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
  WHERE id = v_r.id;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_one_redemption(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.revoke_coupon_redemption(p_redemption_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE v_coupon_id uuid;
BEGIN
  SELECT coupon_id INTO v_coupon_id FROM public.coupon_redemptions WHERE id = p_redemption_id;
  IF v_coupon_id IS NULL THEN RAISE EXCEPTION 'Redemption not found'; END IF;
  IF NOT public.can_manage_coupon(v_coupon_id) THEN
    RAISE EXCEPTION 'Not allowed to revoke this access';
  END IF;
  RETURN jsonb_build_object('ok', public.revoke_one_redemption(p_redemption_id),
    'redemption_id', p_redemption_id);
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_coupon_redemption(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_coupon_redemption(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_coupon_access(p_coupon_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_count integer := 0;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.coupons WHERE id = p_coupon_id) THEN
    RAISE EXCEPTION 'Coupon not found';
  END IF;
  IF NOT public.can_manage_coupon(p_coupon_id) THEN
    RAISE EXCEPTION 'Not allowed to revoke this coupon access';
  END IF;
  FOR v_id IN
    SELECT id FROM public.coupon_redemptions
    WHERE coupon_id = p_coupon_id AND status <> 'revoked'
    ORDER BY redeemed_at ASC
  LOOP
    IF public.revoke_one_redemption(v_id) THEN v_count := v_count + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'coupon_id', p_coupon_id, 'revoked_count', v_count);
END;
$$;
REVOKE ALL ON FUNCTION public.revoke_coupon_access(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_coupon_access(uuid) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Credit deducted at admission, refunded on reject / send-back / cancel.
--    join + guard no longer consume at the waiting-room request.
-- -----------------------------------------------------------------------------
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
  v_group public.groups%ROWTYPE;
  v_existing public.session_participants%ROWTYPE;
  v_initial_status text;
  v_result public.session_participants%ROWTYPE;
  v_has_session_grant boolean := false;
  v_has_group_grant boolean := false;
  v_needs_payment boolean := false;
  v_quiz public.session_quizzes%ROWTYPE;
  v_quiz_ok boolean := true;
BEGIN
  IF v_user_id IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
  SELECT p.role, p.account_status INTO v_role, v_status
  FROM public.profiles p WHERE p.id = v_user_id;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only students can join a classroom session via room code';
  END IF;
  IF v_status IS DISTINCT FROM 'approved' THEN
    RAISE EXCEPTION 'Your account is not approved yet';
  END IF;

  SELECT s.* INTO v_session FROM public.sessions s
  JOIN public.profiles t ON t.id = s.teacher_id
  WHERE s.room_code = upper(btrim(COALESCE(p_room_code, '')))
    AND t.account_status = 'approved';
  IF NOT FOUND THEN RAISE EXCEPTION 'Session room code not found'; END IF;
  IF v_session.status = 'ended' THEN
    RAISE EXCEPTION 'This session has already ended';
  END IF;
  IF v_session.group_id IS NOT NULL THEN
    SELECT * INTO v_group FROM public.groups g WHERE g.id = v_session.group_id;
  END IF;

  v_has_session_grant := public.has_student_access_grant(v_user_id, 'session', v_session.id);
  IF v_session.group_id IS NOT NULL THEN
    v_has_group_grant := public.has_student_access_grant(v_user_id, 'group', v_session.group_id);
  END IF;

  SELECT * INTO v_existing FROM public.session_participants sp
  WHERE sp.session_id = v_session.id AND sp.user_id = v_user_id;
  IF FOUND THEN
    IF v_existing.status IN ('rejected', 'kicked') THEN
      RAISE EXCEPTION 'You are not permitted to re-enter this session';
    END IF;
    RETURN v_existing;
  END IF;

  IF v_session.group_id IS NOT NULL
     AND NOT public.is_group_member(v_session.group_id, v_user_id)
     AND NOT v_has_session_grant THEN
    RAISE EXCEPTION 'Access denied: you are not enrolled in this session group';
  END IF;

  v_needs_payment := COALESCE(v_session.requires_coupon, false)
    OR (v_session.group_id IS NOT NULL AND COALESCE(v_group.requires_coupon, false));
  IF v_needs_payment AND NOT v_has_session_grant AND NOT v_has_group_grant THEN
    RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
  END IF;

  SELECT * INTO v_quiz FROM public.session_quizzes sq
  WHERE sq.session_id = v_session.id AND sq.is_enabled = true;
  IF FOUND AND jsonb_array_length(COALESCE(v_quiz.questions_json, '[]'::jsonb)) > 0 THEN
    IF v_quiz.require_pass THEN
      SELECT EXISTS (SELECT 1 FROM public.session_quiz_attempts a
        WHERE a.quiz_id = v_quiz.id AND a.student_id = v_user_id AND a.passed = true)
      INTO v_quiz_ok;
    ELSE
      SELECT EXISTS (SELECT 1 FROM public.session_quiz_attempts a
        WHERE a.quiz_id = v_quiz.id AND a.student_id = v_user_id)
      INTO v_quiz_ok;
    END IF;
    IF NOT v_quiz_ok THEN
      RAISE EXCEPTION 'PRE_QUIZ_REQUIRED:%:%', v_session.id, v_session.title;
    END IF;
  END IF;

  -- No credit consumed here: deduction happens on admission (trigger below).
  v_initial_status := CASE WHEN v_session.waiting_room_enabled THEN 'waiting' ELSE 'admitted' END;
  INSERT INTO public.session_participants (session_id, user_id, status, credit_consumed)
  VALUES (v_session.id, v_user_id, v_initial_status, false)
  RETURNING * INTO v_result;
  RETURN v_result;
END;
$$;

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
  -- Internal credit bookkeeping (admission trigger) bypasses the student guard.
  IF COALESCE(current_setting('nb.bypass_participant_guard', true), '') = '1' THEN
    RETURN NEW;
  END IF;

  v_is_privileged :=
    auth.role() = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin')
    OR public.is_admin(v_uid)
    OR public.is_session_teacher(NEW.session_id, v_uid);
  IF v_is_privileged THEN RETURN NEW; END IF;

  IF v_uid IS NULL OR NEW.user_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'Participants can only manage their own record';
  END IF;

  SELECT * INTO v_session FROM public.sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Session not found'; END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_session.status = 'ended' THEN
      RAISE EXCEPTION 'Cannot join an ended session';
    END IF;
    IF v_session.group_id IS NOT NULL THEN
      SELECT * INTO v_group FROM public.groups g WHERE g.id = v_session.group_id;
    END IF;
    v_has_session_grant := public.has_student_access_grant(v_uid, 'session', v_session.id);
    IF v_session.group_id IS NOT NULL THEN
      v_has_group_grant := public.has_student_access_grant(v_uid, 'group', v_session.group_id);
    END IF;
    IF v_session.group_id IS NOT NULL
       AND NOT public.is_group_member(v_session.group_id, v_uid)
       AND NOT v_has_session_grant THEN
      RAISE EXCEPTION 'You are not a member of this session group';
    END IF;
    v_needs_payment := COALESCE(v_session.requires_coupon, false)
      OR (v_session.group_id IS NOT NULL AND COALESCE(v_group.requires_coupon, false));
    IF v_needs_payment AND NOT v_has_session_grant AND NOT v_has_group_grant THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
    END IF;
    NEW.credit_consumed := false;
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
    IF NEW.session_id IS DISTINCT FROM OLD.session_id
       OR NEW.user_id IS DISTINCT FROM OLD.user_id
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.can_draw_override IS DISTINCT FROM OLD.can_draw_override
       OR NEW.allowed_tools_override IS DISTINCT FROM OLD.allowed_tools_override
       OR NEW.mic_allowed IS DISTINCT FROM OLD.mic_allowed
       OR NEW.cam_allowed IS DISTINCT FROM OLD.cam_allowed
       OR NEW.screen_allowed IS DISTINCT FROM OLD.screen_allowed
       OR NEW.credit_consumed IS DISTINCT FROM OLD.credit_consumed THEN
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

CREATE OR REPLACE FUNCTION public.handle_participant_credit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_session public.sessions%ROWTYPE;
  v_group public.groups%ROWTYPE;
  v_grant public.student_access_grants%ROWTYPE;
  v_has_session_grant boolean := false;
  v_needs_payment boolean := false;
BEGIN
  SELECT * INTO v_session FROM public.sessions s WHERE s.id = NEW.session_id;
  IF NOT FOUND OR v_session.group_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO v_group FROM public.groups g WHERE g.id = v_session.group_id;
  v_needs_payment := COALESCE(v_session.requires_coupon, false)
    OR COALESCE(v_group.requires_coupon, false);
  v_has_session_grant := public.has_student_access_grant(NEW.user_id, 'session', NEW.session_id);

  IF NEW.status = 'admitted'
     AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'admitted')
     AND NOT NEW.credit_consumed
     AND NOT v_has_session_grant THEN
    SELECT * INTO v_grant FROM public.student_access_grants sag
    WHERE sag.student_id = NEW.user_id AND sag.target_type = 'group'
      AND sag.target_id = v_session.group_id
    FOR UPDATE;
    IF FOUND THEN
      IF v_grant.remaining_sessions IS NULL THEN
        PERFORM set_config('nb.bypass_participant_guard', '1', true);
        UPDATE public.session_participants SET credit_consumed = true WHERE id = NEW.id;
        PERFORM set_config('nb.bypass_participant_guard', '0', true);
      ELSIF v_grant.remaining_sessions > 0 THEN
        UPDATE public.student_access_grants
        SET remaining_sessions = remaining_sessions - 1 WHERE id = v_grant.id;
        PERFORM set_config('nb.bypass_participant_guard', '1', true);
        UPDATE public.session_participants SET credit_consumed = true WHERE id = NEW.id;
        PERFORM set_config('nb.bypass_participant_guard', '0', true);
      ELSIF v_needs_payment THEN
        RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
      END IF;
    ELSIF v_needs_payment THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'admitted'
        AND NEW.status IN ('waiting', 'rejected') AND OLD.credit_consumed THEN
    -- Sent back / rejected after admission: refund the deducted session.
    -- (Kicked students attended, so no refund there.)
    UPDATE public.student_access_grants
    SET remaining_sessions = CASE
          WHEN remaining_sessions IS NULL THEN NULL
          WHEN total_sessions IS NULL THEN remaining_sessions + 1
          ELSE LEAST(total_sessions, remaining_sessions + 1) END
    WHERE student_id = NEW.user_id AND target_type = 'group'
      AND target_id = v_session.group_id;
    PERFORM set_config('nb.bypass_participant_guard', '1', true);
    UPDATE public.session_participants SET credit_consumed = false WHERE id = NEW.id;
    PERFORM set_config('nb.bypass_participant_guard', '0', true);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_session_participants_credit ON public.session_participants;
CREATE TRIGGER trg_session_participants_credit
  AFTER INSERT OR UPDATE OF status ON public.session_participants
  FOR EACH ROW EXECUTE FUNCTION public.handle_participant_credit();

-- Deleting a not-yet-ended session = cancellation: refund admitted students.
CREATE OR REPLACE FUNCTION public.refund_credits_on_session_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status <> 'ended' AND OLD.group_id IS NOT NULL THEN
    UPDATE public.student_access_grants sag
    SET remaining_sessions = CASE
          WHEN sag.remaining_sessions IS NULL THEN NULL
          WHEN sag.total_sessions IS NULL THEN sag.remaining_sessions + 1
          ELSE LEAST(sag.total_sessions, sag.remaining_sessions + 1) END
    FROM public.session_participants sp
    WHERE sp.session_id = OLD.id AND sp.status = 'admitted' AND sp.credit_consumed
      AND sag.student_id = sp.user_id AND sag.target_type = 'group'
      AND sag.target_id = OLD.group_id;
  END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_sessions_refund_on_delete ON public.sessions;
CREATE TRIGGER trg_sessions_refund_on_delete
  BEFORE DELETE ON public.sessions
  FOR EACH ROW EXECUTE FUNCTION public.refund_credits_on_session_delete();

-- One-time repair: credits deducted at the old waiting-room request for
-- students who never got admitted are refunded.
DO $$
DECLARE v_row record;
BEGIN
  FOR v_row IN
    SELECT sp.id AS participant_id, sp.user_id, s.group_id
    FROM public.session_participants sp
    JOIN public.sessions s ON s.id = sp.session_id
    WHERE sp.credit_consumed AND sp.status IN ('waiting', 'rejected')
      AND s.group_id IS NOT NULL
  LOOP
    UPDATE public.student_access_grants
    SET remaining_sessions = CASE
          WHEN remaining_sessions IS NULL THEN NULL
          WHEN total_sessions IS NULL THEN remaining_sessions + 1
          ELSE LEAST(total_sessions, remaining_sessions + 1) END
    WHERE student_id = v_row.user_id AND target_type = 'group'
      AND target_id = v_row.group_id;
    UPDATE public.session_participants
    SET credit_consumed = false WHERE id = v_row.participant_id;
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';

-- Verify
SELECT status, count(*) AS redemptions,
       COALESCE(sum(amount_covered), 0) AS recorded_revenue,
       COALESCE(sum(amount_remaining), 0) AS pending_remainder
FROM public.coupon_redemptions GROUP BY status ORDER BY status;
SELECT count(*) AS platform_wide_coupons FROM public.coupons WHERE is_platform_wide;
SELECT status, count(*) AS participants, count(*) FILTER (WHERE credit_consumed) AS credit_deducted
FROM public.session_participants GROUP BY status ORDER BY status;
