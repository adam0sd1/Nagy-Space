import type {
  AssessmentQuestion,
  ItemGradeEntry,
  QuestionBankItemRow
} from '../types/assessment';

export function isMissingAssessmentTablesError(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST202') return true;
  const msg = String(err.message || '').toLowerCase();
  if (msg.includes('could not find the table') || msg.includes('could not find the function')) return true;
  if (msg.includes('relation') && msg.includes('does not exist')) return true;
  return false;
}

export function normalizeArabicText(input: unknown): string {
  return String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // strip Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ');
}

export function bankItemToQuestion(row: QuestionBankItemRow): AssessmentQuestion {
  const opts = Array.isArray(row.options_json) ? row.options_json : [];
  let matchingPairs: AssessmentQuestion['matchingPairs'];
  let orderingItems: AssessmentQuestion['orderingItems'];

  if (row.question_type === 'matching') {
    matchingPairs = Array.isArray(row.correct_answer_json) ? row.correct_answer_json : [];
  } else if (row.question_type === 'ordering') {
    orderingItems = opts.map((o: any, idx: number) => ({
      id: String(o?.id || `ord-${idx + 1}`),
      text: String(o?.text || o || '')
    }));
  }

  return {
    id: row.id,
    type: row.question_type,
    prompt: row.prompt_text,
    promptOmml: row.prompt_omml,
    mediaUrl: row.media_url,
    mediaType: row.media_type,
    options: row.question_type === 'ordering' ? [] : opts,
    matchingPairs,
    orderingItems,
    correctAnswer: row.correct_answer_json,
    explanation: row.explanation,
    points: Number(row.points) || 1,
    difficulty: row.difficulty,
    timeLimitSec: row.time_limit_sec || 30,
    source: row.source,
    tags: Array.isArray(row.tags) ? row.tags : []
  };
}

export function gradeSingleQuestion(q: AssessmentQuestion, answer: any): ItemGradeEntry {
  const max = Math.max(0, Number(q.points) || 1);

  if (q.type === 'essay') {
    return {
      earned: 0,
      max,
      isCorrect: false,
      needsManualReview: true
    };
  }

  if (q.type === 'mcq_single' || q.type === 'true_false') {
    const ansStr = String(answer ?? '').trim();
    const correctFromField = typeof q.correctAnswer === 'string' ? q.correctAnswer.trim() : '';
    const correctFromOpt = q.options?.find((o) => o.isCorrect)?.id || '';
    const target = correctFromField || correctFromOpt;
    const ok = Boolean(ansStr) && ansStr === target;
    return { earned: ok ? max : 0, max, isCorrect: ok };
  }

  if (q.type === 'mcq_multi') {
    const selected = Array.isArray(answer) ? Array.from(new Set(answer.map(String))).sort() : [];
    const correctFromField = Array.isArray(q.correctAnswer) ? q.correctAnswer.map(String) : [];
    const correctFromOpts = (q.options || []).filter((o) => o.isCorrect).map((o) => o.id);
    const target = Array.from(new Set(correctFromField.length ? correctFromField : correctFromOpts)).sort();
    const ok =
      target.length > 0 &&
      selected.length === target.length &&
      selected.every((v, i) => v === target[i]);
    return { earned: ok ? max : 0, max, isCorrect: ok };
  }

  if (q.type === 'fill_blank' || q.type === 'short_answer') {
    const ansNorm = normalizeArabicText(answer);
    const acceptedRaw = Array.isArray(q.correctAnswer)
      ? q.correctAnswer
      : q.correctAnswer
      ? [String(q.correctAnswer)]
      : [];
    const accepted = acceptedRaw.map(normalizeArabicText).filter(Boolean);
    if (!accepted.length) {
      return { earned: 0, max, isCorrect: false, needsManualReview: true };
    }
    const ok = Boolean(ansNorm) && accepted.includes(ansNorm);
    return { earned: ok ? max : 0, max, isCorrect: ok };
  }

  if (q.type === 'numeric') {
    const num = Number(String(answer ?? '').trim());
    const targetObj =
      q.correctAnswer && typeof q.correctAnswer === 'object'
        ? q.correctAnswer
        : { value: Number(q.correctAnswer), tolerance: 0.01 };
    const targetVal = Number(targetObj.value);
    const tol = Math.abs(Number(targetObj.tolerance ?? 0.01)) || 0.01;
    const ok = Number.isFinite(num) && Number.isFinite(targetVal) && Math.abs(num - targetVal) <= tol;
    return { earned: ok ? max : 0, max, isCorrect: ok };
  }

  if (q.type === 'ordering') {
    const targetOrder = Array.isArray(q.correctAnswer)
      ? q.correctAnswer.map(String)
      : (q.orderingItems || []).map((x) => x.id);
    const studentOrder = Array.isArray(answer) ? answer.map(String) : [];
    const ok =
      targetOrder.length > 0 &&
      studentOrder.length === targetOrder.length &&
      targetOrder.every((id, idx) => studentOrder[idx] === id);
    return { earned: ok ? max : 0, max, isCorrect: ok };
  }

  if (q.type === 'matching') {
    const pairs = Array.isArray(q.matchingPairs) && q.matchingPairs.length
      ? q.matchingPairs
      : Array.isArray(q.correctAnswer)
      ? q.correctAnswer
      : [];
    if (!pairs.length || !answer || typeof answer !== 'object') {
      return { earned: 0, max, isCorrect: false };
    }
    let matched = 0;
    for (const p of pairs) {
      const val = String(answer[p.id] ?? answer[p.left] ?? '').trim();
      if (val && val === String(p.right).trim()) matched++;
    }
    const earned = Number(((matched / pairs.length) * max).toFixed(2));
    return { earned, max, isCorrect: matched === pairs.length };
  }

  return { earned: 0, max, isCorrect: false };
}

export function autoGradeQuestions(
  questions: AssessmentQuestion[],
  answers: Record<string, any>
): {
  itemGrades: Record<string, ItemGradeEntry>;
  autoScore: number;
  maxScore: number;
  hasManualQuestions: boolean;
} {
  const itemGrades: Record<string, ItemGradeEntry> = {};
  let autoScore = 0;
  let maxScore = 0;
  let hasManualQuestions = false;

  for (const q of questions) {
    const grade = gradeSingleQuestion(q, answers[q.id]);
    itemGrades[q.id] = grade;
    maxScore += grade.max;
    if (grade.needsManualReview) {
      hasManualQuestions = true;
    } else {
      autoScore += grade.earned;
    }
  }

  return {
    itemGrades,
    autoScore: Number(autoScore.toFixed(2)),
    maxScore: Number(maxScore.toFixed(2)),
    hasManualQuestions
  };
}
