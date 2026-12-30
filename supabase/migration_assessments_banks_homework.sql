-- ============================================================================
-- Nagy Space: Assessment System Migration
-- Question Banks, Homework / Assignments, & Pre-Waiting-Room Entrance Mini-Quiz
-- Run this idempotent migration in Supabase SQL Editor.
-- ============================================================================

-- 1) Question Banks
CREATE TABLE IF NOT EXISTS public.question_banks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL,
  subject text NOT NULL DEFAULT '',
  grade_level text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  is_platform_shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_question_banks_teacher ON public.question_banks(teacher_id);

-- 2) Question Bank Items
CREATE TABLE IF NOT EXISTS public.question_bank_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_id uuid NOT NULL REFERENCES public.question_banks(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question_type text NOT NULL CHECK (
    question_type IN (
      'mcq_single',
      'mcq_multi',
      'true_false',
      'fill_blank',
      'short_answer',
      'essay',
      'matching',
      'ordering',
      'numeric'
    )
  ),
  prompt_text text NOT NULL,
  prompt_omml text,
  media_url text,
  media_type text,
  options_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  correct_answer_json jsonb NOT NULL DEFAULT 'null'::jsonb,
  explanation text NOT NULL DEFAULT '',
  points numeric(6,2) NOT NULL DEFAULT 1,
  difficulty text NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy', 'medium', 'hard')),
  time_limit_sec integer NOT NULL DEFAULT 30,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'ai', 'kahoot_excel')),
  tags text[] NOT NULL DEFAULT '{}',
  order_index integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_qbank_items_bank ON public.question_bank_items(bank_id, order_index);
CREATE INDEX IF NOT EXISTS idx_qbank_items_teacher ON public.question_bank_items(teacher_id);

