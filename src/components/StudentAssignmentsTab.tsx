import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  Award,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileCheck2,
  Play,
  Send
} from 'lucide-react';
import { toast } from '../core/dom';
import { formatArDateTime } from '../features/reports-export';
import { autoGradeQuestions } from '../lib/assessment-helpers';
import { supabase } from '../lib/supabase.js';
import type { AssignmentRow, AssignmentSubmissionRow } from '../types/assessment';
import type { GroupRow, ProfileRow, SessionRow } from '../types/classroom';
import { InteractiveQuestionRenderer } from './InteractiveQuestionRenderer';
import { AssessmentMigrationNotice } from './QuestionBanksManager';

interface StudentAssignmentsTabProps {
  studentId: string;
  schemaMissing: boolean;
  assignments: AssignmentRow[];
  submissions: AssignmentSubmissionRow[];
  groupsById: Map<string, GroupRow>;
  sessionsById: Map<string, SessionRow>;
  teachersById: Map<string, ProfileRow>;
  onReload: () => Promise<void>;
}

export const StudentAssignmentsTab: React.FC<StudentAssignmentsTabProps> = ({
  studentId,
  schemaMissing,
  assignments,
  submissions,
  groupsById,
  sessionsById,
  teachersById,
  onReload
}) => {
  const [filter, setFilter] = useState<'all' | 'pending' | 'submitted' | 'graded'>('all');
  const [activeAssignment, setActiveAssignment] = useState<AssignmentRow | null>(null);
  const [viewMode, setViewMode] = useState<'solve' | 'review'>('solve');
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [submitting, setSubmitting] = useState(false);
  const [reviewedSubmission, setReviewedSubmission] = useState<AssignmentSubmissionRow | null>(null);

  const submissionsByAssignment = useMemo(() => {
    const map = new Map<string, AssignmentSubmissionRow[]>();
    for (const s of submissions) {
      const list = map.get(s.assignment_id) || [];
      list.push(s);
      map.set(s.assignment_id, list);
    }
    return map;
  }, [submissions]);

  const filteredAssignments = useMemo(() => {
    return assignments.filter((a) => {
      const subs = submissionsByAssignment.get(a.id) || [];
      const latest = subs[0];
      if (filter === 'pending') return subs.length === 0;
      if (filter === 'submitted') return Boolean(latest && latest.status === 'submitted');
      if (filter === 'graded') return Boolean(latest && latest.status === 'graded');
      return true;
    });
  }, [assignments, filter, submissionsByAssignment]);

  if (schemaMissing) {
    return <AssessmentMigrationNotice />;
  }

  const startSolve = (a: AssignmentRow) => {
    setActiveAssignment(a);
    setViewMode('solve');
    setReviewedSubmission(null);
    setAnswers({});
  };

  const openReview = (a: AssignmentRow, sub: AssignmentSubmissionRow) => {
    setActiveAssignment(a);
    setViewMode('review');
    setReviewedSubmission(sub);
    setAnswers(sub.answers_json || {});
  };

  const handleSubmitAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase || !activeAssignment) return;

    const existingSubs = submissionsByAssignment.get(activeAssignment.id) || [];
    const attemptNumber = existingSubs.length + 1;
    if (attemptNumber > (activeAssignment.max_attempts || 1)) {
      toast('لقد استنفدت الحد الأقصى للمحاولات في هذا الواجب.', 'err');
      return;
    }

    const qList = Array.isArray(activeAssignment.questions_json) ? activeAssignment.questions_json : [];
    const { itemGrades, autoScore, maxScore, hasManualQuestions } = autoGradeQuestions(qList, answers);
    const status = hasManualQuestions ? 'submitted' : 'graded';

    setSubmitting(true);
    const { data, error } = await supabase
      .from('assignment_submissions')
      .insert({
        assignment_id: activeAssignment.id,
        student_id: studentId,
        answers_json: answers,
        item_grades_json: itemGrades,
        auto_score: autoScore,
        manual_score: 0,
        total_score: autoScore,
        max_score: maxScore,
        status,
        attempt_number: attemptNumber,
        graded_at: status === 'graded' ? new Date().toISOString() : null
      })
      .select('*')
      .single();
    setSubmitting(false);

    if (error) {
      toast(error.message || 'تعذر تسليم الواجب', 'err');
      return;
    }

    toast(
      hasManualQuestions
        ? 'تم تسليم الواجب! تم تصحيح الأسئلة الموضوعية وبانتظار مراجعة المعلم للأسئلة المقالية.'
        : `تم تسليم الواجب وتصحيحه فوراً! نتيجتك: ${autoScore} / ${maxScore}`,
      'ok'
    );
    const createdSub = data as AssignmentSubmissionRow;
    setReviewedSubmission(createdSub);
    setViewMode('review');
    await onReload();
  };

  if (activeAssignment) {
    const qList = Array.isArray(activeAssignment.questions_json) ? activeAssignment.questions_json : [];
    const isReview = viewMode === 'review' && reviewedSubmission !== null;

    return (
      <section className="space-y-4">
        <div className="rounded-2xl border border-white/[0.08] bg-[#161922] p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <button
              type="button"
              onClick={() => {
                setActiveAssignment(null);
                setReviewedSubmission(null);
              }}
              className="mb-2 inline-flex items-center gap-1.5 text-xs font-bold text-[#7aa2ff] hover:underline cursor-pointer"
            >
              <ArrowRight className="h-3.5 w-3.5" />
              <span>العودة لقائمة الواجبات</span>
            </button>
            <h2 className="text-lg font-extrabold text-[#e7e9f0]">{activeAssignment.title}</h2>
            {activeAssignment.description && (
              <p className="mt-1 text-xs text-[#8b93a7]">{activeAssignment.description}</p>
            )}
          </div>

          {isReview && reviewedSubmission && (
            <div className="rounded-xl border border-[#5fd4a0]/35 bg-[#5fd4a0]/10 px-4 py-2.5 text-center">
              <div className="text-[11px] text-[#8b93a7]">النتيجة</div>
              <div className="font-mono text-lg font-extrabold text-[#5fd4a0] nb-tabular">
                {reviewedSubmission.total_score} / {reviewedSubmission.max_score}
              </div>
              <div className="text-[11px] font-semibold text-[#c5cce0]">
                {reviewedSubmission.status === 'graded' ? 'مُصحّح بالكامل' : 'بانتظار مراجعة المعلم'}
              </div>
            </div>
          )}
        </div>

        {isReview && reviewedSubmission?.teacher_feedback && (
          <div className="rounded-2xl border border-[#f2c25b]/35 bg-[#f2c25b]/10 p-4 text-xs text-[#e7e9f0]">
            <span className="font-bold text-[#f2c25b]">ملاحظة المعلم: </span>
            <span>{reviewedSubmission.teacher_feedback}</span>
          </div>
        )}

        <form onSubmit={handleSubmitAssignment} className="space-y-4">
          {qList.map((q, idx) => (
            <InteractiveQuestionRenderer
              key={q.id}
              question={q}
              index={idx}
              value={answers[q.id]}
              disabled={isReview}
              showSolution={isReview && activeAssignment.show_answers_after_submit}
              grade={isReview ? reviewedSubmission?.item_grades_json?.[q.id] || null : null}
              onChange={(val) => setAnswers((prev) => ({ ...prev, [q.id]: val }))}
            />
          ))}

          {!isReview && (
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#5fd4a0] px-6 text-xs font-bold text-[#071a12] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Send className="h-4 w-4" />
                <span>{submitting ? 'جارٍ التسليم والتصحيح…' : 'تسليم الواجب الآن'}</span>
              </button>
            </div>
          )}
        </form>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/[0.08] bg-[#161922] p-4">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-5 w-5 text-[#5fd4a0]" />
          <div>
            <h2 className="text-base font-bold text-[#e7e9f0]">الواجبات المدرسية</h2>
            <p className="text-xs text-[#8b93a7]">حل الواجبات المطلوبة وتابع درجاتك وملاحظات المعلمين.</p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-xl border border-white/10 bg-[#0f1117] p-1 text-xs">
          {(
            [
              ['all', 'الكل'],
              ['pending', 'لم يُحل'],
              ['submitted', 'قيد المراجعة'],
              ['graded', 'تم التصحيح']
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`h-8 rounded-lg px-3 font-bold cursor-pointer ${
                filter === id ? 'bg-[#7aa2ff] text-[#0b1020]' : 'text-[#8b93a7] hover:text-[#e7e9f0]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {filteredAssignments.length === 0 ? (
        <div className="rounded-2xl border border-white/[0.08] bg-[#161922] p-10 text-center space-y-2">
          <FileCheck2 className="mx-auto h-8 w-8 text-[#5b6378]" />
          <div className="text-sm font-bold text-[#e7e9f0]">لا توجد واجبات في هذا التصنيف</div>
          <p className="text-xs text-[#8b93a7]">عندما ينشر معلمك واجباً جديداً لمجموعتك سيظهر هنا تلقائياً.</p>
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {filteredAssignments.map((a) => {
            const subs = submissionsByAssignment.get(a.id) || [];
            const latest = subs[0] || null;
            const attemptsLeft = Math.max(0, (a.max_attempts || 1) - subs.length);
            const pastDue = a.due_at ? new Date(a.due_at).getTime() < Date.now() : false;
            const blockedByLate = pastDue && !a.allow_late && subs.length === 0;
            const teacher = teachersById.get(a.teacher_id);
            const group = a.group_id ? groupsById.get(a.group_id) : null;
            const sess = a.session_id ? sessionsById.get(a.session_id) : null;

            return (
              <article
                key={a.id}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#161922] p-5"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span
                      className={`font-bold ${
                        latest?.status === 'graded'
                          ? 'text-[#5fd4a0]'
                          : latest
                          ? 'text-[#f2c25b]'
                          : blockedByLate
                          ? 'text-[#ff7b7b]'
                          : 'text-[#7aa2ff]'
                      }`}
                    >
                      {latest?.status === 'graded'
                        ? '✓ تم التصحيح'
                        : latest
                        ? '◷ بانتظار تصحيح المقالي'
                        : blockedByLate
                        ? 'انتهى موعد التسليم'
                        : 'متاح للحل'}
                    </span>
                    <span className="font-mono text-[#8b93a7] nb-tabular">
                      {(a.questions_json || []).length} سؤال · {a.total_points} درجة
                    </span>
                  </div>

                  <h3 className="text-base font-bold text-[#e7e9f0]">{a.title}</h3>
                  {a.description && <p className="text-xs text-[#8b93a7] line-clamp-2">{a.description}</p>}

                  <div className="text-xs text-[#8b93a7] space-y-0.5 pt-1">
                    <div>
                      المعلم: <span className="text-[#e7e9f0]">{teacher?.full_name || 'المعلم'}</span>
                      {group ? ` · ${group.name}` : ''}
                      {sess ? ` · ${sess.title}` : ''}
                    </div>
                    {a.due_at && (
                      <div className={`nb-tabular flex items-center gap-1 ${pastDue ? 'text-[#ff7b7b]' : ''}`}>
                        <Clock className="h-3.5 w-3.5" />
                        <span>آخر موعد: {formatArDateTime(a.due_at)}</span>
                      </div>
                    )}
                    {latest && (
                      <div className="nb-tabular flex items-center gap-1.5 font-bold text-[#5fd4a0]">
                        <Award className="h-3.5 w-3.5" />
                        <span>
                          درجتك: {latest.total_score} / {latest.max_score}
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3">
                  <span className="text-[11px] text-[#8b93a7] nb-tabular">
                    المحاولات: {subs.length} / {a.max_attempts || 1}
                  </span>

                  <div className="flex items-center gap-2">
                    {latest && (
                      <button
                        type="button"
                        onClick={() => openReview(a, latest)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 bg-[#0f1117] px-3 text-xs font-semibold text-[#e7e9f0] hover:border-[#7aa2ff] cursor-pointer"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5 text-[#5fd4a0]" />
                        <span>مراجعة الإجابة</span>
                      </button>
                    )}
                    {attemptsLeft > 0 && !blockedByLate && (
                      <button
                        type="button"
                        onClick={() => startSolve(a)}
                        className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[#5fd4a0] px-4 text-xs font-bold text-[#071a12] hover:brightness-110 cursor-pointer"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>{subs.length > 0 ? 'محاولة جديدة' : 'بدء حل الواجب'}</span>
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
};
