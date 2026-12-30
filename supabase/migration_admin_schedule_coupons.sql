-- =============================================================================
-- Nagy-Board Classroom — Admin Full Management, Per-Session Group Schedules,
-- Session Reactivation & Coupon Payment System Migration
-- Run in Supabase SQL Editor AFTER migration_permissions_and_groups.sql
-- Safe & Idempotent
-- =============================================================================

-- =============================================================================
-- 1. Extend public.groups & public.sessions with Per-Session Schedules & Pricing
-- =============================================================================

ALTER TABLE public.groups
  ADD COLUMN IF NOT EXISTS schedule_slots jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS schedule_recurring_weekly boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS price numeric(10,2) NOT NULL DEFAULT 0
    CHECK (price >= 0),
  ADD COLUMN IF NOT EXISTS per_session_price numeric(10,2) NOT NULL DEFAULT 0
    CHECK (per_session_price >= 0),
  ADD COLUMN IF NOT EXISTS bundle_sessions_count integer NOT NULL DEFAULT 4
    CHECK (bundle_sessions_count >= 1),
  ADD COLUMN IF NOT EXISTS allow_bundle_payment boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS allow_per_session_payment boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS requires_coupon boolean NOT NULL DEFAULT false;

-- Backfill schedule_slots from legacy schedule_days / schedule_time / session_duration_minutes
UPDATE public.groups
SET schedule_slots = COALESCE(
  (
    SELECT jsonb_agg(
      jsonb_build_object(
        'id', md5(d || '-' || idx::text),
        'day', d,
        'time', COALESCE(NULLIF(btrim(schedule_time), ''), '18:00'),
        'duration_minutes', COALESCE(session_duration_minutes, 60)
      )
      ORDER BY idx
    )
    FROM unnest(schedule_days) WITH ORDINALITY AS t(d, idx)
  ),
  '[]'::jsonb
)
WHERE (schedule_slots IS NULL OR schedule_slots = '[]'::jsonb)
  AND array_length(schedule_days, 1) > 0;

ALTER TABLE public.sessions
  ADD COLUMN IF NOT EXISTS duration_minutes integer NOT NULL DEFAULT 60
    CHECK (duration_minutes BETWEEN 10 AND 480),
  ADD COLUMN IF NOT EXISTS is_recurring_weekly boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS price numeric(10,2) NOT NULL DEFAULT 0
    CHECK (price >= 0),
  ADD COLUMN IF NOT EXISTS requires_coupon boolean NOT NULL DEFAULT false;

ALTER TABLE public.group_members
  ADD COLUMN IF NOT EXISTS payment_plan text NOT NULL DEFAULT 'per_session'
    CHECK (payment_plan IN ('bundle', 'per_session'));

ALTER TABLE public.student_join_requests
  ADD COLUMN IF NOT EXISTS payment_plan text NOT NULL DEFAULT 'per_session'
    CHECK (payment_plan IN ('bundle', 'per_session'));

ALTER TABLE public.session_participants
  ADD COLUMN IF NOT EXISTS credit_consumed boolean NOT NULL DEFAULT false;

-- =============================================================================
-- 2. Coupons, Redemptions & Student Access Grants Tables
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  title text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  teacher_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  scope_type text NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all', 'group', 'session')),
  group_id uuid REFERENCES public.groups(id) ON DELETE CASCADE,
  session_id uuid REFERENCES public.sessions(id) ON DELETE CASCADE,
  target_student_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  discount_type text NOT NULL DEFAULT 'full' CHECK (discount_type IN ('full', 'percent', 'fixed')),
  discount_value numeric(10,2) NOT NULL DEFAULT 100 CHECK (discount_value >= 0),
  max_uses integer NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
  used_count integer NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  granted_sessions_count integer CHECK (granted_sessions_count IS NULL OR granted_sessions_count >= 1),
  is_active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS granted_sessions_count integer
    CHECK (granted_sessions_count IS NULL OR granted_sessions_count >= 1);

