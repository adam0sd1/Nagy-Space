import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  RotateCcw,
  Send,
  XCircle
} from 'lucide-react';
import { toast } from '../core/dom';
import { supabase } from '../lib/supabase.js';
import type { SessionPreQuizStatusResponse } from '../types/assessment';
import { InteractiveQuestionRenderer } from './InteractiveQuestionRenderer';

interface SessionPreQuizGateProps {
  roomCode: string;
  quizState: SessionPreQuizStatusResponse;
  onPassed: () => void;
  onExit: () => void;
}

export const SessionPreQuizGate: React.FC<SessionPreQuizGateProps> = ({
  roomCode,
  quizState,
  onPassed,
  onExit
}) => {
  const quiz = quizState.quiz!;
  const questions = Array.isArray(quiz.questions) ? quiz.questions : [];

  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [submitting, setSubmitting] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(quiz.time_limit_sec || 0);
  const [result, setResult] = useState<{
    score: number;
    max_score: number;
    percent: number;
    passed: boolean;
    item_results?: Record<string, any>;
  } | null>(null);

  const handleSubmit = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (!supabase || submitting || result?.passed) return;
      setSubmitting(true);
      try {
        const { data, error } = await supabase.rpc('submit_session_entry_quiz', {
          p_room_code: roomCode,
          p_answers: answers
        });
        if (error) throw error;
        const res = data as {
          score: number;
          max_score: number;
          percent: number;
          passed: boolean;
          item_results?: Record<string, any>;
        };
        setResult(res);
        if (res.passed) {
          toast('تم اجتياز اختبار الدخول بنجاح! جارٍ نقلك لغرفة الانتظار…', 'ok');
          setTimeout(() => onPassed(), 1100);
        } else {
          toast(`درجتك ${res.percent}% — يلزم تحقيق ${quiz.pass_score_percent}% على الأقل للدخول.`, 'err');
        }
      } catch (err: any) {
        toast(err?.message || 'تعذر إرسال إجابات الاختبار', 'err');
      } finally {
        setSubmitting(false);
      }
    },
    [answers, onPassed, quiz.pass_score_percent, result?.passed, roomCode, submitting]
  );

  // Optional countdown timer
  useEffect(() => {
    if (!quiz.time_limit_sec || quiz.time_limit_sec <= 0 || result) return;
    if (secondsLeft <= 0) {
      void handleSubmit();
      return;
    }
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [handleSubmit, quiz.time_limit_sec, result, secondsLeft]);

  const handleRetry = () => {
    setResult(null);
    setAnswers({});
    setSecondsLeft(quiz.time_limit_sec || 0);
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;

  return (
    <div dir="rtl" className="min-h-screen w-full overflow-y-auto bg-[#070B16] px-4 py-8 text-[#EEF2FF]">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* Top Banner */}
        <div className="rounded-2xl border border-[#f2c25b]/35 bg-[#161922] p-5 shadow-2xl">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-bold text-[#f2c25b]">
                <ClipboardCheck className="h-4 w-4" />
                <span>اختبار مصغر مطلوب قبل دخول غرفة الانتظار</span>
              </div>
              <h1 className="text-xl font-extrabold text-[#e7e9f0]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                {quiz.title || quizState.session_title}
              </h1>
              <p className="text-xs text-[#8b93a7]">
                الحصة: <strong className="text-[#e7e9f0]">{quizState.session_title}</strong>
                {quiz.description ? ` — ${quiz.description}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {quiz.time_limit_sec > 0 && !result && (
                <div
                  dir="ltr"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 font-mono text-sm font-bold nb-tabular ${
                    secondsLeft <= 15
                      ? 'border-[#ff7b7b]/50 bg-[#ff7b7b]/15 text-[#ff7b7b]'
                      : 'border-[#7aa2ff]/35 bg-[#0f1117] text-[#7aa2ff]'
                  }`}
                >
                  <Clock className="h-4 w-4" />
                  <span>
                    {String(mins).padStart(2, '0')}:{String(secs).padStart(2, '0')}
                  </span>
                </div>
              )}
              <button
                type="button"
                onClick={onExit}
                className="h-9 rounded-xl border border-white/10 bg-[#0f1117] px-3.5 text-xs font-semibold text-[#c5cce0] hover:text-white cursor-pointer"
              >
                رجوع
              </button>
            </div>
          </div>

          {quiz.require_pass && (
            <div className="mt-3 text-xs text-[#c5cce0] nb-tabular">
              شرط الدخول لغرفة الانتظار: تحقيق <strong className="text-[#5fd4a0]">{quiz.pass_score_percent}%</strong> على الأقل.
            </div>
          )}
        </div>

        {/* Result Banner */}
        {result && (
          <div
            className={`rounded-2xl border p-5 space-y-3 ${
              result.passed
                ? 'border-[#5fd4a0]/45 bg-[#5fd4a0]/12'
                : 'border-[#ff7b7b]/45 bg-[#ff7b7b]/12'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {result.passed ? (
                  <CheckCircle2 className="h-7 w-7 text-[#5fd4a0]" />
                ) : (
                  <XCircle className="h-7 w-7 text-[#ff7b7b]" />
                )}
                <div>
                  <div className="text-base font-extrabold text-[#e7e9f0]">
                    {result.passed
                      ? 'أحسنت! تم إتمام الاختبار بنجاح'
                      : 'لم تصل بعد لنسبة النجاح المطلوبة'}
                  </div>
                  <div className="text-xs text-[#c5cce0] nb-tabular">
                    الدرجة: {result.score} / {result.max_score} ({result.percent}%)
                  </div>
                </div>
              </div>

              {result.passed ? (
                <button
                  type="button"
                  onClick={onPassed}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#5fd4a0] px-5 text-xs font-bold text-[#071a12] cursor-pointer"
                >
                  <span>دخول غرفة الانتظار الآن</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#7aa2ff] px-5 text-xs font-bold text-[#0b1020] cursor-pointer"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>إعادة محاولة الاختبار</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* Questions */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {questions.map((q, idx) => (
            <InteractiveQuestionRenderer
              key={q.id}
              question={q}
              index={idx}
              value={answers[q.id]}
              disabled={Boolean(result)}
              grade={result?.item_results?.[q.id] || null}
              onChange={(val) => setAnswers((prev) => ({ ...prev, [q.id]: val }))}
            />
          ))}

          {!result && (
            <div className="flex justify-end pt-2">
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#5fd4a0] px-6 text-xs font-bold text-[#071a12] hover:brightness-110 disabled:opacity-50 cursor-pointer"
              >
                <Send className="h-4 w-4" />
                <span>{submitting ? 'جارٍ إرسال الإجابات…' : 'إرسال الاختبار ودخول غرفة الانتظار'}</span>
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
