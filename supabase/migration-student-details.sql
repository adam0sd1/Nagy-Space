-- Nagy-Space: teacher-only student details for the attendance tab.
-- Requires migration-points.sql + migration-gamification.sql. Idempotent.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_student_session_details(
  p_session_id uuid,
  p_student_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_part public.session_participants%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_session_points integer := 0;
  v_titles jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session FROM public.sessions WHERE id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;

  -- Only the session's own teacher (or an admin) may inspect a student.
  IF NOT (
    public.is_session_teacher(p_session_id, v_uid)
    OR public.is_admin(v_uid)
  ) THEN
    RAISE EXCEPTION 'بيانات الطالب متاحة لمعلم الحصة فقط' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_part
    FROM public.session_participants
   WHERE session_id = p_session_id AND user_id = p_student_id
   ORDER BY joined_at DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الطالب غير مسجل في هذه الحصة';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_student_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'حساب الطالب غير موجود';
  END IF;

  SELECT COALESCE(sp.points, 0) INTO v_session_points
    FROM public.session_points sp
   WHERE sp.session_id = p_session_id AND sp.student_id = p_student_id;
  v_session_points := COALESCE(v_session_points, 0);

  v_titles := (public.gamification_for_teacher(v_session.teacher_id))->'level_titles';

  RETURN jsonb_build_object(
    'student_id', v_profile.id,
    'full_name', v_profile.full_name,
    'email', v_profile.email,
    'avatar_url', v_profile.avatar_url,
    'account_status', v_profile.account_status,
    'status', v_part.status,
    'joined_at', v_part.joined_at,
    'admitted_at', v_part.admitted_at,
    'left_at', v_part.left_at,
    'total_seconds', COALESCE(v_part.total_seconds, 0),
    'participant_updated_at', v_part.updated_at,
    'session_points', v_session_points,
    'total_points', COALESCE(v_profile.total_points, 0),
    'level_titles', v_titles,
    'server_now', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_student_session_details(uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_student_session_details(uuid, uuid)
  TO authenticated, service_role;

COMMIT;

-- Verification (expect 1 row, security_definer = true).
SELECT p.proname AS function_name, p.prosecdef AS security_definer
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname = 'get_student_session_details';