-- 3) Assignments / Homework
CREATE TABLE IF NOT EXISTS public.assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  group_id uuid REFERENCES public.groups(id) ON DELETE SET NULL,
  session_id uuid REFERENCES public.sessions(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  due_at timestamptz,
  max_attempts integer NOT NULL DEFAULT 1,
  allow_late boolean NOT NULL DEFAULT true,
  is_published boolean NOT NULL DEFAULT true,
  show_answers_after_submit boolean NOT NULL DEFAULT true,
  total_points numeric(8,2) NOT NULL DEFAULT 0,
  questions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assignments_teacher ON public.assignments(teacher_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assignments_group ON public.assignments(group_id);
CREATE INDEX IF NOT EXISTS idx_assignments_session ON public.assignments(session_id);

-- 4) Assignment Submissions
CREATE TABLE IF NOT EXISTS public.assignment_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES public.assignments(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  answers_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  item_grades_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  auto_score numeric(8,2) NOT NULL DEFAULT 0,
  manual_score numeric(8,2) NOT NULL DEFAULT 0,
  total_score numeric(8,2) NOT NULL DEFAULT 0,
  max_score numeric(8,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'graded')),
  teacher_feedback text NOT NULL DEFAULT '',
  attempt_number integer NOT NULL DEFAULT 1,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  graded_at timestamptz,
  UNIQUE (assignment_id, student_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_assignment_subs_assignment ON public.assignment_submissions(assignment_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_assignment_subs_student ON public.assignment_submissions(student_id, submitted_at DESC);

-- 5) Pre-Waiting-Room Session Mini-Quizzes
CREATE TABLE IF NOT EXISTS public.session_quizzes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES public.sessions(id) ON DELETE CASCADE,
  teacher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'اختبار الدخول المصغر للحصة',
  description text NOT NULL DEFAULT '',
  is_enabled boolean NOT NULL DEFAULT true,
  require_pass boolean NOT NULL DEFAULT false,
  pass_score_percent integer NOT NULL DEFAULT 50 CHECK (pass_score_percent >= 0 AND pass_score_percent <= 100),
  time_limit_sec integer NOT NULL DEFAULT 0 CHECK (time_limit_sec >= 0),
  questions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_session_quizzes_session ON public.session_quizzes(session_id);
CREATE INDEX IF NOT EXISTS idx_session_quizzes_teacher ON public.session_quizzes(teacher_id);

-- 6) Pre-Waiting-Room Mini-Quiz Student Attempts
CREATE TABLE IF NOT EXISTS public.session_quiz_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL REFERENCES public.session_quizzes(id) ON DELETE CASCADE,
  session_id uuid NOT NULL REFERENCES public.sessions(id) ON DELETE CASCADE,
  student_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  answers_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  score numeric(8,2) NOT NULL DEFAULT 0,
  max_score numeric(8,2) NOT NULL DEFAULT 0,
  percent numeric(5,2) NOT NULL DEFAULT 0,
  passed boolean NOT NULL DEFAULT true,
  submitted_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_session_quiz_attempts_lookup
  ON public.session_quiz_attempts(session_id, student_id, submitted_at DESC);

-- ============================================================================
-- Helper functions & Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION public.touch_assessment_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_question_banks_updated_at ON public.question_banks;
CREATE TRIGGER trg_question_banks_updated_at
BEFORE UPDATE ON public.question_banks
FOR EACH ROW EXECUTE FUNCTION public.touch_assessment_updated_at();

DROP TRIGGER IF EXISTS trg_qbank_items_updated_at ON public.question_bank_items;
CREATE TRIGGER trg_qbank_items_updated_at
BEFORE UPDATE ON public.question_bank_items
FOR EACH ROW EXECUTE FUNCTION public.touch_assessment_updated_at();

DROP TRIGGER IF EXISTS trg_assignments_updated_at ON public.assignments;
CREATE TRIGGER trg_assignments_updated_at
BEFORE UPDATE ON public.assignments
FOR EACH ROW EXECUTE FUNCTION public.touch_assessment_updated_at();

DROP TRIGGER IF EXISTS trg_session_quizzes_updated_at ON public.session_quizzes;
CREATE TRIGGER trg_session_quizzes_updated_at
BEFORE UPDATE ON public.session_quizzes
FOR EACH ROW EXECUTE FUNCTION public.touch_assessment_updated_at();

CREATE OR REPLACE FUNCTION public.can_student_access_assignment(p_assignment_id uuid, p_student_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.assignments a
    WHERE a.id = p_assignment_id
      AND a.is_published = true
      AND (
        (a.group_id IS NOT NULL AND public.is_group_member(a.group_id, p_student_id))
        OR (
          a.session_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.sessions s
            WHERE s.id = a.session_id
              AND (
                (s.group_id IS NOT NULL AND public.is_group_member(s.group_id, p_student_id))
                OR public.has_student_access_grant(p_student_id, 'session', s.id)
                OR EXISTS (
                  SELECT 1 FROM public.session_participants sp
                  WHERE sp.session_id = s.id AND sp.user_id = p_student_id
                )
              )
          )
        )
        OR (
          a.group_id IS NULL
          AND a.session_id IS NULL
          AND EXISTS (
            SELECT 1
            FROM public.group_members gm
            JOIN public.groups g ON g.id = gm.group_id
            WHERE gm.student_id = p_student_id
              AND g.teacher_id = a.teacher_id
          )
        )
      )
  );
$$;

-- ============================================================================
-- Enable RLS & Policies
-- ============================================================================

ALTER TABLE public.question_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_bank_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assignment_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_quiz_attempts ENABLE ROW LEVEL SECURITY;

-- question_banks policies
DROP POLICY IF EXISTS question_banks_select ON public.question_banks;
CREATE POLICY question_banks_select ON public.question_banks
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR teacher_id = auth.uid()
  OR (is_platform_shared = true AND public.is_teacher(auth.uid()))
);

DROP POLICY IF EXISTS question_banks_insert ON public.question_banks;
CREATE POLICY question_banks_insert ON public.question_banks
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR (public.is_teacher(auth.uid()) AND teacher_id = auth.uid())
);

