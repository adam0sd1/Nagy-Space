import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  Database,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Plus,
  Sparkles,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { toast } from '../core/dom';
import { formatArDateTime } from '../features/reports-export';
import { isMissingAssessmentTablesError } from '../lib/assessment-helpers';
import { supabase } from '../lib/supabase.js';
import {
  QUESTION_TYPE_LABELS,
  type AssessmentQuestion,
  type AssignmentRow,
  type AssignmentSubmissionRow
} from '../types/assessment';
import type { GroupRow, ProfileRow, SessionRow } from '../types/classroom';
import { InteractiveQuestionRenderer } from './InteractiveQuestionRenderer';
import { AssessmentMigrationNotice } from './QuestionBanksManager';
import { QuestionComposerModal, type ComposerMode } from './QuestionComposerModal';
import { RichMathContent } from './RichMathContent';

interface AssignmentsManagerProps {
  isAdmin: boolean;
  currentUserId: string;
  groups: GroupRow[];
  sessions: SessionRow[];
  teachers?: ProfileRow[];
  students?: ProfileRow[];
}

export const AssignmentsManager: React.FC<AssignmentsManagerProps> = ({
  isAdmin,
  currentUserId,
  groups,
  sessions,
  teachers = [],
  students = []
}) => {
  const [loading, setLoading] = useState(true);
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [assignments, setAssignments] = useState<AssignmentRow[]>([]);
  const [submissions, setSubmissions] = useState<AssignmentSubmissionRow[]>([]);
  const [studentProfiles, setStudentProfiles] = useState<Map<string, ProfileRow>>(new Map());

  // Editor State
  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [teacherId, setTeacherId] = useState(currentUserId);
  const [groupId, setGroupId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [dueAt, setDueAt] = useState('');
  const [maxAttempts, setMaxAttempts] = useState('1');
  const [allowLate, setAllowLate] = useState(true);
  const [isPublished, setIsPublished] = useState(true);
  const [showAnswers, setShowAnswers] = useState(true);
  const [questions, setQuestions] = useState<AssessmentQuestion[]>([]);
  const [saving, setSaving] = useState(false);

  // Composer Modal inside Assignment Editor
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<ComposerMode>('manual');
  const [editingQuestionIdx, setEditingQuestionIdx] = useState<number | null>(null);

  // Submissions Review & Grading Modal
  const [reviewAssignment, setReviewAssignment] = useState<AssignmentRow | null>(null);
  const [gradingSubmission, setGradingSubmission] = useState<AssignmentSubmissionRow | null>(null);
  const [manualItemScores, setManualItemScores] = useState<Record<string, string>>({});
  const [manualFeedback, setManualFeedback] = useState('');
  const [savingGrade, setSavingGrade] = useState(false);

  const groupsById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const sessionsById = useMemo(() => new Map(sessions.map((s) => [s.id, s])), [sessions]);
  const teachersById = useMemo(() => new Map(teachers.map((t) => [t.id, t])), [teachers]);

  const loadAssignments = useCallback(async () => {
    if (!supabase) return;
    setLoading(true);
    try {
      const [aRes, sRes] = await Promise.all([
        supabase.from('assignments').select('*').order('created_at', { ascending: false }),
        supabase.from('assignment_submissions').select('*').order('submitted_at', { ascending: false })
      ]);
      if (isMissingAssessmentTablesError(aRes.error) || isMissingAssessmentTablesError(sRes.error)) {
        setSchemaMissing(true);
        setAssignments([]);
        setSubmissions([]);
        return;
      }
      if (aRes.error) throw aRes.error;
      if (sRes.error) throw sRes.error;

      setSchemaMissing(false);
      const aList = (aRes.data || []) as AssignmentRow[];
      const sList = (sRes.data || []) as AssignmentSubmissionRow[];
      setAssignments(aList);
      setSubmissions(sList);

      const pMap = new Map<string, ProfileRow>();
      for (const st of students) pMap.set(st.id, st);
      const missingStudentIds = Array.from(
        new Set(sList.map((s) => s.student_id).filter((id) => id && !pMap.has(id)))
      );
      if (missingStudentIds.length) {
        const { data: extraProfs } = await supabase
          .from('profiles')
          .select('*')
          .in('id', missingStudentIds);
        for (const p of (extraProfs || []) as ProfileRow[]) {
          pMap.set(p.id, p);
        }
      }
      setStudentProfiles(pMap);
    } catch (err: any) {
      toast('معلش، ما قدرناش نحمّل مهام الطلاب دلوقتي — حاول تاني بعد شوية.', 'err');
    } finally {
      setLoading(false);
    }
  }, [students]);

  useEffect(() => {
    void loadAssignments();
  }, [loadAssignments]);

  const resetEditor = () => {
    setEditingId(null);
    setTitle('');
    setDescription('');
    setTeacherId(isAdmin && teachers[0] ? teachers[0].id : currentUserId);
    setGroupId('');
    setSessionId('');
    setDueAt('');
    setMaxAttempts('1');
    setAllowLate(true);
    setIsPublished(true);
    setShowAnswers(true);
    setQuestions([]);
  };

  const openEditAssignment = (a: AssignmentRow) => {
    setEditingId(a.id);
    setTitle(a.title);
    setDescription(a.description || '');
    setTeacherId(a.teacher_id);
    setGroupId(a.group_id || '');
    setSessionId(a.session_id || '');
    setDueAt(a.due_at ? new Date(a.due_at).toISOString().slice(0, 16) : '');
    setMaxAttempts(String(a.max_attempts || 1));
    setAllowLate(a.allow_late !== false);
    setIsPublished(a.is_published !== false);
    setShowAnswers(a.show_answers_after_submit !== false);
    setQuestions(Array.isArray(a.questions_json) ? a.questions_json : []);
    setShowEditor(true);
  };

  const handleSaveAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    if (!title.trim()) {
      toast('أدخل عنوان الواجب أولاً', 'err');
      return;
    }
    if (questions.length === 0) {
      toast('أضف سؤالاً واحداً على الأقل للواجب', 'err');
      return;
    }

    const totalPoints = questions.reduce((acc, q) => acc + (Number(q.points) || 1), 0);
    const payload = {
      teacher_id: isAdmin ? teacherId || currentUserId : currentUserId,
      group_id: groupId || null,
      session_id: sessionId || null,
      title: title.trim(),
      description: description.trim(),
      due_at: dueAt ? new Date(dueAt).toISOString() : null,
      max_attempts: Math.max(1, Math.min(99, Number(maxAttempts) || 1)),
      allow_late: allowLate,
      is_published: isPublished,
      show_answers_after_submit: showAnswers,
      total_points: Number(totalPoints.toFixed(2)),
      questions_json: questions
    };

    setSaving(true);
    const res = editingId
      ? await supabase.from('assignments').update(payload).eq('id', editingId)
      : await supabase.from('assignments').insert(payload);
    setSaving(false);

    if (res.error) {
      toast(res.error.message || 'تعذر حفظ الواجب', 'err');
      return;
    }

    toast(editingId ? 'تم تحديث الواجب بنجاح' : 'تم إنشاء الواجب بنجاح', 'ok');
    resetEditor();
    setShowEditor(false);
    await loadAssignments();
  };

  const handleTogglePublish = async (a: AssignmentRow) => {
    if (!supabase) return;
    const { error } = await supabase
      .from('assignments')
      .update({ is_published: !a.is_published })
      .eq('id', a.id);
    if (error) {
      toast(error.message || 'تعذر تغيير حالة النشر', 'err');
      return;
    }
    toast(a.is_published ? 'تم إخفاء الواجب عن الطلاب' : 'تم نشر الواجب للطلاب', 'ok');
    await loadAssignments();
  };

  const handleDeleteAssignment = async (a: AssignmentRow) => {
    if (!supabase) return;
    const { error } = await supabase.from('assignments').delete().eq('id', a.id);
    if (error) {
      toast(error.message || 'تعذر حذف الواجب', 'err');
      return;
    }
    toast(`تم حذف واجب «${a.title}»`, 'ok');
    await loadAssignments();
  };

  const openGradeSubmission = (sub: AssignmentSubmissionRow, assignment: AssignmentRow) => {
    setGradingSubmission(sub);
    setManualFeedback(sub.teacher_feedback || '');
    const initialScores: Record<string, string> = {};
    for (const q of assignment.questions_json || []) {
      const g = sub.item_grades_json?.[q.id];
      initialScores[q.id] = String(g?.earned ?? 0);
    }
    setManualItemScores(initialScores);
  };

  const handleSaveManualGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !gradingSubmission || !reviewAssignment) return;

    const nextGrades = { ...(gradingSubmission.item_grades_json || {}) };
    let newAuto = 0;
    let newManual = 0;
    let maxTotal = 0;

    for (const q of reviewAssignment.questions_json || []) {
      const max = Math.max(0, Number(q.points) || 1);
      maxTotal += max;
      const earned = Math.max(0, Math.min(max, Number(manualItemScores[q.id]) || 0));
      nextGrades[q.id] = {
        ...(nextGrades[q.id] || {}),
        earned,
        max,
        isCorrect: earned >= max,
        needsManualReview: false
      };
      if (q.type === 'essay') newManual += earned;
      else newAuto += earned;
    }

    const total = Number((newAuto + newManual).toFixed(2));
    setSavingGrade(true);
    const { error } = await supabase
      .from('assignment_submissions')
      .update({
        item_grades_json: nextGrades,
        auto_score: Number(newAuto.toFixed(2)),
        manual_score: Number(newManual.toFixed(2)),
        total_score: total,
        max_score: Number(maxTotal.toFixed(2)),
        status: 'graded',
        teacher_feedback: manualFeedback.trim(),
        graded_at: new Date().toISOString()
      })
      .eq('id', gradingSubmission.id);
    setSavingGrade(false);

    if (error) {
      toast(error.message || 'تعذر حفظ الدرجة', 'err');
      return;
    }

    toast('تم اعتماد تصحيح الواجب وإرسال النتيجة للطالب', 'ok');
    setGradingSubmission(null);
    await loadAssignments();
  };

  const submissionsByAssignment = useMemo(() => {
    const map = new Map<string, AssignmentSubmissionRow[]>();
    for (const s of submissions) {
      const arr = map.get(s.assignment_id) || [];
      arr.push(s);
      map.set(s.assignment_id, arr);
    }
    return map;
  }, [submissions]);

  if (schemaMissing) {
    return <AssessmentMigrationNotice />;
  }

  return (
    <div className="space-y-5">
      {/* Header & Toggle Create */}
      <section className="rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              <ClipboardList className="h-5 w-5 text-[#34D399]" />
              <span>{isAdmin ? 'مهام الطلاب على مستوى المنصة' : 'مهام الطلاب ومهمة النهاردة'}</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#A8B6D8]">
              جهّز مهمة النهاردة لطلابك بأنواع أسئلة مختلفة (اختياري، أكمل، مقالي، توصيل، ترتيب، مسائل فيزياء) — التصحيح السريع تلقائي، والمقالي بيرجع لك تراجعه بنفسك.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (showEditor) {
                resetEditor();
                setShowEditor(false);
              } else {
                resetEditor();
                setShowEditor(true);
              }
            }}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#34D399] px-4 text-xs font-bold text-[#06231A] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>{showEditor ? 'إغلاق النموذج' : 'مهمة جديدة للطلاب'}</span>
          </button>
        </div>

        {showEditor && (
          <form onSubmit={handleSaveAssignment} className="space-y-4 border-t border-white/[0.08] pt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {isAdmin && teachers.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">المعلم</label>
                  <select
                    value={teacherId}
                    onChange={(e) => {
                      setTeacherId(e.target.value);
                      setGroupId('');
                      setSessionId('');
                    }}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                  >
                    <option value={currentUserId}>الإدارة</option>
                    {teachers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.full_name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">عنوان المهمة *</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="مثال: مهمة الحصة 3 — قوانين الحركة"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">المجموعة المستهدفة</label>
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                >
                  <option value="">كل مجموعات المعلم</option>
                  {groups
                    .filter((g) => !isAdmin || !teacherId || teacherId === currentUserId || g.teacher_id === teacherId)
                    .map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">ربط بحصة محددة (اختياري)</label>
                <select
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                >
                  <option value="">بدون ربط بحصة محددة</option>
                  {sessions
                    .filter((s) => !isAdmin || !teacherId || teacherId === currentUserId || s.teacher_id === teacherId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title} ({s.room_code})
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">آخر موعد للتسليم</label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">عدد المحاولات المسموحة</label>
                <input
                  type="number"
                  min={1}
                  max={99}
                  dir="ltr"
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(e.target.value)}
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs text-[#F4F7FF]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">كلمة منك للطلاب قبل ما يبدأوا</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="ملاحظات أو إرشادات للحل…"
                className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-xs text-[#F4F7FF]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-white/[0.06] bg-[#050A18] px-4 py-2.5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={isPublished} onChange={(e) => setIsPublished(e.target.checked)} className="accent-[#34D399]" />
                <span>المهمة تظهر للطلاب على طول</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={allowLate} onChange={(e) => setAllowLate(e.target.checked)} className="accent-[#2E7CF6]" />
                <span>السماح بالتسليم المتأخر</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={showAnswers} onChange={(e) => setShowAnswers(e.target.checked)} className="accent-[#2E7CF6]" />
                <span>إظهار الإجابات والشرح بعد التسليم</span>
              </label>
            </div>

            {/* Assignment Questions Builder */}
            <div className="rounded-xl border border-white/10 bg-[#050A18] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#F4F7FF] nb-tabular">
                  أسئلة المهمة ({questions.length} سؤال · إجمالي {questions.reduce((a, b) => a + (Number(b.points) || 1), 0)} درجة)
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('manual');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#2E7CF6] px-3 text-xs font-bold text-[#050A18] cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>سؤال يدوي</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('bank');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#2E7CF6]/40 bg-[#2E7CF6]/12 px-3 text-xs font-bold text-[#2E7CF6] cursor-pointer"
                  >
                    <Database className="h-3.5 w-3.5" />
                    <span>من ميدان التدريب</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('ai');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#FBBF24]/40 bg-[#FBBF24]/12 px-3 text-xs font-bold text-[#FBBF24] cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>اسأل سيجما (Σ)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('kahoot');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#34D399]/40 bg-[#34D399]/12 px-3 text-xs font-bold text-[#34D399] cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    <span>ملف أسئلة جاهز</span>
                  </button>
                </div>
              </div>

              {questions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-[#A8B6D8]">
                  لسه مفيش أسئلة في المهمة دي — اختار طريقة من اللي فوق وضيف أول سؤال.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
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
                            setEditingQuestionIdx(idx);
                            setComposerMode('manual');
                            setComposerOpen(true);
                          }}
                          className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-[#C9D6F5] hover:border-[#2E7CF6] cursor-pointer"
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

            <div className="flex justify-end gap-2">
              <button
                type="submit"
                disabled={saving}
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#34D399] px-6 text-xs font-bold text-[#06231A] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-4 w-4" />
                <span>{saving ? 'بنحفظ…' : editingId ? 'حفظ تعديلات المهمة' : 'حفظ المهمة ونشرها'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Assignments List */}
      {loading ? (
        <div className="h-36 animate-pulse rounded-2xl border border-white/[0.08] bg-[#0A1226]" />
      ) : assignments.length === 0 ? (
        <div className="nb-card nb-starfield p-10 text-center space-y-2">
          <ClipboardList className="mx-auto h-8 w-8 text-[#FBBF24]" />
          <div className="text-sm font-bold text-[#F4F7FF]">لسه ما نزلتش مهمة لطلابك</div>
          <p className="text-xs text-[#A8B6D8]">اعمل أول مهمة من الزر اللي فوق، وهتابع هنا مين سلّم ودرجاتهم أول بأول.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {assignments.map((a) => {
            const subs = submissionsByAssignment.get(a.id) || [];
            const pendingManual = subs.filter((s) => s.status === 'submitted').length;
            const gName = a.group_id ? groupsById.get(a.group_id)?.name || 'مجموعة' : 'كل طلاب المعلم';
            const sTitle = a.session_id ? sessionsById.get(a.session_id)?.title : null;
            const teacherName = teachersById.get(a.teacher_id)?.full_name;
            const qCount = Array.isArray(a.questions_json) ? a.questions_json.length : 0;

            return (
              <article
                key={a.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#0A1226] p-5 lg:flex-row lg:items-center"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-bold ${a.is_published ? 'text-[#34D399]' : 'text-[#A8B6D8]'}`}>
                      {a.is_published ? 'منشور للطلاب' : 'مسودة مخفية'}
                    </span>
                    <span className="text-[#7286B3]">·</span>
                    <span className="text-[#C9D6F5]">{gName}</span>
                    {sTitle && (
                      <>
                        <span className="text-[#7286B3]">·</span>
                        <span className="text-[#2E7CF6]">حصة: {sTitle}</span>
                      </>
                    )}
                    {isAdmin && teacherName && (
                      <>
                        <span className="text-[#7286B3]">·</span>
                        <span className="text-[#A8B6D8]">{teacherName}</span>
                      </>
                    )}
                  </div>
                  <h3 className="text-base font-bold text-[#F4F7FF]">{a.title}</h3>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#A8B6D8] nb-tabular">
                    <span>{qCount} سؤال</span>
                    <span>· الدرجة الكلية: {a.total_points}</span>
                    <span>· المحاولات: {a.max_attempts}</span>
                    {a.due_at && <span>· الموعد النهائي: {formatArDateTime(a.due_at)}</span>}
                    <span className="text-[#34D399] font-semibold">· {subs.length} تسليم</span>
                    {pendingManual > 0 && (
                      <span className="text-[#FBBF24] font-bold">· {pendingManual} وصلوا ومستنيين مراجعتك</span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setReviewAssignment(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-3.5 text-xs font-bold text-[#050A18] hover:brightness-110 cursor-pointer whitespace-nowrap"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    <span>التسليمات والتصحيح ({subs.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditAssignment(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#F4F7FF] hover:border-[#2E7CF6] cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>تعديل</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTogglePublish(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#050A18] px-3 text-xs font-semibold text-[#C9D6F5] hover:border-[#34D399] cursor-pointer"
                  >
                    {a.is_published ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>{a.is_published ? 'إخفاء' : 'نشر'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteAssignment(a)}
                    className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:border-[#FB7185]/40 hover:text-[#FB7185] cursor-pointer"
                    title="حذف الواجب"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Composer Modal */}
      <QuestionComposerModal
        open={composerOpen}
        ownerId={currentUserId}
        initialMode={composerMode}
        editingQuestion={editingQuestionIdx !== null ? questions[editingQuestionIdx] : null}
        enableBankImport
        onClose={() => {
          setComposerOpen(false);
          setEditingQuestionIdx(null);
        }}
        onAddQuestions={(incoming) => {
          if (editingQuestionIdx !== null && incoming.length === 1) {
            setQuestions((prev) => prev.map((q, i) => (i === editingQuestionIdx ? incoming[0] : q)));
          } else {
            setQuestions((prev) => [...prev, ...incoming]);
          }
        }}
      />

      {/* Submissions Review Modal */}
      {reviewAssignment && (
        <div dir="rtl" className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#0A1226] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-[#F4F7FF]">تسليمات واجب: {reviewAssignment.title}</h3>
                <p className="text-xs text-[#A8B6D8] nb-tabular">
                  إجمالي التسليمات: {(submissionsByAssignment.get(reviewAssignment.id) || []).length} · الدرجة الكلية: {reviewAssignment.total_points}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReviewAssignment(null);
                  setGradingSubmission(null);
                }}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#050A18] text-[#A8B6D8] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!gradingSubmission ? (
                (submissionsByAssignment.get(reviewAssignment.id) || []).length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#A8B6D8]">
                    لم يسلم أي طالب هذا الواجب حتى الآن.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {(submissionsByAssignment.get(reviewAssignment.id) || []).map((sub) => {
                      const st = studentProfiles.get(sub.student_id);
                      return (
                        <div
                          key={sub.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#050A18] p-4 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 font-bold text-[#F4F7FF]">
                              <Users className="h-4 w-4 text-[#2E7CF6]" />
                              <span>{st?.full_name || 'طالب'}</span>
                              <span className="font-mono text-[#A8B6D8]">· محاولة #{sub.attempt_number}</span>
                            </div>
                            <div className="text-[#A8B6D8] nb-tabular">
                              وقت التسليم: {formatArDateTime(sub.submitted_at)} · الحالة:{' '}
                              <span className={sub.status === 'graded' ? 'text-[#34D399] font-bold' : 'text-[#FBBF24] font-bold'}>
                                {sub.status === 'graded' ? 'تم التصحيح' : 'بانتظار مراجعة المقالي'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-3">
                            <span className="font-mono text-sm font-bold text-[#34D399] nb-tabular">
                              {sub.total_score} / {sub.max_score}
                            </span>
                            <button
                              type="button"
                              onClick={() => openGradeSubmission(sub, reviewAssignment)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#2E7CF6] px-3.5 text-xs font-bold text-[#050A18] cursor-pointer"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>مراجعة وتصحيح</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <form onSubmit={handleSaveManualGrade} className="space-y-4">
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#050A18] p-3 text-xs">
                    <span className="font-bold text-[#F4F7FF]">
                      تصحيح إجابات: {studentProfiles.get(gradingSubmission.student_id)?.full_name || 'الطالب'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setGradingSubmission(null)}
                      className="text-[#2E7CF6] hover:underline cursor-pointer"
                    >
                      العودة لقائمة التسليمات
                    </button>
                  </div>

                  {(reviewAssignment.questions_json || []).map((q, idx) => (
                    <div key={q.id} className="space-y-2">
                      <InteractiveQuestionRenderer
                        question={q}
                        index={idx}
                        value={gradingSubmission.answers_json?.[q.id]}
                        disabled
                        showSolution
                        grade={gradingSubmission.item_grades_json?.[q.id] || null}
                      />
                      <div className="flex items-center justify-end gap-2 text-xs px-1">
                        <span className="text-[#A8B6D8]">درجة السؤال (من {q.points}):</span>
                        <input
                          type="number"
                          step="0.5"
                          min={0}
                          max={q.points}
                          dir="ltr"
                          value={manualItemScores[q.id] ?? '0'}
                          onChange={(e) =>
                            setManualItemScores((prev) => ({ ...prev, [q.id]: e.target.value }))
                          }
                          className="nb-tabular h-8 w-24 rounded-lg border border-white/15 bg-[#050A18] px-2 text-center font-mono text-xs text-[#F4F7FF]"
                        />
                      </div>
                    </div>
                  ))}

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#A8B6D8]">ملاحظات المعلم للطالب</label>
                    <textarea
                      rows={2}
                      value={manualFeedback}
                      onChange={(e) => setManualFeedback(e.target.value)}
                      placeholder="أحسنت! راجع خطوة التعويض في السؤال الثالث…"
                      className="w-full rounded-xl border border-white/10 bg-[#050A18] p-3 text-xs text-[#F4F7FF]"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="submit"
                      disabled={savingGrade}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] cursor-pointer"
                    >
                      <Check className="h-4 w-4" />
                      <span>{savingGrade ? 'جارٍ الحفظ…' : 'اعتماد الدرجة النهائية'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
