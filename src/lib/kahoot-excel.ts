import * as XLSX from 'xlsx';
import type { AssessmentQuestion, QuestionDifficulty, QuestionType } from '../types/assessment';

function normalizeHeader(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ');
}

function makeId(prefix: string, idx: number): string {
  return `${prefix}-${Date.now().toString(36)}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

function parseQuestionType(raw: unknown, answersCount: number, correctTokens: string[]): QuestionType {
  const val = normalizeHeader(raw);
  if (val === 'mcq_multi' || val === 'multi' || val === 'multiple' || val.includes('أكثر من إجابة')) {
    return 'mcq_multi';
  }
  if (val === 'true_false' || val === 'tf' || val.includes('صح') || val.includes('true/false')) {
    return 'true_false';
  }
  if (val === 'fill_blank' || val === 'fill' || val.includes('أكمل')) {
    return 'fill_blank';
  }
  if (val === 'short_answer' || val === 'short' || val.includes('قصيرة')) {
    return 'short_answer';
  }
  if (val === 'essay' || val === 'open' || val.includes('مقالي')) {
    return 'essay';
  }
  if (val === 'numeric' || val.includes('عددي') || val.includes('حسابي')) {
    return 'numeric';
  }
  if (answersCount === 0 && val === '') return 'short_answer';
  if (correctTokens.length > 1) return 'mcq_multi';
  return 'mcq_single';
}

function parseDifficulty(raw: unknown): QuestionDifficulty {
  const val = normalizeHeader(raw);
  if (val === 'easy' || val === 'سهل') return 'easy';
  if (val === 'hard' || val === 'صعب' || val === 'متقدم') return 'hard';
  return 'medium';
}

export interface KahootImportResult {
  questions: AssessmentQuestion[];
  warnings: string[];
}

/**
 * Parses a Kahoot-formatted Excel (.xlsx/.xls/.csv) workbook into Nagy Space AssessmentQuestion[].
 * Supports official Kahoot template columns:
 *   - Question - max 120 characters (or Question / السؤال)
 *   - Answer 1 .. Answer 4 (or Answer 5 / 6)
 *   - Time limit (sec)
 *   - Correct answer(s)  (e.g. "1", "1,3", "2;4", or matching option text)
 * Plus optional extended Nagy Space columns:
 *   - Type / النوع, Points / الدرجة, Difficulty / الصعوبة, Explanation / الشرح, Media URL / رابط الصورة
 */
export async function parseKahootSpreadsheet(file: File): Promise<KahootImportResult> {
  const buffer = await file.arrayBuffer();
  const wb = XLSX.read(buffer, { type: 'array' });
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) {
    throw new Error('ملف الإكسل لا يحتوي على أي أوراق عمل.');
  }

  const sheet = wb.Sheets[firstSheetName];
  const rows = XLSX.utils.sheet_to_json<any[]>(sheet, { header: 1, defval: '' });
  if (!rows.length) {
    throw new Error('ورقة العمل فارغة.');
  }

  // Locate header row (official Kahoot template often puts instructions in rows 1..7)
  let headerRowIdx = -1;
  let colMap: Record<string, number> = {};

  for (let r = 0; r < Math.min(rows.length, 25); r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const normalized = row.map(normalizeHeader);
    const hasQuestionCol = normalized.some(
      (h) => h === 'question' || h.startsWith('question ') || h === 'السؤال' || h === 'نص السؤال'
    );
    const hasAnswerCol = normalized.some(
      (h) => h.startsWith('answer 1') || h === 'answer1' || h === 'الإجابة 1' || h === 'الخيار 1' || h === 'correct answer(s)'
    );

    if (hasQuestionCol && (hasAnswerCol || normalized.length >= 2)) {
      headerRowIdx = r;
      normalized.forEach((h, idx) => {
        if (!h) return;
        if (colMap.question === undefined && (h === 'question' || h.startsWith('question ') || h === 'السؤال' || h === 'نص السؤال')) {
          colMap.question = idx;
        } else if (/^(answer|خيار|الإجابة|اجابة)\s*1\b|^answer1$/.test(h)) colMap.ans1 = idx;
        else if (/^(answer|خيار|الإجابة|اجابة)\s*2\b|^answer2$/.test(h)) colMap.ans2 = idx;
        else if (/^(answer|خيار|الإجابة|اجابة)\s*3\b|^answer3$/.test(h)) colMap.ans3 = idx;
        else if (/^(answer|خيار|الإجابة|اجابة)\s*4\b|^answer4$/.test(h)) colMap.ans4 = idx;
        else if (/^(answer|خيار|الإجابة|اجابة)\s*5\b|^answer5$/.test(h)) colMap.ans5 = idx;
        else if (/^(answer|خيار|الإجابة|اجابة)\s*6\b|^answer6$/.test(h)) colMap.ans6 = idx;
        else if (h.includes('time limit') || h === 'time' || h === 'الوقت' || h.includes('الزمن')) colMap.time = idx;
        else if (h.includes('correct answer') || h === 'correct' || h.includes('الإجابة الصحيحة') || h.includes('الصحيح')) {
          colMap.correct = idx;
        } else if (h === 'type' || h === 'question type' || h === 'النوع' || h === 'نوع السؤال') colMap.type = idx;
        else if (h === 'points' || h === 'score' || h === 'الدرجة' || h === 'النقاط') colMap.points = idx;
        else if (h === 'difficulty' || h === 'الصعوبة') colMap.difficulty = idx;
        else if (h === 'explanation' || h === 'الشرح' || h === 'التفسير') colMap.explanation = idx;
        else if (h === 'media url' || h === 'image' || h === 'image url' || h === 'رابط الصورة') colMap.media = idx;
      });
      break;
    }
  }

  if (headerRowIdx === -1 || colMap.question === undefined) {
    // Fallback positional Kahoot layout: [#, Question, Answer 1, Answer 2, Answer 3, Answer 4, Time, Correct] or [Question, A1..A4, Time, Correct]
    const firstNonEmpty = rows.find((r) => Array.isArray(r) && r.some((c) => String(c || '').trim() !== ''));
    if (!firstNonEmpty) {
      throw new Error('لم يتم العثور على صف العناوين في قالب كاهوت (Question / Answer 1..4 / Correct answer(s)).');
    }
    throw new Error(
      'تعذر التعرف على أعمدة كاهوت. تأكد من وجود الأعمدة: Question و Answer 1..4 و Correct answer(s) أو استخدم قالب كاهوت القابل للتحميل.'
    );
  }

  const questions: AssessmentQuestion[] = [];
  const warnings: string[] = [];

  for (let r = headerRowIdx + 1; r < rows.length; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    const prompt = String(row[colMap.question] ?? '').trim();
    if (!prompt) continue;

    // Skip Kahoot template example instruction subtitles if encountered
    if (/^add question|^max \d+ characters/i.test(prompt)) continue;

    const ansCols = [colMap.ans1, colMap.ans2, colMap.ans3, colMap.ans4, colMap.ans5, colMap.ans6].filter(
      (idx): idx is number => idx !== undefined
    );
    const rawAnswers = ansCols
      .map((cIdx) => String(row[cIdx] ?? '').trim())
      .filter((txt) => txt.length > 0);

    const rawCorrect = colMap.correct !== undefined ? String(row[colMap.correct] ?? '').trim() : '';
    const correctTokens = rawCorrect
      .split(/[,;،|]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const rawType = colMap.type !== undefined ? row[colMap.type] : '';
    const qType = parseQuestionType(rawType, rawAnswers.length, correctTokens);

    const timeVal = colMap.time !== undefined ? Number(row[colMap.time]) : 30;
    const timeLimitSec = Number.isFinite(timeVal) && timeVal > 0 ? Math.min(600, Math.round(timeVal)) : 30;

    const ptsVal = colMap.points !== undefined ? Number(row[colMap.points]) : 1;
    const points = Number.isFinite(ptsVal) && ptsVal > 0 ? Math.min(100, ptsVal) : 1;

    const difficulty = colMap.difficulty !== undefined ? parseDifficulty(row[colMap.difficulty]) : 'medium';
    const explanation = colMap.explanation !== undefined ? String(row[colMap.explanation] ?? '').trim() : '';
    const mediaUrl = colMap.media !== undefined ? String(row[colMap.media] ?? '').trim() : '';

    if (qType === 'mcq_single' || qType === 'mcq_multi' || qType === 'true_false') {
      if (rawAnswers.length < 2) {
        warnings.push(`الصف ${r + 1}: عدد الخيارات أقل من 2، تم تحويل السؤال إلى «إجابة قصيرة».`);
        questions.push({
          id: makeId('kh', r),
          type: 'short_answer',
          prompt,
          options: [],
          correctAnswer: rawCorrect ? [rawCorrect] : [],
          explanation,
          mediaUrl: mediaUrl || null,
          points,
          difficulty,
          timeLimitSec,
          source: 'kahoot_excel'
        });
        continue;
      }

      const correctIndices = new Set<number>();
      for (const tok of correctTokens) {
        const num = Number(tok);
        if (Number.isInteger(num) && num >= 1 && num <= rawAnswers.length) {
          correctIndices.add(num - 1);
        } else {
          const matchedIdx = rawAnswers.findIndex((a) => a.toLowerCase() === tok.toLowerCase());
          if (matchedIdx >= 0) correctIndices.add(matchedIdx);
        }
      }

      if (correctIndices.size === 0) {
        correctIndices.add(0);
        warnings.push(`الصف ${r + 1}: لم تُحدّد إجابة صحيحة واضحة، تم تعيين الخيار الأول افتراضياً للمراجعة.`);
      }

      const options = rawAnswers.map((text, idx) => ({
        id: `opt-${idx + 1}`,
        text,
        isCorrect: correctIndices.has(idx)
      }));

      const correctIds = options.filter((o) => o.isCorrect).map((o) => o.id);
      questions.push({
        id: makeId('kh', r),
        type: qType,
        prompt,
        options,
        correctAnswer: qType === 'mcq_multi' ? correctIds : correctIds[0],
        explanation,
        mediaUrl: mediaUrl || null,
        points,
        difficulty,
        timeLimitSec,
        source: 'kahoot_excel'
      });
    } else if (qType === 'numeric') {
      const val = Number(rawCorrect);
      questions.push({
        id: makeId('kh', r),
        type: 'numeric',
        prompt,
        options: [],
        correctAnswer: { value: Number.isFinite(val) ? val : 0, tolerance: 0.05, unit: '' },
        explanation,
        mediaUrl: mediaUrl || null,
        points,
        difficulty,
        timeLimitSec,
        source: 'kahoot_excel'
      });
    } else if (qType === 'essay') {
      questions.push({
        id: makeId('kh', r),
        type: 'essay',
        prompt,
        options: [],
        correctAnswer: rawCorrect,
        explanation,
        mediaUrl: mediaUrl || null,
        points,
        difficulty,
        timeLimitSec,
        source: 'kahoot_excel'
      });
    } else {
      questions.push({
        id: makeId('kh', r),
        type: qType,
        prompt,
        options: [],
        correctAnswer: correctTokens.length ? correctTokens : rawCorrect ? [rawCorrect] : [],
        explanation,
        mediaUrl: mediaUrl || null,
        points,
        difficulty,
        timeLimitSec,
        source: 'kahoot_excel'
      });
    }
  }

  if (questions.length === 0) {
    throw new Error('لم يتم العثور على أسئلة صالحة داخل ملف كاهوت.');
  }

  return { questions, warnings };
}

/**
 * Generates & downloads a ready-to-use Kahoot Excel (.xlsx) template
 * compatible with official Kahoot spreadsheets plus Nagy Space optional columns.
 */
export function downloadKahootTemplateXlsx(): void {
  const rows = [
    [
      'Question - max 120 characters',
      'Answer 1',
      'Answer 2',
      'Answer 3',
      'Answer 4',
      'Time limit (sec)',
      'Correct answer(s)',
      'Type',
      'Points',
      'Explanation'
    ],
    [
      'ما وحدة قياس القوة في النظام الدولي حسب قانون نيوتن الثاني $F = m \\cdot a$؟',
      'النيوتن (N)',
      'الجول (J)',
      'الواط (W)',
      'الأوم (Ω)',
      30,
      '1',
      'mcq_single',
      2,
      'القوة تُقاس بالنيوتن $1\\text{ N} = 1\\text{ kg}\\cdot\\text{m/s}^2$'
    ],
    [
      'اختر الكميات الفيزيائية المتجهة من الآتي:',
      'السرعة المتجهة',
      'الكتلة',
      'التسارع',
      'درجة الحرارة',
      45,
      '1,3',
      'mcq_multi',
      2,
      'السرعة المتجهة والتسارع لهما مقدار واتجاه.'
    ],
    [
      'تزداد طاقة الحركة طردياً مع _____ السرعة عند ثبات الكتلة.',
      '',
      '',
      '',
      '',
      30,
      'مربع',
      'fill_blank',
      1,
      '$KE = \\frac{1}{2} m v^2$'
    ]
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  ws['!cols'] = [
    { wch: 48 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 16 },
    { wch: 18 },
    { wch: 14 },
    { wch: 10 },
    { wch: 36 }
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Kahoot Quiz');
  XLSX.writeFile(wb, 'nagy-space-kahoot-template.xlsx');
}
