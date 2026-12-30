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
      toast(err?.message || 'تعذر تحميل الواجبات', 'err');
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
      <section className="rounded-2xl border border-white/[0.08] bg-[#161922] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
              <ClipboardList className="h-5 w-5 text-[#5fd4a0]" />
              <span>{isAdmin ? 'إدارة الواجبات على مستوى المنصة' : 'إدارة الواجبات والاختبارات المنزلية'}</span>
            </h2>
            <p className="mt-0.5 text-xs text-[#8b93a7]">
              صمّم واجبات متعددة الأنماط (اختياري، أكمل، مقالي، توصيل، ترتيب، مسائل فيزيائية) مع تصحيح تلقائي ومراجعة يدوية للمقالي.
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
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5fd4a0] px-4 text-xs font-bold text-[#071a12] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-4 w-4" />
            <span>{showEditor ? 'إغلاق نموذج الواجب' : 'إنشاء واجب جديد'}</span>
          </button>
        </div>

        {showEditor && (
          <form onSubmit={handleSaveAssignment} className="space-y-4 border-t border-white/[0.08] pt-4">
            <div className="grid gap-3 sm:grid-cols-3">
              {isAdmin && teachers.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">المعلم</label>
                  <select
                    value={teacherId}
                    onChange={(e) => {
                      setTeacherId(e.target.value);
                      setGroupId('');
                      setSessionId('');
                    }}
                    className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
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
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">عنوان الواجب *</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="مثال: واجب الحصة 3 — قوانين الحركة"
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">المجموعة المستهدفة</label>
                <select
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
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
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">ربط بحصة محددة (اختياري)</label>
                <select
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value)}
                  className="h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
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
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">آخر موعد للتسليم</label>
                <input
                  type="datetime-local"
                  dir="ltr"
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">عدد المحاولات المسموحة</label>
                <input
                  type="number"
                  min={1}
                  max={99}
                  dir="ltr"
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(e.target.value)}
                  className="nb-tabular h-10 w-full rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs text-[#e7e9f0]"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">تعليمات الواجب للطلاب</label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="ملاحظات أو إرشادات للحل…"
                className="w-full rounded-xl border border-white/10 bg-[#0f1117] p-3 text-xs text-[#e7e9f0]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-4 rounded-xl border border-white/[0.06] bg-[#0f1117] px-4 py-2.5 text-xs">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={isPublished} onChange={(e) => setIsPublished(e.target.checked)} className="accent-[#5fd4a0]" />
                <span>نشر الواجب للطلاب فوراً</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={allowLate} onChange={(e) => setAllowLate(e.target.checked)} className="accent-[#7aa2ff]" />
                <span>السماح بالتسليم المتأخر</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={showAnswers} onChange={(e) => setShowAnswers(e.target.checked)} className="accent-[#7aa2ff]" />
                <span>إظهار الإجابات والشرح بعد التسليم</span>
              </label>
            </div>

            {/* Assignment Questions Builder */}
            <div className="rounded-xl border border-white/10 bg-[#0f1117] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#e7e9f0] nb-tabular">
                  أسئلة الواجب ({questions.length} سؤال · إجمالي {questions.reduce((a, b) => a + (Number(b.points) || 1), 0)} درجة)
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('manual');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-[#7aa2ff] px-3 text-xs font-bold text-[#0b1020] cursor-pointer"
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
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#7aa2ff]/40 bg-[#7aa2ff]/12 px-3 text-xs font-bold text-[#7aa2ff] cursor-pointer"
                  >
                    <Database className="h-3.5 w-3.5" />
                    <span>من بنوك الأسئلة</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('ai');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#f2c25b]/40 bg-[#f2c25b]/12 px-3 text-xs font-bold text-[#f2c25b] cursor-pointer"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>بالذكاء الاصطناعي</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingQuestionIdx(null);
                      setComposerMode('kahoot');
                      setComposerOpen(true);
                    }}
                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-[#5fd4a0]/40 bg-[#5fd4a0]/12 px-3 text-xs font-bold text-[#5fd4a0] cursor-pointer"
                  >
                    <FileSpreadsheet className="h-3.5 w-3.5" />
                    <span>إكسل كاهوت</span>
                  </button>
                </div>
              </div>

              {questions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-white/10 p-5 text-center text-xs text-[#8b93a7]">
                  لم تُضف أسئلة بعد. اختر إحدى الطرق بالأعلى لإضافة الأسئلة.
                </div>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                  {questions.map((q, idx) => (
                    <div
                      key={q.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#161922] p-3 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-2 text-[11px] text-[#8b93a7]">
                          <span className="font-mono font-bold text-[#7aa2ff] nb-tabular">#{idx + 1}</span>
                          <span>{QUESTION_TYPE_LABELS[q.type]}</span>
                          <span className="text-[#f2c25b] nb-tabular">· {q.points} درجة</span>
                        </div>
                        <RichMathContent text={q.prompt} omml={q.promptOmml} mediaUrl={q.mediaUrl} className="text-[#e7e9f0]" />
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingQuestionIdx(idx);
                            setComposerMode('manual');
                            setComposerOpen(true);
                          }}
                          className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-[#c5cce0] hover:border-[#7aa2ff] cursor-pointer"
                        >
                          <Edit3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setQuestions((prev) => prev.filter((_, i) => i !== idx))}
                          className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 text-[#8b93a7] hover:text-[#ff7b7b] cursor-pointer"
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
                className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5fd4a0] px-6 text-xs font-bold text-[#071a12] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Check className="h-4 w-4" />
                <span>{saving ? 'جارٍ الحفظ…' : editingId ? 'حفظ تعديلات الواجب' : 'إنشاء وحفظ الواجب'}</span>
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Assignments List */}
      {loading ? (
        <div className="h-36 animate-pulse rounded-2xl border border-white/[0.08] bg-[#161922]" />
      ) : assignments.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#161922] p-10 text-center space-y-2">
          <ClipboardList className="mx-auto h-8 w-8 text-[#5b6378]" />
          <div className="text-sm font-bold text-[#e7e9f0]">لا توجد واجبات بعد</div>
          <p className="text-xs text-[#8b93a7]">أنشئ أول واجب للطلاب ليظهر هنا مع متابعة التسليمات والدرجات.</p>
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
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#161922] p-5 lg:flex-row lg:items-center"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-bold ${a.is_published ? 'text-[#5fd4a0]' : 'text-[#8b93a7]'}`}>
                      {a.is_published ? 'منشور للطلاب' : 'مسودة مخفية'}
                    </span>
                    <span className="text-[#5b6378]">·</span>
                    <span className="text-[#c5cce0]">{gName}</span>
                    {sTitle && (
                      <>
                        <span className="text-[#5b6378]">·</span>
                        <span className="text-[#7aa2ff]">حصة: {sTitle}</span>
                      </>
                    )}
                    {isAdmin && teacherName && (
                      <>
                        <span className="text-[#5b6378]">·</span>
                        <span className="text-[#8b93a7]">{teacherName}</span>
                      </>
                    )}
                  </div>
                  <h3 className="text-base font-bold text-[#e7e9f0]">{a.title}</h3>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#8b93a7] nb-tabular">
                    <span>{qCount} سؤال</span>
                    <span>· الدرجة الكلية: {a.total_points}</span>
                    <span>· المحاولات: {a.max_attempts}</span>
                    {a.due_at && <span>· الموعد النهائي: {formatArDateTime(a.due_at)}</span>}
                    <span className="text-[#5fd4a0] font-semibold">· {subs.length} تسليم</span>
                    {pendingManual > 0 && (
                      <span className="text-[#f2c25b] font-bold">· {pendingManual} بانتظار المراجعة</span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setReviewAssignment(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#7aa2ff] px-3.5 text-xs font-bold text-[#0b1020] hover:brightness-110 cursor-pointer whitespace-nowrap"
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" />
                    <span>التسليمات والتصحيح ({subs.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditAssignment(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs font-semibold text-[#e7e9f0] hover:border-[#7aa2ff] cursor-pointer"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>تعديل</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTogglePublish(a)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs font-semibold text-[#c5cce0] hover:border-[#5fd4a0] cursor-pointer"
                  >
                    {a.is_published ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>{a.is_published ? 'إخفاء' : 'نشر'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteAssignment(a)}
                    className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#0f1117] text-[#8b93a7] hover:border-[#ff7b7b]/40 hover:text-[#ff7b7b] cursor-pointer"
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
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[#161922] shadow-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-4">
              <div>
                <h3 className="text-base font-bold text-[#e7e9f0]">تسليمات واجب: {reviewAssignment.title}</h3>
                <p className="text-xs text-[#8b93a7] nb-tabular">
                  إجمالي التسليمات: {(submissionsByAssignment.get(reviewAssignment.id) || []).length} · الدرجة الكلية: {reviewAssignment.total_points}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setReviewAssignment(null);
                  setGradingSubmission(null);
                }}
                className="grid h-9 w-9 place-items-center rounded-xl border border-white/10 bg-[#0f1117] text-[#8b93a7] hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {!gradingSubmission ? (
                (submissionsByAssignment.get(reviewAssignment.id) || []).length === 0 ? (
                  <div className="py-10 text-center text-xs text-[#8b93a7]">
                    لم يسلم أي طالب هذا الواجب حتى الآن.
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {(submissionsByAssignment.get(reviewAssignment.id) || []).map((sub) => {
                      const st = studentProfiles.get(sub.student_id);
                      return (
                        <div
                          key={sub.id}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-[#0f1117] p-4 text-xs"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 font-bold text-[#e7e9f0]">
                              <Users className="h-4 w-4 text-[#7aa2ff]" />
                              <span>{st?.full_name || 'طالب'}</span>
                              <span className="font-mono text-[#8b93a7]">· محاولة #{sub.attempt_number}</span>
                            </div>
                            <div className="text-[#8b93a7] nb-tabular">
                              وقت التسليم: {formatArDateTime(sub.submitted_at)} · الحالة:{' '}
                              <span className={sub.status === 'graded' ? 'text-[#5fd4a0] font-bold' : 'text-[#f2c25b] font-bold'}>
                                {sub.status === 'graded' ? 'تم التصحيح' : 'بانتظار مراجعة المقالي'}
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-3">
                            <span className="font-mono text-sm font-bold text-[#5fd4a0] nb-tabular">
                              {sub.total_score} / {sub.max_score}
                            </span>
                            <button
                              type="button"
                              onClick={() => openGradeSubmission(sub, reviewAssignment)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#7aa2ff] px-3.5 text-xs font-bold text-[#0b1020] cursor-pointer"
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
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#0f1117] p-3 text-xs">
                    <span className="font-bold text-[#e7e9f0]">
                      تصحيح إجابات: {studentProfiles.get(gradingSubmission.student_id)?.full_name || 'الطالب'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setGradingSubmission(null)}
                      className="text-[#7aa2ff] hover:underline cursor-pointer"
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
                        <span className="text-[#8b93a7]">درجة السؤال (من {q.points}):</span>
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
                          className="nb-tabular h-8 w-24 rounded-lg border border-white/15 bg-[#0f1117] px-2 text-center font-mono text-xs text-[#e7e9f0]"
                        />
                      </div>
                    </div>
                  ))}

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#8b93a7]">ملاحظات المعلم للطالب</label>
                    <textarea
                      rows={2}
                      value={manualFeedback}
                      onChange={(e) => setManualFeedback(e.target.value)}
                      placeholder="أحسنت! راجع خطوة التعويض في السؤال الثالث…"
                      className="w-full rounded-xl border border-white/10 bg-[#0f1117] p-3 text-xs text-[#e7e9f0]"
                    />
                  </div>

                  <div className="flex justify-end gap-2">
                    <button
                      type="submit"
                      disabled={savingGrade}
                      className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5fd4a0] px-5 text-xs font-bold text-[#071a12] cursor-pointer"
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
