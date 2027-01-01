-- Fix create_poll options shape mismatch.
-- Client sends [{label, isCorrect}] objects; previous RPC required strings
-- and rejected every poll with "اختيارات الاستطلاع يجب أن تكون من اختيارين إلى 10".
-- Accept both objects and plain strings; store normalized objects so the
-- correct-answer flag survives for scoring/results.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_poll(
  p_session_id uuid,
  p_question text,
  p_options jsonb,
  p_allow_multiple boolean
)
RETURNS public.polls
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.sessions%ROWTYPE;
  v_question text := btrim(COALESCE(p_question, ''));
  v_options jsonb;
  v_result public.polls%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'يجب تسجيل الدخول أولاً' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحصة غير موجودة';
  END IF;
  IF NOT (public.is_admin(v_uid) OR public.is_session_teacher(p_session_id, v_uid)) THEN
    RAISE EXCEPTION 'ليس لديك صلاحية إنشاء استطلاع في هذه الحصة' USING ERRCODE = '42501';
  END IF;
  IF v_session.status = 'ended' THEN
    RAISE EXCEPTION 'انتهت هذه الحصة ولا يمكن إنشاء استطلاع جديد';
  END IF;
  IF char_length(v_question) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'سؤال الاستطلاع يجب أن يكون من 1 إلى 500 حرف';
  END IF;
  IF p_options IS NULL
     OR jsonb_typeof(p_options) <> 'array'
     OR jsonb_array_length(p_options) NOT BETWEEN 2 AND 10
     OR EXISTS (
       SELECT 1 FROM jsonb_array_elements(p_options) AS e
       WHERE char_length(btrim(COALESCE(
               CASE WHEN jsonb_typeof(e) = 'object' THEN e ->> 'label' ELSE e #>> '{}' END, ''
             ))) NOT BETWEEN 1 AND 200
     ) THEN
    RAISE EXCEPTION 'اختيارات الاستطلاع يجب أن تكون من اختيارين إلى 10 اختيارات، وكل اختيار مكتوب (حتى 200 حرف)';
  END IF;

  SELECT jsonb_agg(
           jsonb_build_object(
             'label', btrim(CASE WHEN jsonb_typeof(e) = 'object' THEN e ->> 'label' ELSE e #>> '{}' END),
             'isCorrect', COALESCE((e ->> 'isCorrect')::boolean, false)
           ) ORDER BY ord)
  INTO v_options
  FROM jsonb_array_elements(p_options) WITH ORDINALITY AS t(e, ord);

  INSERT INTO public.polls (session_id, teacher_id, question, options, allow_multiple, is_active)
  VALUES (p_session_id, v_session.teacher_id, v_question, v_options,
          COALESCE(p_allow_multiple, false), true)
  RETURNING * INTO v_result;
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.create_poll(uuid, text, jsonb, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_poll(uuid, text, jsonb, boolean)
  TO authenticated, service_role;

COMMIT;
