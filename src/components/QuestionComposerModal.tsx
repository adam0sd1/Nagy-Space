import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Database,
  Download,
  FileSpreadsheet,
  ImagePlus,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import { toast } from '../core/dom';
import { bankItemToQuestion } from '../lib/assessment-helpers';
import { downloadKahootTemplateXlsx, parseKahootSpreadsheet } from '../lib/kahoot-excel';
import { detectMediaMimeFromUrl, isSafeMediaUrl, processQuestionImageUpload } from '../lib/media-sanitizer';
import { supabase } from '../lib/supabase.js';
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
  type AssessmentQuestion,
  type QuestionBankItemRow,
  type QuestionBankRow,
  type QuestionDifficulty,
  type QuestionOption,
  type QuestionType
} from '../types/assessment';
import { MathEquationHelperBar, RichMathContent } from './RichMathContent';

export type ComposerMode = 'manual' | 'ai' | 'kahoot' | 'bank';

interface QuestionComposerModalProps {
  open: boolean;
  ownerId: string;
  initialMode?: ComposerMode;
  editingQuestion?: AssessmentQuestion | null;
  enableBankImport?: boolean;
  onClose: () => void;
  onAddQuestions: (questions: AssessmentQuestion[]) => Promise<void> | void;
}

const ALL_TYPES = Object.keys(QUESTION_TYPE_LABELS) as QuestionType[];

const SIGMA_AI_ERROR = 'Σ تعذر توليد الأسئلة حالياً. حاول مرة أخرى بعد قليل.';
const ARABIC_TEXT_RE = /[\u0600-\u06FF]/;
const RAW_TECHNICAL_ERROR_RE =
  /unexpected token|failed to fetch|networkerror|load failed|function_invocation|<!doctype|<html|syntaxerror|typeerror/i;

function withSigma(message: string): string {
  const clean = message.trim();
  return clean.startsWith('Σ') ? clean : `Σ ${clean}`;
}

/** Read a response as text first so HTML/plain-text error pages never throw. */
async function readJsonSafely(res: Response): Promise<any | null> {
  try {
    const text = await res.text();
    if (!text.trim()) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  } catch {
    return null;
  }
}

/** Friendly Arabic Σ error for a failed AI request; never surfaces raw text. */
function sigmaAiErrorForStatus(status: number, serverError: unknown): string {
  if (
    typeof serverError === 'string' &&
    ARABIC_TEXT_RE.test(serverError) &&
    !RAW_TECHNICAL_ERROR_RE.test(serverError)
  ) {
    return withSigma(serverError.split('\n')[0]);
  }
  if (status === 429) return 'Σ تم تجاوز حد الاستخدام المؤقت لخدمة الذكاء الاصطناعي. حاول مرة أخرى بعد قليل.';
  if (status === 503) return 'Σ خدمة توليد الأسئلة غير مُهيأة على الخادم حالياً. حاول مرة أخرى لاحقاً.';
  if (status >= 500) return 'Σ خدمة توليد الأسئلة غير متاحة مؤقتاً على الخادم. حاول مرة أخرى بعد قليل.';
  return SIGMA_AI_ERROR;
}

/** Map any thrown value to a friendly Arabic Σ message (no raw fetch/JSON errors). */
function friendlyAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (raw && ARABIC_TEXT_RE.test(raw) && !RAW_TECHNICAL_ERROR_RE.test(raw)) {
    return withSigma(raw.split('\n')[0]);
  }
  return SIGMA_AI_ERROR;
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function defaultOptionsForType(type: QuestionType): QuestionOption[] {
  if (type === 'true_false') {
    return [
      { id: 'opt-1', text: 'صحيح', isCorrect: true },
      { id: 'opt-2', text: 'خطأ', isCorrect: false }
    ];
  }
  return [
    { id: 'opt-1', text: '', isCorrect: true },
    { id: 'opt-2', text: '', isCorrect: false },
    { id: 'opt-3', text: '', isCorrect: false },
    { id: 'opt-4', text: '', isCorrect: false }
  ];
}