CREATE UNIQUE INDEX IF NOT EXISTS idx_coupons_code_upper
  ON public.coupons (upper(btrim(code)));

CREATE INDEX IF NOT EXISTS idx_coupons_teacher_id
  ON public.coupons (teacher_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_coupons_scope
  ON public.coupons (scope_type, group_id, session_id);

CREATE TABLE IF NOT EXISTS public.coupon_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id uuid NOT NULL REFERENCES public.coupons(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('group', 'session')),
  target_id uuid NOT NULL,
  plan_type text NOT NULL DEFAULT 'bundle' CHECK (plan_type IN ('bundle', 'per_session', 'session')),
  original_price numeric(10,2) NOT NULL DEFAULT 0,
  discount_applied numeric(10,2) NOT NULL DEFAULT 0,
  final_price numeric(10,2) NOT NULL DEFAULT 0,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_coupon_student_target UNIQUE (coupon_id, student_id, target_type, target_id)
);

ALTER TABLE public.coupon_redemptions
  ADD COLUMN IF NOT EXISTS plan_type text NOT NULL DEFAULT 'bundle'
    CHECK (plan_type IN ('bundle', 'per_session', 'session'));

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_student
  ON public.coupon_redemptions (student_id, redeemed_at DESC);

CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_coupon
  ON public.coupon_redemptions (coupon_id, redeemed_at DESC);

CREATE TABLE IF NOT EXISTS public.student_access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type text NOT NULL CHECK (target_type IN ('group', 'session')),
  target_id uuid NOT NULL,
  plan_type text NOT NULL DEFAULT 'bundle' CHECK (plan_type IN ('bundle', 'per_session', 'session')),
  total_sessions integer,
  remaining_sessions integer,
  coupon_id uuid REFERENCES public.coupons(id) ON DELETE SET NULL,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_student_access_grant UNIQUE (student_id, target_type, target_id)
);

ALTER TABLE public.student_access_grants
  ADD COLUMN IF NOT EXISTS plan_type text NOT NULL DEFAULT 'bundle'
    CHECK (plan_type IN ('bundle', 'per_session', 'session')),
  ADD COLUMN IF NOT EXISTS total_sessions integer,
  ADD COLUMN IF NOT EXISTS remaining_sessions integer;

CREATE INDEX IF NOT EXISTS idx_student_access_grants_student
  ON public.student_access_grants (student_id, target_type, target_id);

DROP TRIGGER IF EXISTS trg_coupons_updated_at ON public.coupons;
CREATE TRIGGER trg_coupons_updated_at
  BEFORE UPDATE ON public.coupons
  FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Validate coupon fields before write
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
  ELSIF NEW.scope_type = 'group' THEN
    IF NEW.group_id IS NULL THEN
      RAISE EXCEPTION 'Group is required when coupon scope is group';
    END IF;
    NEW.session_id := NULL;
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

DROP TRIGGER IF EXISTS trg_coupons_prepare_write ON public.coupons;
CREATE TRIGGER trg_coupons_prepare_write
  BEFORE INSERT OR UPDATE ON public.coupons
  FOR EACH ROW
  EXECUTE FUNCTION public.prepare_coupon_write();

-- =============================================================================
-- 3. Update Session Write Trigger (Support Reactivating Ended Sessions)
-- =============================================================================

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

  IF NEW.status = 'live' THEN
    NEW.ended_at := NULL;
    IF NEW.started_at IS NULL OR (TG_OP = 'UPDATE' AND OLD.status = 'ended') THEN
      NEW.started_at := now();
    END IF;
  ELSIF NEW.status = 'scheduled' THEN
    NEW.ended_at := NULL;
  ELSIF NEW.status = 'ended' AND NEW.ended_at IS NULL THEN
    NEW.ended_at := now();
  END IF;

  RETURN NEW;
END;
$$;

-- =============================================================================
-- 4. Admin Full Permissions on Groups, Group Members & Sessions
-- =============================================================================