DROP POLICY IF EXISTS question_banks_update ON public.question_banks;
CREATE POLICY question_banks_update ON public.question_banks
FOR UPDATE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid())
WITH CHECK (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

DROP POLICY IF EXISTS question_banks_delete ON public.question_banks;
CREATE POLICY question_banks_delete ON public.question_banks
FOR DELETE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

-- question_bank_items policies
DROP POLICY IF EXISTS qbank_items_select ON public.question_bank_items;
CREATE POLICY qbank_items_select ON public.question_bank_items
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR teacher_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.question_banks qb
    WHERE qb.id = question_bank_items.bank_id
      AND (qb.teacher_id = auth.uid() OR (qb.is_platform_shared = true AND public.is_teacher(auth.uid())))
  )
);

DROP POLICY IF EXISTS qbank_items_insert ON public.question_bank_items;
CREATE POLICY qbank_items_insert ON public.question_bank_items
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR (
    public.is_teacher(auth.uid())
    AND teacher_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.question_banks qb
      WHERE qb.id = question_bank_items.bank_id AND qb.teacher_id = auth.uid()
    )
  )
);

DROP POLICY IF EXISTS qbank_items_update ON public.question_bank_items;
CREATE POLICY qbank_items_update ON public.question_bank_items
FOR UPDATE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid())
WITH CHECK (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

DROP POLICY IF EXISTS qbank_items_delete ON public.question_bank_items;
CREATE POLICY qbank_items_delete ON public.question_bank_items
FOR DELETE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

-- assignments policies
DROP POLICY IF EXISTS assignments_select ON public.assignments;
CREATE POLICY assignments_select ON public.assignments
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR teacher_id = auth.uid()
  OR public.can_student_access_assignment(id, auth.uid())
);

DROP POLICY IF EXISTS assignments_insert ON public.assignments;
CREATE POLICY assignments_insert ON public.assignments
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR (public.is_teacher(auth.uid()) AND teacher_id = auth.uid())
);

DROP POLICY IF EXISTS assignments_update ON public.assignments;
CREATE POLICY assignments_update ON public.assignments
FOR UPDATE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid())
WITH CHECK (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

DROP POLICY IF EXISTS assignments_delete ON public.assignments;
CREATE POLICY assignments_delete ON public.assignments
FOR DELETE TO authenticated
USING (public.is_admin(auth.uid()) OR teacher_id = auth.uid());

-- assignment_submissions policies
DROP POLICY IF EXISTS assignment_subs_select ON public.assignment_submissions;
CREATE POLICY assignment_subs_select ON public.assignment_submissions
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR student_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id AND a.teacher_id = auth.uid()
  )
);

DROP POLICY IF EXISTS assignment_subs_insert ON public.assignment_submissions;
CREATE POLICY assignment_subs_insert ON public.assignment_submissions
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR (
    student_id = auth.uid()
    AND public.can_student_access_assignment(assignment_id, auth.uid())
  )
);

DROP POLICY IF EXISTS assignment_subs_update ON public.assignment_submissions;
CREATE POLICY assignment_subs_update ON public.assignment_submissions
FOR UPDATE TO authenticated
USING (
  public.is_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id AND a.teacher_id = auth.uid()
  )
)
WITH CHECK (
  public.is_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id AND a.teacher_id = auth.uid()
  )
);

DROP POLICY IF EXISTS assignment_subs_delete ON public.assignment_submissions;
CREATE POLICY assignment_subs_delete ON public.assignment_submissions
FOR DELETE TO authenticated
USING (
  public.is_admin(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.assignments a
    WHERE a.id = assignment_submissions.assignment_id AND a.teacher_id = auth.uid()
  )
);

-- session_quizzes policies (teachers & admins manage; students access stripped version via RPC)
DROP POLICY IF EXISTS session_quizzes_select ON public.session_quizzes;
CREATE POLICY session_quizzes_select ON public.session_quizzes
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR teacher_id = auth.uid()
  OR public.is_session_teacher(session_id, auth.uid())
);

DROP POLICY IF EXISTS session_quizzes_insert ON public.session_quizzes;
CREATE POLICY session_quizzes_insert ON public.session_quizzes
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR (public.is_teacher(auth.uid()) AND public.is_session_teacher(session_id, auth.uid()))
);