export const QuestionComposerModal: React.FC<QuestionComposerModalProps> = ({
  open,
  ownerId,
  initialMode = 'manual',
  editingQuestion = null,
  enableBankImport = false,
  onClose,
  onAddQuestions
}) => {
  const [mode, setMode] = useState<ComposerMode>(initialMode);
  const [submitting, setSubmitting] = useState(false);

  // Manual Form State
  const [qType, setQType] = useState<QuestionType>('mcq_single');
  const [prompt, setPrompt] = useState('');
  const [promptOmml, setPromptOmml] = useState('');
  const [mediaUrl, setMediaUrl] = useState('');
  const [mediaType, setMediaType] = useState<'image/jpeg' | 'image/png' | 'image/svg+xml' | null>(null);
  const [uploadingImg, setUploadingImg] = useState(false);
  const [options, setOptions] = useState<QuestionOption[]>(defaultOptionsForType('mcq_single'));
  const [acceptedAnswersText, setAcceptedAnswersText] = useState('');
  const [essayModelAnswer, setEssayModelAnswer] = useState('');
  const [numericVal, setNumericVal] = useState('0');
  const [numericTol, setNumericTol] = useState('0.05');
  const [numericUnit, setNumericUnit] = useState('');
  const [orderingItems, setOrderingItems] = useState<Array<{ id: string; text: string }>>([
    { id: 'ord-1', text: '' },
    { id: 'ord-2', text: '' },
    { id: 'ord-3', text: '' }
  ]);
  const [matchingPairs, setMatchingPairs] = useState<Array<{ id: string; left: string; right: string }>>([
    { id: 'pair-1', left: '', right: '' },
    { id: 'pair-2', left: '', right: '' },
    { id: 'pair-3', left: '', right: '' }
  ]);
  const [explanation, setExplanation] = useState('');
  const [points, setPoints] = useState('1');
  const [difficulty, setDifficulty] = useState<QuestionDifficulty>('medium');

  // AI Form State
  const [aiTopic, setAiTopic] = useState('');
  const [aiSubject, setAiSubject] = useState('الفيزياء');
  const [aiGrade, setAiGrade] = useState('');
  const [aiLang, setAiLang] = useState<'ar' | 'bilingual' | 'en'>('ar');
  const [aiDifficulty, setAiDifficulty] = useState<'easy' | 'medium' | 'hard' | 'mixed'>('medium');
  const [aiCount, setAiCount] = useState('5');
  const [aiTypes, setAiTypes] = useState<QuestionType[]>(['mcq_single', 'true_false', 'fill_blank', 'numeric']);
  const [aiIncludeMath, setAiIncludeMath] = useState(true);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiGenerated, setAiGenerated] = useState<AssessmentQuestion[]>([]);
  const [aiSelectedIds, setAiSelectedIds] = useState<Set<string>>(new Set());

  // Kahoot Excel State
  const [kahootParsing, setKahootParsing] = useState(false);
  const [kahootQuestions, setKahootQuestions] = useState<AssessmentQuestion[]>([]);
  const [kahootWarnings, setKahootWarnings] = useState<string[]>([]);
  const [kahootSelectedIds, setKahootSelectedIds] = useState<Set<string>>(new Set());

  // Bank Import State
  const [banks, setBanks] = useState<QuestionBankRow[]>([]);
  const [bankItems, setBankItems] = useState<QuestionBankItemRow[]>([]);
  const [selectedBankId, setSelectedBankId] = useState<string>('all');
  const [bankSearch, setBankSearch] = useState('');
  const [bankLoading, setBankLoading] = useState(false);
  const [bankSelectedIds, setBankSelectedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setMode(editingQuestion ? 'manual' : initialMode);
    if (editingQuestion) {
      setQType(editingQuestion.type);
      setPrompt(editingQuestion.prompt || '');
      setPromptOmml(editingQuestion.promptOmml || '');
      setMediaUrl(editingQuestion.mediaUrl || '');
      setMediaType(editingQuestion.mediaType || null);
      setExplanation(editingQuestion.explanation || '');
      setPoints(String(editingQuestion.points || 1));
      setDifficulty(editingQuestion.difficulty || 'medium');

      if (editingQuestion.type === 'mcq_single' || editingQuestion.type === 'mcq_multi' || editingQuestion.type === 'true_false') {
        const opts = Array.isArray(editingQuestion.options) && editingQuestion.options.length
          ? editingQuestion.options
          : defaultOptionsForType(editingQuestion.type);
        setOptions(opts);
      } else if (editingQuestion.type === 'fill_blank' || editingQuestion.type === 'short_answer') {
        const list = Array.isArray(editingQuestion.correctAnswer)
          ? editingQuestion.correctAnswer
          : editingQuestion.correctAnswer
          ? [String(editingQuestion.correctAnswer)]
          : [];
        setAcceptedAnswersText(list.join('\n'));
      } else if (editingQuestion.type === 'essay') {
        setEssayModelAnswer(String(editingQuestion.correctAnswer || ''));
      } else if (editingQuestion.type === 'numeric') {
        const obj = editingQuestion.correctAnswer && typeof editingQuestion.correctAnswer === 'object'
          ? editingQuestion.correctAnswer
          : { value: Number(editingQuestion.correctAnswer) || 0, tolerance: 0.05, unit: '' };
        setNumericVal(String(obj.value ?? 0));
        setNumericTol(String(obj.tolerance ?? 0.05));
        setNumericUnit(String(obj.unit || ''));
      } else if (editingQuestion.type === 'ordering') {
        setOrderingItems(
          editingQuestion.orderingItems?.length
            ? editingQuestion.orderingItems
            : [{ id: 'ord-1', text: '' }, { id: 'ord-2', text: '' }]
        );
      } else if (editingQuestion.type === 'matching') {
        const pairs = editingQuestion.matchingPairs?.length
          ? editingQuestion.matchingPairs
          : Array.isArray(editingQuestion.correctAnswer) && editingQuestion.correctAnswer.length
          ? editingQuestion.correctAnswer
          : [{ id: 'pair-1', left: '', right: '' }, { id: 'pair-2', left: '', right: '' }];
        setMatchingPairs(pairs);
      }
    } else {
      setQType('mcq_single');
      setPrompt('');
      setPromptOmml('');
      setMediaUrl('');
      setMediaType(null);
      setOptions(defaultOptionsForType('mcq_single'));
      setAcceptedAnswersText('');
      setEssayModelAnswer('');
      setNumericVal('0');
      setNumericTol('0.05');
      setNumericUnit('');
      setOrderingItems([{ id: 'ord-1', text: '' }, { id: 'ord-2', text: '' }, { id: 'ord-3', text: '' }]);
      setMatchingPairs([
        { id: 'pair-1', left: '', right: '' },
        { id: 'pair-2', left: '', right: '' },
        { id: 'pair-3', left: '', right: '' }
      ]);
      setExplanation('');
      setPoints('1');
      setDifficulty('medium');
    }
  }, [editingQuestion, initialMode, open]);

  useEffect(() => {
    if (!open || !enableBankImport || mode !== 'bank' || !supabase) return;
    let active = true;
    setBankLoading(true);
    void Promise.all([
      supabase.from('question_banks').select('*').order('created_at', { ascending: false }),
      supabase.from('question_bank_items').select('*').order('order_index', { ascending: true })
    ]).then(([bRes, iRes]) => {
      if (!active) return;
      setBankLoading(false);
      if (bRes.data) setBanks(bRes.data as QuestionBankRow[]);
      if (iRes.data) setBankItems(iRes.data as QuestionBankItemRow[]);
    });
    return () => {
      active = false;
    };
  }, [enableBankImport, mode, open]);

  const filteredBankItems = useMemo(() => {
    const q = bankSearch.trim().toLowerCase();
    return bankItems.filter((item) => {
      if (selectedBankId !== 'all' && item.bank_id !== selectedBankId) return false;
      if (q && !item.prompt_text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [bankItems, bankSearch, selectedBankId]);

  if (!open) return null;

  const handleTypeSwitch = (nextType: QuestionType) => {
    setQType(nextType);
    if (nextType === 'true_false') {
      setOptions(defaultOptionsForType('true_false'));
    } else if ((nextType === 'mcq_single' || nextType === 'mcq_multi') && options.length < 2) {
      setOptions(defaultOptionsForType(nextType));
    }
  };

  const handleImageFile = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImg(true);
    try {
      const res = await processQuestionImageUpload(file, ownerId);
      setMediaUrl(res.mediaUrl);
      setMediaType(res.mediaType);
      toast('تم إرفاق الصورة ومعالجتها بنجاح', 'ok');
    } catch (err: any) {
      toast(err?.message || 'تعذر رفع الصورة', 'err');
    } finally {
      setUploadingImg(false);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt && !promptOmml.trim() && !mediaUrl.trim()) {
      toast('أدخل نص السؤال أو معادلة أو صورة أولاً', 'err');
      return;
    }
    const cleanMedia = mediaUrl.trim();
    if (cleanMedia && !isSafeMediaUrl(cleanMedia)) {
      toast('رابط الصورة غير آمن أو غير مدعوم. استخدم رابط HTTPS أو صورة JPEG/PNG/SVG.', 'err');
      return;
    }

    const pts = Math.max(0.5, Math.min(100, Number(points) || 1));
    let built: AssessmentQuestion = {
      id: editingQuestion?.id || makeId('q'),
      type: qType,
      prompt: cleanPrompt,
      promptOmml: promptOmml.trim() || null,
      mediaUrl: cleanMedia || null,
      mediaType: cleanMedia ? mediaType || detectMediaMimeFromUrl(cleanMedia) : null,
      explanation: explanation.trim(),
      points: pts,
      difficulty,
      source: editingQuestion?.source || 'manual'
    };

    if (qType === 'mcq_single' || qType === 'mcq_multi' || qType === 'true_false') {
      const cleanOpts = options
        .map((o, idx) => ({
          ...o,
          id: o.id || `opt-${idx + 1}`,
          text: o.text.trim()
        }))
        .filter((o) => o.text.length > 0 || o.mediaUrl);
      if (cleanOpts.length < 2) {
        toast('أضف خيارين على الأقل للسؤال الاختياري', 'err');
        return;
      }
      if (!cleanOpts.some((o) => o.isCorrect)) {
        toast('حدد إجابة صحيحة واحدة على الأقل', 'err');
        return;
      }
      const correctIds = cleanOpts.filter((o) => o.isCorrect).map((o) => o.id);
      built = {
        ...built,
        options: cleanOpts,
        correctAnswer: qType === 'mcq_multi' ? correctIds : correctIds[0]
      };
    } else if (qType === 'fill_blank' || qType === 'short_answer') {
      const accepted = acceptedAnswersText
        .split(/\r?\n|,|،/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (!accepted.length) {
        toast('أضف إجابة نموذجية واحدة على الأقل للتصحيح التلقائي', 'err');
        return;
      }
      built = { ...built, options: [], correctAnswer: accepted };
    } else if (qType === 'essay') {
      built = { ...built, options: [], correctAnswer: essayModelAnswer.trim() };
    } else if (qType === 'numeric') {
      const v = Number(numericVal);
      if (!Number.isFinite(v)) {
        toast('أدخل قيمة رقمية صحيحة للإجابة', 'err');
        return;
      }
      built = {
        ...built,
        options: [],
        correctAnswer: {
          value: v,
          tolerance: Math.abs(Number(numericTol)) || 0.01,
          unit: numericUnit.trim()
        }
      };
    } else if (qType === 'ordering') {
      const cleanOrd = orderingItems
        .map((item, idx) => ({ id: item.id || `ord-${idx + 1}`, text: item.text.trim() }))
        .filter((item) => item.text.length > 0);
      if (cleanOrd.length < 2) {
        toast('أضف عنصرين على الأقل للترتيب', 'err');
        return;
      }
      built = {
        ...built,
        options: [],
        orderingItems: cleanOrd,
        correctAnswer: cleanOrd.map((x) => x.id)
      };
    } else if (qType === 'matching') {
      const cleanPairs = matchingPairs
        .map((p, idx) => ({
          id: p.id || `pair-${idx + 1}`,
          left: p.left.trim(),
          right: p.right.trim()
        }))
        .filter((p) => p.left && p.right);
      if (cleanPairs.length < 2) {
        toast('أضف زوجين متطابقين على الأقل', 'err');
        return;
      }
      built = {
        ...built,
        options: [],
        matchingPairs: cleanPairs,
        correctAnswer: cleanPairs
      };
    }

    setSubmitting(true);
    try {
      await onAddQuestions([built]);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const handleGenerateAi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiTopic.trim()) {
      toast('اكتب موضوع الدرس أو الصق المحتوى العلمي أولاً', 'err');
      return;
    }
    setAiLoading(true);
    setAiGenerated([]);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      try {
        const { data } = supabase ? await supabase.auth.getSession() : { data: null };
        if (data?.session?.access_token) {
          headers.Authorization = `Bearer ${data.session.access_token}`;
        }
      } catch { /* anonymous: platform fallback only */ }
      const res = await fetch('/api/gemini/generate-questions', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          topic: aiTopic.trim(),
          subject: aiSubject.trim() || 'عام',
          gradeLevel: aiGrade.trim(),
          language: aiLang,
          difficulty: aiDifficulty,
          count: Number(aiCount) || 5,
          questionTypes: aiTypes.length ? aiTypes : ['mcq_single'],
          includeMathLatex: aiIncludeMath
        })
      });
      const json = await readJsonSafely(res);
      if (!res.ok || !json) {
        throw new Error(sigmaAiErrorForStatus(res.status, json?.error));
      }
      const list = Array.isArray(json?.questions) ? (json.questions as AssessmentQuestion[]) : [];
      if (!list.length) {
        throw new Error('Σ لم يُرجع الذكاء الاصطناعي أي أسئلة صالحة. جرّب صياغة الموضوع بشكل أوضح.');
      }
      setAiGenerated(list);
      setAiSelectedIds(new Set(list.map((q) => q.id)));
      toast(`تم توليد ${list.length} سؤالاً بنجاح — راجعها واضغط اعتماد`, 'ok');
    } catch (err: unknown) {
      toast(friendlyAiError(err), 'err');
    } finally {
      setAiLoading(false);
    }
  };

  const handleUploadKahoot = async (file: File | undefined) => {
    if (!file) return;
    setKahootParsing(true);
    setKahootWarnings([]);
    try {
      const res = await parseKahootSpreadsheet(file);
      setKahootQuestions(res.questions);
      setKahootWarnings(res.warnings);
      setKahootSelectedIds(new Set(res.questions.map((q) => q.id)));
      toast(`تم تحليل ${res.questions.length} سؤالاً من ملف كاهوت`, 'ok');
    } catch (err: any) {
      toast(err?.message || 'تعذر قراءة ملف إكسل كاهوت', 'err');
    } finally {
      setKahootParsing(false);
    }
  };

  const handleConfirmImport = async (items: AssessmentQuestion[]) => {
    if (!items.length) {
      toast('اختر سؤالاً واحداً على الأقل للإضافة', 'err');
      return;
    }
    setSubmitting(true);
    try {
      await onAddQuestions(items);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0A1226] shadow-2xl">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div>
            <h3 className="text-base font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              {editingQuestion ? 'تعديل السؤال' : 'إضافة أسئلة (يدوي · ذكاء اصطناعي · إكسل كاهوت)'}
            </h3>
            <p className="text-xs text-[#A8B6D8]">
              يدعم الاختيار من متعدد، أكمل، المقالي، التوصيل، الترتيب، المسائل العددية، صور JPEG/PNG/SVG، ومعادلات LaTeX و Word OMML.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Switcher */}
        {!editingQuestion && (
          <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/[0.08] bg-[#050A18] px-5 py-2.5">
            {(
              [
                { id: 'manual', label: 'إنشاء يدوي', icon: Plus },
                { id: 'ai', label: 'توليد بالذكاء الاصطناعي', icon: Sparkles },
                { id: 'kahoot', label: 'استيراد إكسل كاهوت', icon: FileSpreadsheet },
                ...(enableBankImport ? [{ id: 'bank' as const, label: 'استيراد من بنوك الأسئلة', icon: Database }] : [])
              ] as Array<{ id: ComposerMode; label: string; icon: React.ComponentType<any> }>
            ).map((t) => {
              const Icon = t.icon;
              const on = mode === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setMode(t.id)}
                  className={`inline-flex h-9 items-center gap-2 rounded-xl px-3.5 text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                    on ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:bg-[#0A1226] hover:text-[#F4F7FF]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {mode === 'manual' && (
            <form id="manual-q-form" onSubmit={handleSaveManual} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">نوع السؤال</label>
                  <select
                    value={qType}
                    onChange={(e) => handleTypeSwitch(e.target.value as QuestionType)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    {ALL_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {QUESTION_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الدرجة</label>
                  <input
                    type="number"
                    min={0.5}
                    max={100}
                    step="0.5"
                    dir="ltr"
                    value={points}
                    onChange={(e) => setPoints(e.target.value)}
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">الصعوبة</label>
                  <select
                    value={difficulty}
                    onChange={(e) => setDifficulty(e.target.value as QuestionDifficulty)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  >
                    {(['easy', 'medium', 'hard'] as QuestionDifficulty[]).map((d) => (
                      <option key={d} value={d}>
                        {DIFFICULTY_LABELS[d]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Prompt + Math/OMML Helper */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[#A8B6D8]">
                  نص السؤال (يدعم معادلات LaTeX بين <code dir="ltr">$...$</code> أو <code dir="ltr">$$...$$</code> أو وسوم Word OMML)
                </label>
                <MathEquationHelperBar
                  ommlValue={promptOmml}
                  onChangeOmml={setPromptOmml}
                  onInsertLatex={(snip) => setPrompt((prev) => (prev ? `${prev} ${snip}` : snip))}
                />
                <textarea
                  rows={3}
                  dir="auto"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="مثال: احسب تسارع جسم كتلته $m = 4\\text{ kg}$ تؤثر عليه قوة محصلة $F = 20\\text{ N}$..."
                  className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              {/* Image Upload / URL (JPEG, PNG, SVG) */}
              <div className="rounded-xl border border-white/10 bg-[#050A18] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#F4F7FF]">
                    <ImagePlus className="h-4 w-4 text-[#34D399]" />
                    <span>إرفاق صورة أو رسم توضيحي (JPEG / PNG / SVG)</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#34D399]/40 bg-[#34D399]/15 px-3 text-xs font-bold text-[#34D399] hover:bg-[#34D399]/25 cursor-pointer">
                      {uploadingImg ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                      <span>{uploadingImg ? 'جارٍ الرفع…' : 'رفع JPEG / PNG / SVG'}</span>
                      <input
                        type="file"
                        accept=".jpg,.jpeg,.png,.svg,image/jpeg,image/png,image/svg+xml"
                        className="hidden"
                        onChange={(e) => void handleImageFile(e.target.files?.[0])}
                      />
                    </label>
                    {mediaUrl && (
                      <button
                        type="button"
                        onClick={() => {
                          setMediaUrl('');
                          setMediaType(null);
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FB7185]/30 bg-[#FB7185]/10 px-2.5 text-xs text-[#FB7185] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>إزالة</span>
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="url"
                  dir="ltr"
                  value={mediaUrl}
                  onChange={(e) => {
                    setMediaUrl(e.target.value);
                    setMediaType(detectMediaMimeFromUrl(e.target.value));
                  }}
                  placeholder="أو الصق رابط صورة مباشر (https://...)"
                  className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none"
                />
              </div>

              {/* Live Preview */}
              {(prompt.trim() || promptOmml.trim() || mediaUrl.trim()) && (
                <div className="rounded-xl border border-[#2E7CF6]/25 bg-[#050A18] p-3.5 space-y-1">
                  <div className="text-[12px] font-bold text-[#2E7CF6]">معاينة العرض للطالب (KaTeX + OMML + الصورة):</div>
                  <RichMathContent text={prompt} omml={promptOmml} mediaUrl={mediaUrl} className="text-sm text-[#F4F7FF]" />
                </div>
              )}

              {/* Answer Configuration */}
              {(qType === 'mcq_single' || qType === 'mcq_multi' || qType === 'true_false') && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#F4F7FF]">
                      الخيارات ({qType === 'mcq_multi' ? 'حدد كل الإجابات الصحيحة' : 'حدد الإجابة الصحيحة'})
                    </label>
                    {qType !== 'true_false' && (
                      <button
                        type="button"
                        onClick={() =>
                          setOptions((prev) => [
                            ...prev,
                            { id: `opt-${prev.length + 1}-${Date.now().toString(36)}`, text: '', isCorrect: false }
                          ])
                        }
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs font-semibold text-[#2E7CF6] cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>إضافة خيار</span>
                      </button>
                    )}
                  </div>

                  <div className="space-y-2">
                    {options.map((opt, idx) => (
                      <div key={opt.id} className="flex items-center gap-2 rounded-xl border border-white/10 bg-[#050A18] p-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (qType === 'mcq_multi') {
                              setOptions((prev) =>
                                prev.map((o) => (o.id === opt.id ? { ...o, isCorrect: !o.isCorrect } : o))
                              );
                            } else {
                              setOptions((prev) =>
                                prev.map((o) => ({ ...o, isCorrect: o.id === opt.id }))
                              );
                            }
                          }}
                          className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border text-xs font-bold cursor-pointer ${
                            opt.isCorrect
                              ? 'border-[#34D399] bg-[#34D399]/20 text-[#34D399]'
                              : 'border-white/15 bg-[#0A1226] text-[#A8B6D8]'
                          }`}
                          title="تعيين كإجابة صحيحة"
                        >
                          <Check className="h-4 w-4" />
                        </button>
                        <input
                          type="text"
                          dir="auto"
                          disabled={qType === 'true_false'}
                          value={opt.text}
                          onChange={(e) =>
                            setOptions((prev) =>
                              prev.map((o) => (o.id === opt.id ? { ...o, text: e.target.value } : o))
                            )
                          }
                          placeholder={`الخيار ${idx + 1} (يدعم $LaTeX$)`}
                          className="h-9 flex-1 rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none disabled:opacity-80"
                        />
                        {qType !== 'true_false' && options.length > 2 && (
                          <button
                            type="button"
                            onClick={() => setOptions((prev) => prev.filter((o) => o.id !== opt.id))}
                            className="grid h-8 w-8 place-items-center rounded-lg text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(qType === 'fill_blank' || qType === 'short_answer') && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#F4F7FF]">
                    الإجابات الصحيحة المقبولة (اكتب كل صيغة مقبولة في سطر منفصل للتصحيح التلقائي)
                  </label>
                  <textarea
                    rows={3}
                    dir="auto"
                    value={acceptedAnswersText}
                    onChange={(e) => setAcceptedAnswersText(e.target.value)}
                    placeholder={'مثال:\nالنيوتن\nنيوتن\nN'}
                    className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>
              )}

              {qType === 'essay' && (
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-[#F4F7FF]">
                    نموذج الإجابة / معايير التصحيح (اختياري — يُعرض للطالب بعد التصحيح أو للاسترشاد)
                  </label>
                  <textarea
                    rows={3}
                    dir="auto"
                    value={essayModelAnswer}
                    onChange={(e) => setEssayModelAnswer(e.target.value)}
                    placeholder="اكتب الخطوات النموذجية للحل..."
                    className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none"
                  />
                </div>
              )}

              {qType === 'numeric' && (
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">القيمة الرقمية الصحيحة</label>
                    <input
                      type="number"
                      step="any"
                      dir="ltr"
                      value={numericVal}
                      onChange={(e) => setNumericVal(e.target.value)}
                      className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">هامش الخطأ المقبول (±)</label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      dir="ltr"
                      value={numericTol}
                      onChange={(e) => setNumericTol(e.target.value)}
                      className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                    />
                  </div>
                  <div>
                    <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">وحدة القياس (اختياري)</label>
                    <input
                      type="text"
                      dir="auto"
                      value={numericUnit}
                      onChange={(e) => setNumericUnit(e.target.value)}
                      placeholder="مثال: m/s² أو N"
                      className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                    />
                  </div>
                </div>
              )}

              {qType === 'ordering' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#F4F7FF]">العناصر بالترتيب الصحيح (من الأول للأخير)</label>
                    <button
                      type="button"
                      onClick={() =>
                        setOrderingItems((prev) => [...prev, { id: `ord-${prev.length + 1}-${Date.now().toString(36)}`, text: '' }])
                      }
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs text-[#2E7CF6] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>إضافة خطوة</span>
                    </button>
                  </div>
                  {orderingItems.map((it, idx) => (
                    <div key={it.id} className="flex items-center gap-2">
                      <span className="w-6 text-center font-mono text-xs text-[#2E7CF6] nb-tabular">{idx + 1}.</span>
                      <input
                        type="text"
                        dir="auto"
                        value={it.text}
                        onChange={(e) =>
                          setOrderingItems((prev) => prev.map((x) => (x.id === it.id ? { ...x, text: e.target.value } : x)))
                        }
                        placeholder={`العنصر ${idx + 1}`}
                        className="h-9 flex-1 rounded-lg border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                      />
                      {orderingItems.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setOrderingItems((prev) => prev.filter((x) => x.id !== it.id))}
                          className="text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {qType === 'matching' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#F4F7FF]">أزواج التوصيل الصحيحة (العمود الأيمن ↔ العمود الأيسر)</label>
                    <button
                      type="button"
                      onClick={() =>
                        setMatchingPairs((prev) => [
                          ...prev,
                          { id: `pair-${prev.length + 1}-${Date.now().toString(36)}`, left: '', right: '' }
                        ])
                      }
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#050A18] px-2.5 text-xs text-[#2E7CF6] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>إضافة زوج</span>
                    </button>
                  </div>
                  {matchingPairs.map((pair, idx) => (
                    <div key={pair.id} className="grid gap-2 sm:grid-cols-11 items-center">
                      <input
                        type="text"
                        dir="auto"
                        value={pair.left}
                        onChange={(e) =>
                          setMatchingPairs((prev) =>
                            prev.map((x) => (x.id === pair.id ? { ...x, left: e.target.value } : x))
                          )
                        }
                        placeholder={`العنصر ${idx + 1}`}
                        className="sm:col-span-5 h-9 rounded-lg border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                      />
                      <span className="text-center text-xs text-[#A8B6D8]">↔</span>
                      <input
                        type="text"
                        dir="auto"
                        value={pair.right}
                        onChange={(e) =>
                          setMatchingPairs((prev) =>
                            prev.map((x) => (x.id === pair.id ? { ...x, right: e.target.value } : x))
                          )
                        }
                        placeholder={`المقابل الصحيح ${idx + 1}`}
                        className="sm:col-span-4 h-9 rounded-lg border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                      />
                      {matchingPairs.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setMatchingPairs((prev) => prev.filter((x) => x.id !== pair.id))}
                          className="text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer justify-self-center"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div>
                <label className="mb-1.5 block text-xs font-semibold text-[#A8B6D8]">تفسير الإجابة (اختياري — يظهر للطالب بعد التسليم)</label>
                <input
                  type="text"
                  dir="auto"
                  value={explanation}
                  onChange={(e) => setExplanation(e.target.value)}
                  placeholder="مثال: بتطبيق قانون نيوتن الثاني $a = \\frac{F}{m} = \\frac{20}{4} = 5\\text{ m/s}^2$"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
            </form>
          )}

          {mode === 'ai' && (
            <div className="space-y-4">
              <form onSubmit={handleGenerateAi} className="space-y-3 rounded-xl border border-white/10 bg-[#050A18] p-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">المادة</label>
                    <input
                      type="text"
                      value={aiSubject}
                      onChange={(e) => setAiSubject(e.target.value)}
                      placeholder="الفيزياء / الرياضيات…"
                      className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">الصف / المرحلة</label>
                    <input
                      type="text"
                      value={aiGrade}
                      onChange={(e) => setAiGrade(e.target.value)}
                      placeholder="الثالث الثانوي…"
                      className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-3 text-xs text-[#F4F7FF]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">اللغة</label>
                    <select
                      value={aiLang}
                      onChange={(e) => setAiLang(e.target.value as any)}
                      className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-2.5 text-xs text-[#F4F7FF]"
                    >
                      <option value="ar">عربي</option>
                      <option value="bilingual">عربي برموز علمية</option>
                      <option value="en">English</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">الصعوبة</label>
                      <select
                        value={aiDifficulty}
                        onChange={(e) => setAiDifficulty(e.target.value as any)}
                        className="h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-2 text-xs text-[#F4F7FF]"
                      >
                        <option value="easy">سهل</option>
                        <option value="medium">متوسط</option>
                        <option value="hard">متقدم</option>
                        <option value="mixed">متنوع</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">العدد</label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        dir="ltr"
                        value={aiCount}
                        onChange={(e) => setAiCount(e.target.value)}
                        className="nb-tabular h-9 w-full rounded-lg border border-white/10 bg-[#0A1226] px-2 text-xs text-[#F4F7FF]"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">أنواع الأسئلة المطلوبة</label>
                  <div className="flex flex-wrap gap-1.5">
                    {ALL_TYPES.map((t) => {
                      const on = aiTypes.includes(t);
                      return (
                        <button
                          key={t}
                          type="button"
                          onClick={() =>
                            setAiTypes((prev) =>
                              prev.includes(t) ? (prev.length > 1 ? prev.filter((x) => x !== t) : prev) : [...prev, t]
                            )
                          }
                          className={`rounded-lg border px-2.5 py-1 text-[12px] font-semibold cursor-pointer ${
                            on
                              ? 'border-[#2E7CF6] bg-[#2E7CF6]/15 text-[#2E7CF6]'
                              : 'border-white/10 bg-[#0A1226] text-[#A8B6D8]'
                          }`}
                        >
                          {QUESTION_TYPE_LABELS[t]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">
                    موضوع الدرس أو الصق نصاً علمياً لتوليد الأسئلة منه
                  </label>
                  <textarea
                    rows={3}
                    value={aiTopic}
                    onChange={(e) => setAiTopic(e.target.value)}
                    placeholder="مثال: قوانين نيوتن للحركة، حساب القوة المحصلة والتسارع والاحتكاك..."
                    className="w-full rounded-xl border border-white/10 bg-[#0A1226] p-3 text-xs text-[#F4F7FF]"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-[#C9D6F5] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={aiIncludeMath}
                      onChange={(e) => setAiIncludeMath(e.target.checked)}
                      className="accent-[#2E7CF6]"
                    />
                    <span>تضمين معادلات فيزيائية ورياضية بصيغة LaTeX تلقائياً</span>
                  </label>

                  <button
                    type="submit"
                    disabled={aiLoading}
                    className="inline-flex h-9 items-center gap-2 rounded-xl bg-[#2E7CF6] px-4 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
                  >
                    {aiLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                    <span>{aiLoading ? 'جارٍ التوليد…' : 'توليد الأسئلة بالذكاء الاصطناعي'}</span>
                  </button>
                </div>
              </form>

              {aiGenerated.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#34D399] nb-tabular">
                      الأسئلة المُولّدة ({aiSelectedIds.size} محدد من {aiGenerated.length})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void handleConfirmImport(aiGenerated.filter((q) => aiSelectedIds.has(q.id)))
                      }
                      disabled={submitting || aiSelectedIds.size === 0}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-4 text-xs font-bold text-[#06231A] cursor-pointer disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>اعتماد وإضافة الأسئلة المحددة ({aiSelectedIds.size})</span>
                    </button>
                  </div>
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {aiGenerated.map((q, idx) => {
                      const checked = aiSelectedIds.has(q.id);
                      return (
                        <div
                          key={q.id}
                          onClick={() =>
                            setAiSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(q.id)) next.delete(q.id);
                              else next.add(q.id);
                              return next;
                            })
                          }
                          className={`rounded-xl border p-3 text-xs cursor-pointer transition-colors ${
                            checked ? 'border-[#34D399]/50 bg-[#34D399]/8' : 'border-white/10 bg-[#050A18] opacity-70'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-1.5">
                            <span className="font-bold text-[#2E7CF6]">
                              {idx + 1}. {QUESTION_TYPE_LABELS[q.type]}
                            </span>
                            <span className="text-[#FBBF24] nb-tabular">{q.points} درجة</span>
                          </div>
                          <RichMathContent text={q.prompt} className="text-[#F4F7FF]" />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'kahoot' && (
            <div className="space-y-4">
              <div className="rounded-xl border border-white/10 bg-[#050A18] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-sm font-bold text-[#F4F7FF]">استيراد الأسئلة من ملف إكسل بتنسيق كاهوت (Kahoot)</h4>
                    <p className="mt-0.5 text-xs text-[#A8B6D8]">
                      يدعم قالب كاهوت الرسمي (Question, Answer 1..4, Time limit, Correct answer(s)) مع إمكانية كتابة معادلات LaTeX داخل الخلايا.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => downloadKahootTemplateXlsx()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-bold text-[#2E7CF6] hover:bg-[#2E7CF6]/20 cursor-pointer whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>تحميل قالب كاهوت (.xlsx)</span>
                  </button>
                </div>

                <label className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-white/20 bg-[#0A1226] p-6 text-center hover:border-[#34D399]/60 cursor-pointer">
                  {kahootParsing ? (
                    <Loader2 className="h-7 w-7 animate-spin text-[#34D399]" />
                  ) : (
                    <FileSpreadsheet className="h-7 w-7 text-[#34D399]" />
                  )}
                  <span className="text-xs font-bold text-[#F4F7FF]">
                    {kahootParsing ? 'جارٍ قراءة ملف الإكسل…' : 'اضغط لاختيار ملف إكسل كاهوت (.xlsx / .xls / .csv)'}
                  </span>
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => void handleUploadKahoot(e.target.files?.[0])}
                  />
                </label>

                {kahootWarnings.length > 0 && (
                  <div className="rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 p-3 text-xs text-[#FBBF24] space-y-1">
                    {kahootWarnings.map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}
              </div>

              {kahootQuestions.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#34D399] nb-tabular">
                      تم استخراج {kahootQuestions.length} سؤالاً ({kahootSelectedIds.size} محدد)
                    </span>
                    <button
                      type="button"
                      disabled={submitting || kahootSelectedIds.size === 0}
                      onClick={() =>
                        void handleConfirmImport(kahootQuestions.filter((q) => kahootSelectedIds.has(q.id)))
                      }
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-4 text-xs font-bold text-[#06231A] cursor-pointer disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>استيراد الأسئلة المحددة ({kahootSelectedIds.size})</span>
                    </button>
                  </div>
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {kahootQuestions.map((q, idx) => {
                      const checked = kahootSelectedIds.has(q.id);
                      return (
                        <div
                          key={q.id}
                          onClick={() =>
                            setKahootSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(q.id)) next.delete(q.id);
                              else next.add(q.id);
                              return next;
                            })
                          }
                          className={`rounded-xl border p-3 text-xs cursor-pointer ${
                            checked ? 'border-[#34D399]/50 bg-[#34D399]/8' : 'border-white/10 bg-[#050A18] opacity-70'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-1">
                            <span className="font-bold text-[#2E7CF6]">
                              {idx + 1}. {QUESTION_TYPE_LABELS[q.type]}
                            </span>
                            <span className="text-[#A8B6D8] nb-tabular">{q.timeLimitSec} ث</span>
                          </div>
                          <RichMathContent text={q.prompt} className="text-[#F4F7FF]" />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {mode === 'bank' && enableBankImport && (
            <div className="space-y-3">
              <div className="grid gap-2.5 sm:grid-cols-2">
                <select
                  value={selectedBankId}
                  onChange={(e) => setSelectedBankId(e.target.value)}
                  className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                >
                  <option value="all">كل بنوك الأسئلة المتاحة ({banks.length})</option>
                  {banks.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title} {b.subject ? `(${b.subject})` : ''}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={bankSearch}
                  onChange={(e) => setBankSearch(e.target.value)}
                  placeholder="ابحث داخل أسئلة البنوك…"
                  className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>

              {bankLoading ? (
                <div className="py-8 text-center text-xs text-[#A8B6D8]">جارٍ تحميل بنوك الأسئلة…</div>
              ) : filteredBankItems.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18] p-8 text-center text-xs text-[#A8B6D8]">
                  لا توجد أسئلة في البنوك المختارة بعد. أضف أسئلة أولاً من تبويب «بنوك الأسئلة».
                </div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {filteredBankItems.map((item) => {
                    const on = bankSelectedIds.has(item.id);
                    return (
                      <div
                        key={item.id}
                        onClick={() =>
                          setBankSelectedIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(item.id)) next.delete(item.id);
                            else next.add(item.id);
                            return next;
                          })
                        }
                        className={`rounded-xl border p-3 text-xs cursor-pointer ${
                          on ? 'border-[#2E7CF6] bg-[#2E7CF6]/10' : 'border-white/10 bg-[#050A18]'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span className="font-bold text-[#2E7CF6]">
                            {QUESTION_TYPE_LABELS[item.question_type]}
                          </span>
                          <span className="text-[#FBBF24] nb-tabular">{item.points} درجة</span>
                        </div>
                        <RichMathContent
                          text={item.prompt_text}
                          omml={item.prompt_omml}
                          mediaUrl={item.media_url}
                          className="text-[#F4F7FF]"
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-white/[0.08] bg-[#050A18] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-white/10 bg-[#0A1226] px-4 text-xs font-semibold text-[#C9D6F5] hover:text-white cursor-pointer"
          >
            إلغاء
          </button>

          {mode === 'manual' && (
            <button
              type="submit"
              form="manual-q-form"
              disabled={submitting}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
            >
              <Check className="h-4 w-4" />
              <span>{submitting ? 'جارٍ الحفظ…' : editingQuestion ? 'حفظ التعديلات' : 'إضافة السؤال'}</span>
            </button>
          )}

          {mode === 'bank' && enableBankImport && (
            <button
              type="button"
              disabled={submitting || bankSelectedIds.size === 0}
              onClick={() => {
                const selected = bankItems
                  .filter((i) => bankSelectedIds.has(i.id))
                  .map((i) => ({ ...bankItemToQuestion(i), id: makeId('qb') }));
                void handleConfirmImport(selected);
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] hover:brightness-110 disabled:opacity-50 cursor-pointer"
            >
              <Check className="h-4 w-4" />
              <span>استيراد المحدد ({bankSelectedIds.size})</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
