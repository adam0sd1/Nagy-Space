export type QuestionType =
  | 'mcq_single'
  | 'mcq_multi'
  | 'true_false'
  | 'fill_blank'
  | 'short_answer'
  | 'essay'
  | 'matching'
  | 'ordering'
  | 'numeric';

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';
export type QuestionSource = 'manual' | 'ai' | 'kahoot_excel';

export interface QuestionOption {
  id: string;
  text: string;
  omml?: string | null;
  mediaUrl?: string | null;
  mediaType?: 'image/jpeg' | 'image/png' | 'image/svg+xml' | null;
  isCorrect?: boolean;
}

export interface MatchingPair {
  id: string;
  left: string;
  right: string;
}

export interface NumericAnswerSpec {
  value: number;
  tolerance?: number;
  unit?: string;
}

export interface AssessmentQuestion {
  id: string;
  type: QuestionType;
  prompt: string;
  promptOmml?: string | null;
  mediaUrl?: string | null;
  mediaType?: 'image/jpeg' | 'image/png' | 'image/svg+xml' | null;
  options?: QuestionOption[];
  matchingPairs?: MatchingPair[];
  orderingItems?: Array<{ id: string; text: string }>;
  /**
   * Shape depends on question type:
   * - mcq_single / true_false: string (option id)
   * - mcq_multi: string[] (option ids)
   * - fill_blank / short_answer: string[] (accepted normalized answers) or string
   * - numeric: NumericAnswerSpec | number
   * - ordering: string[] (ordered item ids)
   * - matching: MatchingPair[]
   * - essay: string (sample rubric / model answer)
   */
  correctAnswer?: any;
  explanation?: string;
  points: number;
  difficulty?: QuestionDifficulty;
  timeLimitSec?: number;
  source?: QuestionSource;
  tags?: string[];
}

export interface QuestionBankRow {
  id: string;
  teacher_id: string;
  title: string;
  subject: string;
  grade_level: string;
  description: string;
  is_platform_shared: boolean;
  created_at: string;
  updated_at: string;
}

export interface QuestionBankItemRow {
  id: string;
  bank_id: string;
  teacher_id: string;
  question_type: QuestionType;
  prompt_text: string;
  prompt_omml: string | null;
  media_url: string | null;
  media_type: 'image/jpeg' | 'image/png' | 'image/svg+xml' | null;
  options_json: any[];
  correct_answer_json: any;
  explanation: string;
  points: number;
  difficulty: QuestionDifficulty;
  time_limit_sec: number;
  source: QuestionSource;
  tags: string[];
  order_index: number;
  created_at: string;
  updated_at: string;
}

export interface AssignmentRow {
  id: string;
  teacher_id: string;
  group_id: string | null;
  session_id: string | null;
  title: string;
  description: string;
  due_at: string | null;
  max_attempts: number;
  allow_late: boolean;
  is_published: boolean;
  show_answers_after_submit: boolean;
  total_points: number;
  questions_json: AssessmentQuestion[];
  created_at: string;
  updated_at: string;
}

export interface ItemGradeEntry {
  earned: number;
  max: number;
  isCorrect: boolean;
  needsManualReview?: boolean;
  comment?: string;
}

export interface AssignmentSubmissionRow {
  id: string;
  assignment_id: string;
  student_id: string;
  answers_json: Record<string, any>;
  item_grades_json: Record<string, ItemGradeEntry>;
  auto_score: number;
  manual_score: number;
  total_score: number;
  max_score: number;
  status: 'submitted' | 'graded';
  teacher_feedback: string;
  attempt_number: number;
  submitted_at: string;
  graded_at: string | null;
}

export interface SessionQuizRow {
  id: string;
  session_id: string;
  teacher_id: string;
  title: string;
  description: string;
  is_enabled: boolean;
  require_pass: boolean;
  pass_score_percent: number;
  time_limit_sec: number;
  questions_json: AssessmentQuestion[];
  created_at: string;
  updated_at: string;
}

export interface SessionQuizAttemptRow {
  id: string;
  quiz_id: string;
  session_id: string;
  student_id: string;
  answers_json: Record<string, any>;
  score: number;
  max_score: number;
  percent: number;
  passed: boolean;
  submitted_at: string;
}

export interface SessionPreQuizStatusResponse {
  session_id: string;
  session_title: string;
  room_code: string;
  waiting_room_enabled?: boolean;
  quiz_required: boolean;
  already_participant?: boolean;
  participant_status?: string;
  quiz?: {
    id: string;
    title: string;
    description: string;
    require_pass: boolean;
    pass_score_percent: number;
    time_limit_sec: number;
    questions: AssessmentQuestion[];
  };
  latest_attempt?: SessionQuizAttemptRow | null;
}

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  mcq_single: 'اختيار من متعدد (إجابة واحدة)',
  mcq_multi: 'اختيار من متعدد (أكثر من إجابة)',
  true_false: 'صح / خطأ',
  fill_blank: 'أكمل الفراغ',
  short_answer: 'إجابة قصيرة',
  essay: 'سؤال مقالي / مفتوح',
  matching: 'توصيل / مطابقة',
  ordering: 'ترتيب وتسلسل',
  numeric: 'قيمة عددية / مسألة حسابية'
};

export const DIFFICULTY_LABELS: Record<QuestionDifficulty, string> = {
  easy: 'سهل',
  medium: 'متوسط',
  hard: 'متقدم'
};