-- 4.1 groups policies
DROP POLICY IF EXISTS groups_insert_teacher ON public.groups;
CREATE POLICY groups_insert_teacher
  ON public.groups FOR INSERT
  TO authenticated
  WITH CHECK (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR (public.is_admin(auth.uid()) AND public.is_teacher(teacher_id))
  );

DROP POLICY IF EXISTS groups_update_teacher ON public.groups;
CREATE POLICY groups_update_teacher
  ON public.groups FOR UPDATE
  TO authenticated
  USING (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  )
  WITH CHECK (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR (public.is_admin(auth.uid()) AND public.is_teacher(teacher_id))
  );

DROP POLICY IF EXISTS groups_delete_teacher ON public.groups;
CREATE POLICY groups_delete_teacher
  ON public.groups FOR DELETE
  TO authenticated
  USING (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  );

-- 4.2 group_members policies
DROP POLICY IF EXISTS group_members_insert_teacher ON public.group_members;
CREATE POLICY group_members_insert_teacher
  ON public.group_members FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_group_teacher(group_id, auth.uid())
    OR public.is_admin(auth.uid())
  );

DROP POLICY IF EXISTS group_members_delete_teacher_or_self ON public.group_members;
CREATE POLICY group_members_delete_teacher_or_self
  ON public.group_members FOR DELETE
  TO authenticated
  USING (
    student_id = auth.uid()
    OR public.is_group_teacher(group_id, auth.uid())
    OR public.is_admin(auth.uid())
  );

-- 4.3 sessions policies
DROP POLICY IF EXISTS sessions_insert_teacher ON public.sessions;
CREATE POLICY sessions_insert_teacher
  ON public.sessions FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      teacher_id = auth.uid()
      AND public.is_teacher(auth.uid())
      AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
    )
    OR (
      public.is_admin(auth.uid())
      AND public.is_teacher(teacher_id)
      AND (group_id IS NULL OR public.is_group_teacher(group_id, teacher_id))
    )
  );

DROP POLICY IF EXISTS sessions_update_teacher ON public.sessions;
CREATE POLICY sessions_update_teacher
  ON public.sessions FOR UPDATE
  TO authenticated
  USING (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  )
  WITH CHECK (
    (
      teacher_id = auth.uid()
      AND public.is_teacher(auth.uid())
      AND (group_id IS NULL OR public.is_group_teacher(group_id, auth.uid()))
    )
    OR (
      public.is_admin(auth.uid())
      AND public.is_teacher(teacher_id)
      AND (group_id IS NULL OR public.is_group_teacher(group_id, teacher_id))
    )
  );

