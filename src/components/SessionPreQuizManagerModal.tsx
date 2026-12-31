import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  Database,
  Edit3,
  FileSpreadsheet,
  Plus,
  Sparkles,
  Trash2,
  Users,
  X,
  XCircle
} from 'lucide-react';
import { toast } from '../core/dom';
import { formatArDateTime } from '../features/reports-export';
import { isMissingAssessmentTablesError } from '../lib/assessment-helpers';
import { supabase } from '../lib/supabase.js';
import {
  QUESTION_TYPE_LABELS,
  type AssessmentQuestion,
  type SessionQuizAttemptRow,
  type SessionQuizRow
} from '../types/assessment';
import type { ProfileRow, SessionRow } from '../types/classroom';
import { AssessmentMigrationNotice } from './QuestionBanksManager';
import { QuestionComposerModal, type ComposerMode } from './QuestionComposerModal';
import { RichMathContent } from './RichMathContent';

interface SessionPreQuizManagerModalProps {
  session: SessionRow | null;
  currentUserId: string;
  onClose: () => void;
  onSaved?: () => void;
}

export const SessionPreQuizManagerModal: React.FC<SessionPreQuizManagerModalProps> = ({
  session,
  currentUserId,
  onClose,
  onSaved
}) => {
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [existingQuizId, setExistingQuizId] = useState<string | null>(null);
  const [title, setTitle] = useState('اختبار الدخول المصغر للحصة');
  const [description, setDescription] = useState('');
  const [isEnabled, setIsEnabled] = useState(true);
  const [requirePass, setRequirePass] = useState(false);
  const [passScorePercent, setPassScorePercent] = useState('50');
  const [timeLimitSec, setTimeLimitSec] = useState('0');
  const [questions, setQuestions] = useState<AssessmentQuestion[]>([]);
  const [attempts, setAttempts] = useState<SessionQuizAttemptRow[]>([]);
  const [profilesById, setProfilesById] = useState<Map<string, ProfileRow>>(new Map());
  const [saving, setSaving] = useState(false);

  const [activeView, setActiveView] = useState<'setup' | 'attempts'>('setup');
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>('manual');
  const [editingIdx, setEditingIdx] = useState<number | null>(null);

  const loadQuiz = useCallback(async () => {
    if (!supabase || !session) return;
    setLoading(true);
    try {
      const [qRes, aRes] = await Promise.all([
        supabase.from('session_quizzes').select('*').eq('session_id', session.id).maybeSingle(),
        supabase
          .from('session_quiz_attempts')
          .select('*')
          .eq('session_id', session.id)
          .order('submitted_at', { ascending: false })
      ]);

      if (isMissingAssessmentTablesError(qRes.error) || isMissingAssessmentTablesError(aRes.error)) {
        setSchemaMissing(true);
        return;
      }
      if (qRes.error) throw qRes.error;
      if (aRes.error) throw aRes.error;

      setSchemaMissing(false);
      const qRow = qRes.data as SessionQuizRow | null;
      if (qRow) {
        setExistingQuizId(qRow.id);
        setTitle(qRow.title || 'اختبار الدخول المصغر للحصة');
        setDescription(qRow.description || '');
        setIsEnabled(Boolean(qRow.is_enabled));
        setRequirePass(Boolean(qRow.require_pass));
        setPassScorePercent(String(qRow.pass_score_percent ?? 50));
        setTimeLimitSec(String(qRow.time_limit_sec ?? 0));
        setQuestions(Array.isArray(qRow.questions_json) ? qRow.questions_json : []);
      } else {
        setExistingQuizId(null);
        setTitle(`اختبار دخول: ${session.title}`);
        setDescription('');
        setIsEnabled(true);
        setRequirePass(false);
        setPassScorePercent('50');
        setTimeLimitSec('0');
        setQuestions([]);
      }

      const attList = (aRes.data || []) as SessionQuizAttemptRow[];
      setAttempts(attList);

      const stIds = Array.from(new Set(attList.map((a) => a.student_id).filter(Boolean)));
      if (stIds.length) {
        const { data: profs } = await supabase.from('profiles').select('*').in('id', stIds);
        if (profs) {
          setProfilesById(new Map((profs as ProfileRow[]).map((p) => [p.id, p])));
        }
      }
    } catch (err: any) {
      toast(err?.message || 'تعذر تحميل إعدادات الاختبار المصغر', 'err');
    } finally {
      setLoading(false);
    }
  }, [session]);

  useEffect(() => {
    if (session) void loadQuiz();
  }, [loadQuiz, session]);

  if (!session) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    if (isEnabled && questions.length === 0) {
      toast('أضف سؤالاً واحداً على الأقل أو قم بتعطيل الاختبار مؤقتاً', 'err');
      return;
    }

    setSaving(true);
    const payload = {
      session_id: session.id,
      teacher_id: session.teacher_id || currentUserId,
      title: title.trim() || 'اختبار الدخول المصغر للحصة',
      description: description.trim(),
      is_enabled: isEnabled,
      require_pass: requirePass,
      pass_score_percent: Math.max(0, Math.min(100, Number(passScorePercent) || 50)),
      time_limit_sec: Math.max(0, Math.min(3600, Number(timeLimitSec) || 0)),
      questions_json: questions
    };

    const res = existingQuizId
      ? await supabase.from('session_quizzes').update(payload).eq('id', existingQuizId)
      : await supabase.from('session_quizzes').insert(payload);

    setSaving(false);
    if (res.error) {
      toast(res.error.message || 'تعذر حفظ الاختبار المصغر للحصة', 'err');
      return;
    }

    toast(
      isEnabled
        ? 'تم تفعيل الاختبار المصغر قبل دخول غرفة الانتظار بنجاح'
        : 'تم حفظ إعدادات الاختبار (معطّل حالياً)',
      'ok'
    );
    onSaved?.();
    onClose();
  };

  return (
    <div dir="rtl" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0A1226] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.08] px-5 py-4">
          <div>
            <h3 className="flex items-center gap-2 text-base font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              <ClipboardCheck className="h-5 w-5 text-[#FBBF24]" />
              <span>اختبار الدخول المصغر قبل غرفة الانتظار — {session.title}</span>
            </h3>
            <p className="text-xs text-[#A8B6D8]">
              يظهر هذا الاختبار للطلاب تلقائياً فور محاولة دخول الحصة وقبل إدراجهم في غرفة الانتظار.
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

        {/* Sub-tabs */}
        <div className="flex items-center gap-2 border-b border-white/[0.08] bg-[#050A18] px-5 py-2.5 text-xs">
          <button
            type="button"
            onClick={() => setActiveView('setup')}
            className={`h-8 rounded-lg px-3.5 font-bold cursor-pointer ${
              activeView === 'setup' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-white'
            }`}
          >
            إعداد الأسئلة ({questions.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveView('attempts')}
            className={`h-8 rounded-lg px-3.5 font-bold cursor-pointer ${
              activeView === 'attempts' ? 'bg-[#2E7CF6] text-[#050A18]' : 'text-[#A8B6D8] hover:text-white'
            }`}
          >
            نتائج محاولات الطلاب ({attempts.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {schemaMissing ? (
            <AssessmentMigrationNotice />
          ) : loading ? (
            <div className="h-40 animate-pulse rounded-xl bg-[#050A18]" />
          ) : activeView === 'attempts' ? (
            attempts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/10 bg-[#050A18] p-8 text-center text-xs text-[#A8B6D8]">
                لم يتقدم أي طالب للاختبار المصغر لهذه الحصة بعد.
              </div>
            ) : (
              <div className="space-y-2">
                {attempts.map((a) => {
                  const st = profilesById.get(a.student_id);
                  return (
                    <div
                      key={a.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050A18] p-3.5 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 font-bold text-[#F4F7FF]">
                          <Users className="h-3.5 w-3.5 text-[#2E7CF6]" />
                          <span>{st?.full_name || 'طالب'}</span>
                        </div>
                        <div className="text-[#A8B6D8] nb-tabular">{formatArDateTime(a.submitted_at)}</div>
                      </div>
                      <div className="flex items-center gap-3 nb-tabular">
                        <span className="font-mono font-bold text-[#F4F7FF]">
                          {a.score} / {a.max_score} ({a.percent}%)
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-lg px-2 py-1 font-bold ${
                            a.passed ? 'bg-[#34D399]/15 text-[#34D399]' : 'bg-[#FB7185]/15 text-[#FB7185]'
                          }`}
                        >
                          {a.passed ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                          <span>{a.passed ? 'اجتاز' : 'لم يجتز'}</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : (
            <form id="pre-quiz-form" onSubmit={handleSave} className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FBBF24]/30 bg-[#FBBF24]/10 px-4 py-3 text-xs">
                <label className="inline-flex items-center gap-2.5 font-bold text-[#FBBF24] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isEnabled}
                    onChange={(e) => setIsEnabled(e.target.checked)}
                    className="accent-[#FBBF24]"
                  />
                  <span>تفعيل الاختبار المصغر إلزامياً قبل دخول غرفة الانتظار</span>
                </label>
                <span className="text-[#C9D6F5] nb-tabular">{questions.length} سؤال مُجهّز</span>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">عنوان الاختبار</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">الوقت الأقصى بالثواني (0 = بدون مؤقت)</label>
                  <input
                    type="number"
                    min={0}
                    max={3600}
                    dir="ltr"
                    value={timeLimitSec}
                    onChange={(e) => setTimeLimitSec(e.target.value)}
                    className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">وصف / تعليمات سريعة قبل البدء</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="مثال: أجب عن هذه الأسئلة التمهيدية لدخول غرفة الانتظار…"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-4 rounded-xl border border-white/[0.08] bg-[#050A18] px-4 py-3 text-xs">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requirePass}
                    onChange={(e) => setRequirePass(e.target.checked)}
                    className="accent-[#34D399]"
                  />
                  <span>اشتراط تحقيق نسبة نجاح محددة قبل الدخول (وإلا يعيد الطالب المحاولة)</span>
                </label>
                {requirePass && (
                  <div className="flex items-center gap-2">
                    <span className="text-[#A8B6D8]">نسبة النجاح (%):</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      dir="ltr"
                      value={passScorePercent}
                      onChange={(e) => setPassScorePercent(e.target.value)}
                      className="nb-tabular h-8 w-20 rounded-lg border border-white/15 bg-[#0A1226] px-2 text-center font-mono text-xs text-[#F4F7FF]"
                    />
                  </div>
                )}
              </div>

              {/* Questions Builder */}
              <div className="rounded-xl border border-white/10 bg-[#050A18] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#F4F7FF]">أسئلة الاختبار المصغر ({questions.length})</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingIdx(null);
                        setComposerMode('manual');
                        setComposerOpen(true);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#2E7CF6] px-3 text-xs font-bold text-[#050A18] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>يدوي</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingIdx(null);
                        setComposerMode('bank');
                        setComposerOpen(true);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-bold text-[#2E7CF6] cursor-pointer"
                    >
                      <Database className="h-3.5 w-3.5" />
                      <span>من بنوك الأسئلة</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingIdx(null);
                        setComposerMode('ai');
                        setComposerOpen(true);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FBBF24]/40 bg-[#FBBF24]/12 px-3 text-xs font-bold text-[#FBBF24] cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>ذكاء اصطناعي</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingIdx(null);
                        setComposerMode('kahoot');
                        setComposerOpen(true);
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#34D399]/40 bg-[#34D399]/12 px-3 text-xs font-bold text-[#34D399] cursor-pointer"
                    >
                      <FileSpreadsheet className="h-3.5 w-3.5" />
                      <span>إكسل كاهوت</span>
                    </button>
                  </div>
                </div>

                {questions.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-[#A8B6D8]">
                    أضف أسئلة من الأزرار بالأعلى (يدوي، ذكاء اصطناعي، كاهوت إكسل، أو من بنوك الأسئلة).
                  </div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {questions.map((q, idx) => (
                      <div
                        key={q.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0A1226] p-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 text-[12px] text-[#A8B6D8]">
                            <span className="font-mono font-bold text-[#2E7CF6] nb-tabular">#{idx + 1}</span>
                            <span>{QUESTION_TYPE_LABELS[q.type]}</span>
                            <span className="text-[#FBBF24] nb-tabular">· {q.points} درجة</span>
                          </div>
                          <RichMathContent text={q.prompt} omml={q.promptOmml} mediaUrl={q.mediaUrl} className="text-[#F4F7FF]" />
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingIdx(idx);
                              setComposerMode('manual');
                              setComposerOpen(true);
                            }}
                            className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-[#C9D6F5] cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                            className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-[#A8B6D8] hover:text-[#FB7185] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </form>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 border-t border-white/[0.08] bg-[#050A18] px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-xl border border-white/10 bg-[#0A1226] px-4 text-xs font-semibold text-[#C9D6F5] cursor-pointer"
          >
            إغلاق
          </button>
          {!schemaMissing && activeView === 'setup' && (
            <button
              type="submit"
              form="pre-quiz-form"
              disabled={saving}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] hover:brightness-110 disabled:opacity-50 cursor-pointer"
            >
              <Check className="h-4 w-4" />
              <span>{saving ? 'جارٍ الحفظ…' : 'حفظ إعدادات الاختبار'}</span>
            </button>
          )}
        </div>
      </div>

      <QuestionComposerModal
        open={composerOpen}
        ownerId={currentUserId}
        initialMode={composerMode}
        editingQuestion={editingIdx !== null ? questions[editingIdx] : null}
        enableBankImport
        onClose={() => {
          setComposerOpen(false);
          setEditingIdx(null);
        }}
        onAddQuestions={(incoming) => {
          if (editingIdx !== null && incoming.length === 1) {
            setQuestions((prev) => prev.map((q, i) => (i === editingIdx ? incoming[0] : q)));
          } else {
            setQuestions((prev) => [...prev, ...incoming]);
          }
        }}
      />
    </div>
  );
};