DROP POLICY IF EXISTS session_quizzes_update ON public.session_quizzes;
CREATE POLICY session_quizzes_update ON public.session_quizzes
FOR UPDATE TO authenticated
USING (
  public.is_admin(auth.uid())
  OR public.is_session_teacher(session_id, auth.uid())
)
WITH CHECK (
  public.is_admin(auth.uid())
  OR public.is_session_teacher(session_id, auth.uid())
);

DROP POLICY IF EXISTS session_quizzes_delete ON public.session_quizzes;
CREATE POLICY session_quizzes_delete ON public.session_quizzes
FOR DELETE TO authenticated
USING (
  public.is_admin(auth.uid())
  OR public.is_session_teacher(session_id, auth.uid())
);

-- session_quiz_attempts policies
DROP POLICY IF EXISTS session_quiz_attempts_select ON public.session_quiz_attempts;
CREATE POLICY session_quiz_attempts_select ON public.session_quiz_attempts
FOR SELECT TO authenticated
USING (
  public.is_admin(auth.uid())
  OR student_id = auth.uid()
  OR public.is_session_teacher(session_id, auth.uid())
);

DROP POLICY IF EXISTS session_quiz_attempts_insert ON public.session_quiz_attempts;
CREATE POLICY session_quiz_attempts_insert ON public.session_quiz_attempts
FOR INSERT TO authenticated
WITH CHECK (
  public.is_admin(auth.uid())
  OR student_id = auth.uid()
);

-- ============================================================================
-- Pre-Waiting-Room Mini-Quiz RPCs + Server-side Objective Grading Helper
-- ============================================================================

