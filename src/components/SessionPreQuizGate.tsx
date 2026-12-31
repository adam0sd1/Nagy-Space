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
    <div dir="rtl" className="min-h-screen w-full overflow-y-auto bg-[#050A18] px-4 py-8 text-[#F4F7FF]">
      <div className="mx-auto max-w-3xl space-y-5">
        {/* Top Banner */}
        <div className="rounded-2xl border border-[#FBBF24]/35 bg-[#0A1226] p-5 shadow-2xl">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-bold text-[#FBBF24]">
                <ClipboardCheck className="h-4 w-4" />
                <span>اختبار مصغر مطلوب قبل دخول غرفة الانتظار</span>
              </div>
              <h1 className="text-xl font-extrabold text-[#F4F7FF]" style={{ fontFamily: "'Cairo', sans-serif" }}>
                {quiz.title || quizState.session_title}
              </h1>
              <p className="text-xs text-[#A8B6D8]">
                الحصة: <strong className="text-[#F4F7FF]">{quizState.session_title}</strong>
                {quiz.description ? ` — ${quiz.description}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {quiz.time_limit_sec > 0 && !result && (
                <div
                  dir="ltr"
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 font-mono text-sm font-bold nb-tabular ${
                    secondsLeft <= 15
                      ? 'border-[#FB7185]/50 bg-[#FB7185]/15 text-[#FB7185]'
                      : 'border-[#2E7CF6]/35 bg-[#050A18] text-[#2E7CF6]'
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
                className="h-9 rounded-xl border border-white/10 bg-[#050A18] px-3.5 text-xs font-semibold text-[#C9D6F5] hover:text-white cursor-pointer"
              >
                رجوع
              </button>
            </div>
          </div>

          {quiz.require_pass && (
            <div className="mt-3 text-xs text-[#C9D6F5] nb-tabular">
              شرط الدخول لغرفة الانتظار: تحقيق <strong className="text-[#34D399]">{quiz.pass_score_percent}%</strong> على الأقل.
            </div>
          )}
        </div>

        {/* Result Banner */}
        {result && (
          <div
            className={`rounded-2xl border p-5 space-y-3 ${
              result.passed
                ? 'border-[#34D399]/45 bg-[#34D399]/12'
                : 'border-[#FB7185]/45 bg-[#FB7185]/12'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {result.passed ? (
                  <CheckCircle2 className="h-7 w-7 text-[#34D399]" />
                ) : (
                  <XCircle className="h-7 w-7 text-[#FB7185]" />
                )}
                <div>
                  <div className="text-base font-extrabold text-[#F4F7FF]">
                    {result.passed
                      ? 'أحسنت! تم إتمام الاختبار بنجاح'
                      : 'لم تصل بعد لنسبة النجاح المطلوبة'}
                  </div>
                  <div className="text-xs text-[#C9D6F5] nb-tabular">
                    الدرجة: {result.score} / {result.max_score} ({result.percent}%)
                  </div>
                </div>
              </div>

              {result.passed ? (
                <button
                  type="button"
                  onClick={onPassed}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#34D399] px-5 text-xs font-bold text-[#06231A] cursor-pointer"
                >
                  <span>دخول غرفة الانتظار الآن</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleRetry}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#2E7CF6] px-5 text-xs font-bold text-[#050A18] cursor-pointer"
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
                className="inline-flex h-11 items-center gap-2 rounded-xl bg-[#34D399] px-6 text-xs font-bold text-[#06231A] hover:brightness-110 disabled:opacity-50 cursor-pointer"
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