DROP POLICY IF EXISTS sessions_delete_teacher ON public.sessions;
CREATE POLICY sessions_delete_teacher
  ON public.sessions FOR DELETE
  TO authenticated
  USING (
    (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.is_admin(auth.uid())
  );

-- 4.4 Allow Admin in add_student_to_group_by_email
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

  IF NOT (public.is_group_teacher(p_group_id, v_user_id) OR public.is_admin(v_user_id)) THEN
    RAISE EXCEPTION 'Only the owner teacher or administrator can add students to this group';
  END IF;

  SELECT * INTO v_group FROM public.groups g WHERE g.id = p_group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Group not found';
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

-- =============================================================================
-- 5. Reactivate Ended Session RPC
-- =============================================================================

CREATE OR REPLACE FUNCTION public.reactivate_session(
  p_session_id uuid,
  p_status text DEFAULT 'live'
)
RETURNS public.sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_status text := lower(btrim(COALESCE(p_status, 'live')));
  v_session public.sessions%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  IF v_status NOT IN ('live', 'scheduled') THEN
    v_status := 'live';
  END IF;

  IF NOT (public.is_admin(v_uid) OR public.is_session_teacher(p_session_id, v_uid)) THEN
    RAISE EXCEPTION 'Only the session teacher or administrator can reactivate this session';
  END IF;

  UPDATE public.sessions
  SET
    status = v_status,
    ended_at = NULL,
    started_at = CASE WHEN v_status = 'live' THEN now() ELSE started_at END
  WHERE id = p_session_id
  RETURNING * INTO v_session;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session not found';
  END IF;

  RETURN v_session;
END;
$$;

REVOKE ALL ON FUNCTION public.reactivate_session(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reactivate_session(uuid, text) TO authenticated;

-- =============================================================================
-- 6. Coupons Table Grants & RLS Policies
-- =============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON public.coupons TO authenticated;
GRANT SELECT ON public.coupon_redemptions TO authenticated;
GRANT SELECT ON public.student_access_grants TO authenticated;
GRANT ALL ON public.coupons, public.coupon_redemptions, public.student_access_grants TO service_role;

ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.coupon_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.student_access_grants ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.is_coupon_teacher(
  p_coupon_id uuid,
  p_user_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.coupons c
    WHERE c.id = p_coupon_id
      AND c.teacher_id = p_user_id
      AND public.is_teacher(p_user_id)
  );
$$;

CREATE OR REPLACE FUNCTION public.student_has_coupon_access(
  p_coupon_id uuid,
  p_student_id uuid DEFAULT auth.uid()
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.coupon_redemptions cr
    WHERE cr.coupon_id = p_coupon_id
      AND cr.student_id = p_student_id
  )
  OR EXISTS (
    SELECT 1
    FROM public.student_access_grants sag
    WHERE sag.coupon_id = p_coupon_id
      AND sag.student_id = p_student_id
  );
$$;

REVOKE ALL ON FUNCTION public.is_coupon_teacher(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_coupon_teacher(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.student_has_coupon_access(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.student_has_coupon_access(uuid, uuid) TO authenticated;

DROP POLICY IF EXISTS coupons_select_scoped ON public.coupons;
CREATE POLICY coupons_select_scoped
  ON public.coupons FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
    OR public.student_has_coupon_access(id, auth.uid())
  );

DROP POLICY IF EXISTS coupons_insert_scoped ON public.coupons;
CREATE POLICY coupons_insert_scoped
  ON public.coupons FOR INSERT
  TO authenticated
  WITH CHECK (
    (
      public.is_admin(auth.uid())
      AND created_by = auth.uid()
    )
    OR (
      public.is_teacher(auth.uid())
      AND created_by = auth.uid()
      AND teacher_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS coupons_update_scoped ON public.coupons;
CREATE POLICY coupons_update_scoped
  ON public.coupons FOR UPDATE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  )
  WITH CHECK (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  );

DROP POLICY IF EXISTS coupons_delete_scoped ON public.coupons;
CREATE POLICY coupons_delete_scoped
  ON public.coupons FOR DELETE
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR (teacher_id = auth.uid() AND public.is_teacher(auth.uid()))
  );

DROP POLICY IF EXISTS coupon_redemptions_select_scoped ON public.coupon_redemptions;
CREATE POLICY coupon_redemptions_select_scoped
  ON public.coupon_redemptions FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR student_id = auth.uid()
    OR public.is_coupon_teacher(coupon_id, auth.uid())
  );

DROP POLICY IF EXISTS student_access_grants_select_scoped ON public.student_access_grants;
CREATE POLICY student_access_grants_select_scoped
  ON public.student_access_grants FOR SELECT
  TO authenticated
  USING (
    public.is_admin(auth.uid())
    OR student_id = auth.uid()
    OR (
      target_type = 'group'
      AND public.is_group_teacher(target_id, auth.uid())
    )
    OR (
      target_type = 'session'
      AND public.is_session_teacher(target_id, auth.uid())
    )
  );

-- =============================================================================
-- 7. Update Registration Directory + Onboarding + Bundle/Per-Session Access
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
                'schedule_slots', COALESCE(g.schedule_slots, '[]'::jsonb),
                'schedule_recurring_weekly', COALESCE(g.schedule_recurring_weekly, true),
                'price', COALESCE(g.price, 0),
                'per_session_price', COALESCE(g.per_session_price, 0),
                'bundle_sessions_count', COALESCE(g.bundle_sessions_count, 4),
                'allow_bundle_payment', COALESCE(g.allow_bundle_payment, true),
                'allow_per_session_payment', COALESCE(g.allow_per_session_payment, true),
                'requires_coupon', COALESCE(g.requires_coupon, false),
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

-- Helper: check if student has active paid/unlocked access grant with remaining credits
CREATE OR REPLACE FUNCTION public.has_student_access_grant(
  p_student_id uuid,
  p_target_type text,
  p_target_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.student_access_grants sag
    WHERE sag.student_id = p_student_id
      AND sag.target_type = p_target_type
      AND sag.target_id = p_target_id
      AND (sag.remaining_sessions IS NULL OR sag.remaining_sessions > 0)
  );
$$;

REVOKE ALL ON FUNCTION public.has_student_access_grant(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_student_access_grant(uuid, text, uuid) TO authenticated;

-- Consume 1 session credit from a finite bundle group grant when student enters a session
CREATE OR REPLACE FUNCTION public.consume_group_bundle_credit(
  p_student_id uuid,
  p_group_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_grant public.student_access_grants%ROWTYPE;
BEGIN
  IF p_student_id IS NULL OR p_group_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT * INTO v_grant
  FROM public.student_access_grants sag
  WHERE sag.student_id = p_student_id
    AND sag.target_type = 'group'
    AND sag.target_id = p_group_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF v_grant.remaining_sessions IS NULL THEN
    RETURN true;
  END IF;

  IF v_grant.remaining_sessions <= 0 THEN
    RETURN false;
  END IF;

  UPDATE public.student_access_grants
  SET remaining_sessions = remaining_sessions - 1
  WHERE id = v_grant.id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_group_bundle_credit(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_group_bundle_credit(uuid, uuid) TO authenticated;

-- Redeem a payment/access coupon safely & atomically (supports Bundle of N Sessions or Single Session)
DROP FUNCTION IF EXISTS public.redeem_payment_coupon(text, text, uuid);
DROP FUNCTION IF EXISTS public.redeem_payment_coupon(text, text, uuid, text);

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
  v_already_redeemed boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT * INTO v_me FROM public.profiles p WHERE p.id = v_uid;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile not found';
  END IF;

  IF v_me.role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only student accounts can redeem payment coupons';
  END IF;

  IF v_me.account_status = 'suspended' THEN
    RAISE EXCEPTION 'Your account is suspended';
  END IF;

  IF char_length(v_code) < 3 THEN
    RAISE EXCEPTION 'Please enter a valid coupon code';
  END IF;

  SELECT * INTO v_coupon
  FROM public.coupons c
  WHERE upper(btrim(c.code)) = v_code
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Coupon code not found';
  END IF;

  IF NOT v_coupon.is_active THEN
    RAISE EXCEPTION 'This coupon is currently disabled';
  END IF;

  IF v_coupon.expires_at IS NOT NULL AND v_coupon.expires_at <= now() THEN
    RAISE EXCEPTION 'This coupon has expired';
  END IF;

  IF v_coupon.used_count >= v_coupon.max_uses THEN
    RAISE EXCEPTION 'This coupon has reached its maximum usage limit';
  END IF;

  IF v_coupon.target_student_id IS NOT NULL AND v_coupon.target_student_id IS DISTINCT FROM v_uid THEN
    RAISE EXCEPTION 'This coupon is assigned to a specific student account';
  END IF;

  -- Resolve & validate target
  IF v_coupon.scope_type = 'group' THEN
    IF v_target_type <> '' AND (v_target_type <> 'group' OR v_target_id IS DISTINCT FROM v_coupon.group_id) THEN
      RAISE EXCEPTION 'This coupon is only valid for its assigned group';
    END IF;
    v_target_type := 'group';
    v_target_id := v_coupon.group_id;
  ELSIF v_coupon.scope_type = 'session' THEN
    IF v_target_type <> '' AND (v_target_type <> 'session' OR v_target_id IS DISTINCT FROM v_coupon.session_id) THEN
      RAISE EXCEPTION 'This coupon is only valid for its assigned session';
    END IF;
    v_target_type := 'session';
    v_target_id := v_coupon.session_id;
  ELSE
    IF v_target_type NOT IN ('group', 'session') OR v_target_id IS NULL THEN
      RAISE EXCEPTION 'Please specify the group or session you want to unlock with this coupon';
    END IF;
  END IF;

  IF v_target_type = 'group' THEN
    SELECT * INTO v_group FROM public.groups g WHERE g.id = v_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target group not found';
    END IF;
    IF v_coupon.teacher_id IS NOT NULL AND v_group.teacher_id IS DISTINCT FROM v_coupon.teacher_id THEN
      RAISE EXCEPTION 'This coupon is only valid for the issuing teacher groups';
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.group_members gm
      WHERE gm.group_id = v_group.id AND gm.student_id = v_uid
    ) INTO v_already_member;

    IF NOT v_already_member AND v_group.max_students IS NOT NULL THEN
      SELECT count(*)::integer INTO v_current_count
      FROM public.group_members gm WHERE gm.group_id = v_group.id;
      IF v_current_count >= v_group.max_students THEN
        RAISE EXCEPTION 'This group has reached its maximum student capacity';
      END IF;
    END IF;

    IF v_plan_type NOT IN ('bundle', 'per_session') THEN
      v_plan_type := 'bundle';
    END IF;

    v_target_title := v_group.name;
    v_original_price := COALESCE(v_group.price, 0);
    v_granted_sessions := COALESCE(v_coupon.granted_sessions_count, v_group.bundle_sessions_count, 4);
  ELSE
    SELECT * INTO v_session FROM public.sessions s WHERE s.id = v_target_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Target session not found';
    END IF;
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

  SELECT EXISTS (
    SELECT 1 FROM public.coupon_redemptions cr
    WHERE cr.coupon_id = v_coupon.id
      AND cr.student_id = v_uid
      AND cr.target_type = v_target_type
      AND cr.target_id = v_target_id
  ) INTO v_already_redeemed;

  IF v_already_redeemed THEN
    RETURN jsonb_build_object(
      'ok', true,
      'already_redeemed', true,
      'coupon_code', v_coupon.code,
      'target_type', v_target_type,
      'target_id', v_target_id,
      'target_title', v_target_title,
      'plan_type', v_plan_type,
      'granted_sessions', v_granted_sessions
    );
  END IF;

  IF v_coupon.discount_type = 'full' THEN
    v_discount_applied := v_original_price;
    v_final_price := 0;
  ELSIF v_coupon.discount_type = 'percent' THEN
    v_discount_applied := round((v_original_price * LEAST(v_coupon.discount_value, 100) / 100.0)::numeric, 2);
    v_final_price := GREATEST(0, v_original_price - v_discount_applied);
  ELSE
    v_discount_applied := LEAST(v_original_price, v_coupon.discount_value);
    v_final_price := GREATEST(0, v_original_price - v_discount_applied);
  END IF;

  UPDATE public.coupons
  SET used_count = used_count + 1
  WHERE id = v_coupon.id;

  INSERT INTO public.coupon_redemptions (
    coupon_id, student_id, target_type, target_id, plan_type,
    original_price, discount_applied, final_price
  )
  VALUES (
    v_coupon.id, v_uid, v_target_type, v_target_id, v_plan_type,
    v_original_price, v_discount_applied, v_final_price
  );

  INSERT INTO public.student_access_grants (
    student_id, target_type, target_id, plan_type,
    total_sessions, remaining_sessions, coupon_id, granted_by
  )
  VALUES (
    v_uid, v_target_type, v_target_id, v_plan_type,
    v_granted_sessions, v_granted_sessions, v_coupon.id, v_coupon.created_by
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

  -- If unlocking a group, automatically enroll the student with bundle plan and approve profile if pending
  IF v_target_type = 'group' THEN
    INSERT INTO public.group_members (group_id, student_id, payment_plan)
    VALUES (v_group.id, v_uid, 'bundle')
    ON CONFLICT (group_id, student_id) DO UPDATE SET
      payment_plan = 'bundle';

    UPDATE public.student_join_requests
    SET status = 'approved', payment_plan = 'bundle', reviewed_at = now()
    WHERE group_id = v_group.id
      AND student_id = v_uid
      AND status = 'pending';

    IF v_me.account_status IN ('pending', 'rejected') THEN
      PERFORM set_config('nb.bypass_profile_guard', '1', true);
      UPDATE public.profiles
      SET
        account_status = 'approved',
        rejection_reason = NULL,
        approved_by = COALESCE(approved_by, v_group.teacher_id),
        approved_at = COALESCE(approved_at, now())
      WHERE id = v_uid;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'already_redeemed', false,
    'coupon_code', v_coupon.code,
    'coupon_title', v_coupon.title,
    'discount_type', v_coupon.discount_type,
    'discount_value', v_coupon.discount_value,
    'original_price', v_original_price,
    'discount_applied', v_discount_applied,
    'final_price', v_final_price,
    'target_type', v_target_type,
    'target_id', v_target_id,
    'target_title', v_target_title,
    'plan_type', v_plan_type,
    'granted_sessions', v_granted_sessions
  );
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_payment_coupon(text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_payment_coupon(text, text, uuid, text) TO authenticated;

-- Update submit_student_onboarding to persist student payment_plan choice ('bundle' vs 'per_session')
DROP FUNCTION IF EXISTS public.submit_student_onboarding(uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.submit_student_onboarding(uuid, uuid, text, text, text);

CREATE OR REPLACE FUNCTION public.submit_student_onboarding(
  p_teacher_id uuid,
  p_group_id uuid,
  p_whatsapp text DEFAULT NULL,
  p_student_note text DEFAULT NULL,
  p_payment_plan text DEFAULT 'per_session'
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
  v_payment_plan text := lower(btrim(COALESCE(p_payment_plan, 'per_session')));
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

  IF v_me.role IN ('admin', 'teacher') THEN
    RAISE EXCEPTION 'Only student accounts can submit student onboarding';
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

  IF v_payment_plan NOT IN ('bundle', 'per_session') THEN
    v_payment_plan := 'per_session';
  END IF;
  IF v_payment_plan = 'bundle' AND NOT COALESCE(v_group.allow_bundle_payment, true) THEN
    v_payment_plan := 'per_session';
  ELSIF v_payment_plan = 'per_session' AND NOT COALESCE(v_group.allow_per_session_payment, true) THEN
    v_payment_plan := 'bundle';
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
      'group_name', v_group.name,
      'payment_plan', v_payment_plan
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

  -- If student selected bundle payment on a coupon-gated group without an active bundle grant, require coupon first
  IF v_payment_plan = 'bundle'
     AND COALESCE(v_group.requires_coupon, false)
     AND NOT public.has_student_access_grant(v_uid, 'group', v_group.id) THEN
    RAISE EXCEPTION 'COUPON_REQUIRED:group:%:%', v_group.id, v_group.name;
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

    INSERT INTO public.group_members (group_id, student_id, payment_plan)
    VALUES (v_group.id, v_uid, v_payment_plan)
    ON CONFLICT (group_id, student_id) DO UPDATE SET
      payment_plan = EXCLUDED.payment_plan;

    INSERT INTO public.student_join_requests (
      student_id, teacher_id, group_id, status, student_note, payment_plan, reviewed_at
    )
    VALUES (
      v_uid, v_teacher.id, v_group.id, 'approved', v_clean_note, v_payment_plan, now()
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'approved',
      payment_plan = EXCLUDED.payment_plan,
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
      student_id, teacher_id, group_id, status, student_note, payment_plan, reviewed_at
    )
    VALUES (
      v_uid, v_teacher.id, v_group.id, 'pending', v_clean_note, v_payment_plan, NULL
    )
    ON CONFLICT (student_id, group_id) DO UPDATE SET
      status = 'pending',
      payment_plan = EXCLUDED.payment_plan,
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
    'group_name', v_group.name,
    'payment_plan', v_payment_plan
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_student_onboarding(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_student_onboarding(uuid, uuid, text, text, text) TO authenticated;

-- Update handle_new_user so initial signup records chosen payment_plan too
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

-- Update join_group_by_invite_code to support bundle vs per-session choice
DROP FUNCTION IF EXISTS public.join_group_by_invite_code(text);
DROP FUNCTION IF EXISTS public.join_group_by_invite_code(text, text);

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

  INSERT INTO public.group_members (group_id, student_id, payment_plan)
  VALUES (v_group.id, v_user_id, v_plan)
  ON CONFLICT (group_id, student_id) DO UPDATE SET
    payment_plan = EXCLUDED.payment_plan;

  RETURN v_group.id;
END;
$$;

REVOKE ALL ON FUNCTION public.join_group_by_invite_code(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.join_group_by_invite_code(text, text) TO authenticated;

-- Update join_session_by_room_code to check bundle credits & per-session coupon grants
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
  v_credit_consumed boolean := false;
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

  IF v_session.group_id IS NOT NULL THEN
    SELECT * INTO v_group FROM public.groups g WHERE g.id = v_session.group_id;
  END IF;

  v_has_session_grant := public.has_student_access_grant(v_user_id, 'session', v_session.id);
  IF v_session.group_id IS NOT NULL THEN
    v_has_group_grant := public.has_student_access_grant(v_user_id, 'group', v_session.group_id);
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

  IF v_session.group_id IS NOT NULL
     AND NOT public.is_group_member(v_session.group_id, v_user_id)
     AND NOT v_has_session_grant THEN
    RAISE EXCEPTION 'Access denied: you are not enrolled in this session group';
  END IF;

  v_needs_payment :=
    COALESCE(v_session.requires_coupon, false)
    OR (v_session.group_id IS NOT NULL AND COALESCE(v_group.requires_coupon, false));

  IF v_needs_payment AND NOT v_has_session_grant AND NOT v_has_group_grant THEN
    RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
  END IF;

  -- Consume 1 bundle credit on first admission if entering via a finite group bundle grant
  IF NOT v_has_session_grant AND v_has_group_grant AND v_session.group_id IS NOT NULL THEN
    v_credit_consumed := public.consume_group_bundle_credit(v_user_id, v_session.group_id);
  END IF;

  v_initial_status := CASE
    WHEN v_session.waiting_room_enabled THEN 'waiting'
    ELSE 'admitted'
  END;

  INSERT INTO public.session_participants (session_id, user_id, status, credit_consumed)
  VALUES (v_session.id, v_user_id, v_initial_status, v_credit_consumed)
  RETURNING * INTO v_result;

  RETURN v_result;
END;
$$;

-- Update guard_session_participant_write trigger to align with bundle & per-session grants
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
  v_is_privileged :=
    auth.role() = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin')
    OR public.is_admin(v_uid)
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

    v_needs_payment :=
      COALESCE(v_session.requires_coupon, false)
      OR (v_session.group_id IS NOT NULL AND COALESCE(v_group.requires_coupon, false));

    IF v_needs_payment AND NOT v_has_session_grant AND NOT v_has_group_grant THEN
      RAISE EXCEPTION 'COUPON_REQUIRED:session:%:%', v_session.id, v_session.title;
    END IF;

    NEW.credit_consumed := false;
    IF NOT v_has_session_grant AND v_has_group_grant AND v_session.group_id IS NOT NULL THEN
      NEW.credit_consumed := public.consume_group_bundle_credit(v_uid, v_session.group_id);
    END IF;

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

-- Refresh PostgREST schema cache so new tables, columns, and RPCs are immediately visible
NOTIFY pgrst, 'reload schema';