CREATE OR REPLACE FUNCTION public.strip_quiz_question_answers(p_questions jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT COALESCE(
    jsonb_agg(
      (q - 'correctAnswer' - 'correct_answer_json') ||
      CASE
        WHEN jsonb_typeof(q->'options') = 'array' THEN
          jsonb_build_object(
            'options',
            COALESCE(
              (
                SELECT jsonb_agg(opt - 'isCorrect' - 'correct')
                FROM jsonb_array_elements(q->'options') AS opt
              ),
              '[]'::jsonb
            )
          )
        ELSE '{}'::jsonb
      END
    ),
    '[]'::jsonb
  )
  FROM jsonb_array_elements(COALESCE(p_questions, '[]'::jsonb)) AS q;
$$;

CREATE OR REPLACE FUNCTION public.get_session_pre_quiz_status(p_room_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_session public.sessions%ROWTYPE;
  v_quiz public.session_quizzes%ROWTYPE;
  v_participant public.session_participants%ROWTYPE;
  v_latest_attempt public.session_quiz_attempts%ROWTYPE;
  v_has_passed boolean := false;
  v_has_any_attempt boolean := false;
  v_q_count integer := 0;
  v_quiz_required boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;

  SELECT s.* INTO v_session
  FROM public.sessions s
  WHERE s.room_code = upper(btrim(COALESCE(p_room_code, '')));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session room code not found';
  END IF;

  IF v_role IS DISTINCT FROM 'student' OR v_session.teacher_id = v_uid THEN
    RETURN jsonb_build_object(
      'session_id', v_session.id,
      'session_title', v_session.title,
      'room_code', v_session.room_code,
      'quiz_required', false,
      'already_participant', true
    );
  END IF;

  SELECT * INTO v_participant
  FROM public.session_participants sp
  WHERE sp.session_id = v_session.id AND sp.user_id = v_uid;

  IF FOUND THEN
    RETURN jsonb_build_object(
      'session_id', v_session.id,
      'session_title', v_session.title,
      'room_code', v_session.room_code,
      'quiz_required', false,
      'already_participant', true,
      'participant_status', v_participant.status
    );
  END IF;

  SELECT * INTO v_quiz
  FROM public.session_quizzes sq
  WHERE sq.session_id = v_session.id
    AND sq.is_enabled = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'session_id', v_session.id,
      'session_title', v_session.title,
      'room_code', v_session.room_code,
      'quiz_required', false,
      'already_participant', false
    );
  END IF;

  v_q_count := jsonb_array_length(COALESCE(v_quiz.questions_json, '[]'::jsonb));
  IF v_q_count <= 0 THEN
    RETURN jsonb_build_object(
      'session_id', v_session.id,
      'session_title', v_session.title,
      'room_code', v_session.room_code,
      'quiz_required', false,
      'already_participant', false
    );
  END IF;

  SELECT * INTO v_latest_attempt
  FROM public.session_quiz_attempts a
  WHERE a.quiz_id = v_quiz.id AND a.student_id = v_uid
  ORDER BY a.submitted_at DESC
  LIMIT 1;

  v_has_any_attempt := FOUND;
  v_has_passed := FOUND AND COALESCE(v_latest_attempt.passed, false);

  v_quiz_required := CASE
    WHEN v_quiz.require_pass THEN NOT v_has_passed
    ELSE NOT v_has_any_attempt
  END;

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'session_title', v_session.title,
    'room_code', v_session.room_code,
    'waiting_room_enabled', v_session.waiting_room_enabled,
    'quiz_required', v_quiz_required,
    'already_participant', false,
    'quiz', jsonb_build_object(
      'id', v_quiz.id,
      'title', v_quiz.title,
      'description', v_quiz.description,
      'require_pass', v_quiz.require_pass,
      'pass_score_percent', v_quiz.pass_score_percent,
      'time_limit_sec', v_quiz.time_limit_sec,
      'questions', public.strip_quiz_question_answers(v_quiz.questions_json)
    ),
    'latest_attempt', CASE
      WHEN v_has_any_attempt THEN to_jsonb(v_latest_attempt)
      ELSE NULL
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_session_pre_quiz_status(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_session_pre_quiz_status(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.submit_session_entry_quiz(
  p_room_code text,
  p_answers jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_session public.sessions%ROWTYPE;
  v_quiz public.session_quizzes%ROWTYPE;
  v_q jsonb;
  v_qid text;
  v_qtype text;
  v_points numeric;
  v_ans jsonb;
  v_correct jsonb;
  v_score numeric := 0;
  v_max_score numeric := 0;
  v_percent numeric := 100;
  v_passed boolean := true;
  v_earned numeric := 0;
  v_correct_arr text[];
  v_student_arr text[];
  v_accepted_arr text[];
  v_student_txt text;
  v_num_val numeric;
  v_num_target numeric;
  v_num_tol numeric;
  v_pairs_total integer;
  v_pairs_ok integer;
  v_pair jsonb;
  v_attempt public.session_quiz_attempts%ROWTYPE;
  v_results jsonb := '{}'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_uid;
  IF v_role IS DISTINCT FROM 'student' THEN
    RAISE EXCEPTION 'Only students submit pre-entry quizzes';
  END IF;

  SELECT * INTO v_session
  FROM public.sessions s
  WHERE s.room_code = upper(btrim(COALESCE(p_room_code, '')));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Session room code not found';
  END IF;

  SELECT * INTO v_quiz
  FROM public.session_quizzes sq
  WHERE sq.session_id = v_session.id AND sq.is_enabled = true;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('passed', true, 'score', 0, 'max_score', 0, 'percent', 100);
  END IF;

  FOR v_q IN SELECT * FROM jsonb_array_elements(COALESCE(v_quiz.questions_json, '[]'::jsonb))
  LOOP
    v_qid := COALESCE(v_q->>'id', '');
    v_qtype := COALESCE(v_q->>'type', COALESCE(v_q->>'questionType', 'mcq_single'));
    v_points := GREATEST(0, COALESCE((v_q->>'points')::numeric, 1));
    v_max_score := v_max_score + v_points;
    v_ans := COALESCE(p_answers->v_qid, 'null'::jsonb);
    v_correct := COALESCE(v_q->'correctAnswer', v_q->'correct_answer_json', 'null'::jsonb);
    v_earned := 0;

    IF v_qtype IN ('mcq_single', 'true_false') THEN
      IF jsonb_typeof(v_correct) = 'string' AND lower(btrim(v_ans #>> '{}')) = lower(btrim(v_correct #>> '{}')) THEN
        v_earned := v_points;
      ELSIF jsonb_typeof(v_correct) = 'boolean' AND (v_ans #>> '{}') = (v_correct #>> '{}') THEN
        v_earned := v_points;
      ELSIF jsonb_typeof(v_q->'options') = 'array' THEN
        IF EXISTS (
          SELECT 1 FROM jsonb_array_elements(v_q->'options') opt
          WHERE (opt->>'id') = (v_ans #>> '{}')
            AND COALESCE((opt->>'isCorrect')::boolean, false) = true
        ) THEN
          v_earned := v_points;
        END IF;
      END IF;
    ELSIF v_qtype = 'mcq_multi' THEN
      SELECT COALESCE(array_agg(x ORDER BY x), ARRAY[]::text[]) INTO v_correct_arr
      FROM (
        SELECT DISTINCT value::text AS x
        FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(v_correct) = 'array' THEN v_correct ELSE '[]'::jsonb END
        )
      ) t;

      IF array_length(v_correct_arr, 1) IS NULL AND jsonb_typeof(v_q->'options') = 'array' THEN
        SELECT COALESCE(array_agg((opt->>'id') ORDER BY (opt->>'id')), ARRAY[]::text[]) INTO v_correct_arr
        FROM jsonb_array_elements(v_q->'options') opt
        WHERE COALESCE((opt->>'isCorrect')::boolean, false) = true;
      END IF;

      SELECT COALESCE(array_agg(x ORDER BY x), ARRAY[]::text[]) INTO v_student_arr
      FROM (
        SELECT DISTINCT value::text AS x
        FROM jsonb_array_elements_text(
          CASE WHEN jsonb_typeof(v_ans) = 'array' THEN v_ans ELSE '[]'::jsonb END
        )
      ) t;

      IF v_correct_arr = v_student_arr AND array_length(v_correct_arr, 1) IS NOT NULL THEN
        v_earned := v_points;
      END IF;
    ELSIF v_qtype IN ('fill_blank', 'short_answer') THEN
      v_student_txt := lower(regexp_replace(btrim(COALESCE(v_ans #>> '{}', '')), '\s+', ' ', 'g'));
      IF jsonb_typeof(v_correct) = 'array' THEN
        SELECT COALESCE(array_agg(lower(regexp_replace(btrim(val), '\s+', ' ', 'g'))), ARRAY[]::text[])
        INTO v_accepted_arr
        FROM jsonb_array_elements_text(v_correct) AS val;
      ELSIF jsonb_typeof(v_correct) = 'string' THEN
        v_accepted_arr := ARRAY[lower(regexp_replace(btrim(v_correct #>> '{}'), '\s+', ' ', 'g'))];
      ELSE
        v_accepted_arr := ARRAY[]::text[];
      END IF;

      IF v_student_txt <> '' AND (
        v_student_txt = ANY(v_accepted_arr)
        OR (array_length(v_accepted_arr, 1) IS NULL AND length(v_student_txt) >= 1)
      ) THEN
        v_earned := v_points;
      END IF;
    ELSIF v_qtype = 'numeric' THEN
      BEGIN
        v_num_val := btrim(COALESCE(v_ans #>> '{}', ''))::numeric;
        IF jsonb_typeof(v_correct) = 'object' THEN
          v_num_target := (v_correct->>'value')::numeric;
          v_num_tol := ABS(COALESCE((v_correct->>'tolerance')::numeric, 0.01));
        ELSE
          v_num_target := (v_correct #>> '{}')::numeric;
          v_num_tol := 0.01;
        END IF;
        IF ABS(v_num_val - v_num_target) <= v_num_tol THEN
          v_earned := v_points;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_earned := 0;
      END;
    ELSIF v_qtype = 'ordering' THEN
      SELECT COALESCE(array_agg(val), ARRAY[]::text[]) INTO v_correct_arr
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_correct) = 'array' THEN v_correct ELSE '[]'::jsonb END) val;
      SELECT COALESCE(array_agg(val), ARRAY[]::text[]) INTO v_student_arr
      FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(v_ans) = 'array' THEN v_ans ELSE '[]'::jsonb END) val;
      IF v_correct_arr = v_student_arr AND array_length(v_correct_arr, 1) IS NOT NULL THEN
        v_earned := v_points;
      END IF;
    ELSIF v_qtype = 'matching' THEN
      v_pairs_total := CASE WHEN jsonb_typeof(v_correct) = 'array' THEN jsonb_array_length(v_correct) ELSE 0 END;
      v_pairs_ok := 0;
      IF v_pairs_total > 0 AND jsonb_typeof(v_ans) = 'object' THEN
        FOR v_pair IN SELECT * FROM jsonb_array_elements(v_correct)
        LOOP
          IF COALESCE(v_ans->>(v_pair->>'id'), '') = COALESCE(v_pair->>'right', '')
             OR COALESCE(v_ans->>(v_pair->>'left'), '') = COALESCE(v_pair->>'right', '') THEN
            v_pairs_ok := v_pairs_ok + 1;
          END IF;
        END LOOP;
        v_earned := ROUND((v_pairs_ok::numeric / v_pairs_total::numeric) * v_points, 2);
      END IF;
    ELSIF v_qtype = 'essay' THEN
      v_student_txt := btrim(COALESCE(v_ans #>> '{}', ''));
      IF length(v_student_txt) >= 2 THEN
        v_earned := v_points;
      END IF;
    END IF;

    v_score := v_score + v_earned;
    v_results := v_results || jsonb_build_object(
      v_qid,
      jsonb_build_object('earned', v_earned, 'max', v_points, 'isCorrect', v_earned >= v_points)
    );
  END LOOP;

  IF v_max_score > 0 THEN
    v_percent := ROUND((v_score / v_max_score) * 100, 2);
  ELSE
    v_percent := 100;
  END IF;

  IF v_quiz.require_pass THEN
    v_passed := v_percent >= v_quiz.pass_score_percent;
  ELSE
    v_passed := true;
  END IF;

  INSERT INTO public.session_quiz_attempts (
    quiz_id, session_id, student_id, answers_json, score, max_score, percent, passed
  )
  VALUES (
    v_quiz.id, v_session.id, v_uid, COALESCE(p_answers, '{}'::jsonb), v_score, v_max_score, v_percent, v_passed
  )
  RETURNING * INTO v_attempt;

  RETURN jsonb_build_object(
    'attempt', to_jsonb(v_attempt),
    'score', v_score,
    'max_score', v_max_score,
    'percent', v_percent,
    'passed', v_passed,
    'require_pass', v_quiz.require_pass,
    'pass_score_percent', v_quiz.pass_score_percent,
    'item_results', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_session_entry_quiz(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_session_entry_quiz(text, jsonb) TO authenticated;

-- ============================================================================
-- Update join_session_by_room_code & guard_session_participant_write
-- Enforce pre-waiting-room quiz BEFORE inserting student into waiting room!
-- ============================================================================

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
  v_quiz public.session_quizzes%ROWTYPE;
  v_quiz_ok boolean := true;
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

  -- Check Pre-Waiting-Room Entrance Mini-Quiz
  SELECT * INTO v_quiz
  FROM public.session_quizzes sq
  WHERE sq.session_id = v_session.id
    AND sq.is_enabled = true;

  IF FOUND AND jsonb_array_length(COALESCE(v_quiz.questions_json, '[]'::jsonb)) > 0 THEN
    IF v_quiz.require_pass THEN
      SELECT EXISTS (
        SELECT 1 FROM public.session_quiz_attempts a
        WHERE a.quiz_id = v_quiz.id AND a.student_id = v_user_id AND a.passed = true
      ) INTO v_quiz_ok;
    ELSE
      SELECT EXISTS (
        SELECT 1 FROM public.session_quiz_attempts a
        WHERE a.quiz_id = v_quiz.id AND a.student_id = v_user_id
      ) INTO v_quiz_ok;
    END IF;

    IF NOT v_quiz_ok THEN
      RAISE EXCEPTION 'PRE_QUIZ_REQUIRED:%:%', v_session.id, v_session.title;
    END IF;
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

NOTIFY pgrst, 'reload schema';
