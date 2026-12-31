import React, { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  XCircle
} from 'lucide-react';
import { QUESTION_TYPE_LABELS, type AssessmentQuestion, type ItemGradeEntry } from '../types/assessment';
import { RichMathContent } from './RichMathContent';

function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) {
    seed = (seed * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  for (let i = arr.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

interface InteractiveQuestionRendererProps {
  question: AssessmentQuestion;
  index: number;
  value: any;
  onChange?: (nextVal: any) => void;
  disabled?: boolean;
  showSolution?: boolean;
  grade?: ItemGradeEntry | null;
}

export const InteractiveQuestionRenderer: React.FC<InteractiveQuestionRendererProps> = ({
  question,
  index,
  value,
  onChange,
  disabled = false,
  showSolution = false,
  grade = null
}) => {
  const [shuffledOrder] = useState<Array<{ id: string; text: string }>>(() => {
    const items = Array.isArray(question.orderingItems) ? question.orderingItems : [];
    return items.length > 1 ? deterministicShuffle(items, `${question.id}:order`) : items;
  });

  const matchingPairs = useMemo(() => {
    if (Array.isArray(question.matchingPairs) && question.matchingPairs.length) {
      return question.matchingPairs;
    }
    return Array.isArray(question.correctAnswer) ? question.correctAnswer : [];
  }, [question.correctAnswer, question.matchingPairs]);

  const rightChoices = useMemo(
    () =>
      deterministicShuffle(
        matchingPairs.map((p: any) => String(p.right || '')),
        `${question.id}:match`
      ),
    [matchingPairs, question.id]
  );

  const activeOrderIds: string[] = useMemo(() => {
    if (Array.isArray(value) && value.length > 0) return value.map(String);
    return shuffledOrder.map((x) => x.id);
  }, [shuffledOrder, value]);

  const moveOrderItem = (idx: number, dir: -1 | 1) => {
    if (disabled || !onChange) return;
    const target = idx + dir;
    if (target < 0 || target >= activeOrderIds.length) return;
    const copy = [...activeOrderIds];
    const tmp = copy[idx];
    copy[idx] = copy[target];
    copy[target] = tmp;
    onChange(copy);
  };

  const orderItemMap = useMemo(
    () => new Map((question.orderingItems || []).map((x) => [x.id, x.text])),
    [question.orderingItems]
  );

  const cardBorder = grade
    ? grade.needsManualReview
      ? 'border-[#FBBF24]/35'
      : grade.isCorrect
      ? 'border-[#34D399]/40'
      : 'border-[#FB7185]/40'
    : 'border-white/[0.08]';

  return (
    <article className={`rounded-2xl border bg-[#050A18] p-4 sm:p-5 space-y-3.5 ${cardBorder}`}>
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-lg bg-[#2E7CF6]/15 px-2 font-mono font-bold text-[#2E7CF6] nb-tabular">
            {index + 1}
          </span>
          <span className="text-[#A8B6D8]">{QUESTION_TYPE_LABELS[question.type]}</span>
        </div>

        <div className="flex items-center gap-2 nb-tabular">
          <span className="font-semibold text-[#FBBF24]">
            {question.points} {question.points === 1 ? 'درجة' : 'درجات'}
          </span>
          {grade && (
            <span
              className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 font-bold ${
                grade.needsManualReview
                  ? 'bg-[#FBBF24]/15 text-[#FBBF24]'
                  : grade.isCorrect
                  ? 'bg-[#34D399]/15 text-[#34D399]'
                  : 'bg-[#FB7185]/15 text-[#FB7185]'
              }`}
            >
              {grade.needsManualReview ? (
                'قيد التصحيح اليدوي'
              ) : grade.isCorrect ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{grade.earned}/{grade.max}</span>
                </>
              ) : (
                <>
                  <XCircle className="h-3.5 w-3.5" />
                  <span>{grade.earned}/{grade.max}</span>
                </>
              )}
            </span>
          )}
        </div>
      </div>

      {/* Prompt + Math/OMML + Image */}
      <RichMathContent
        text={question.prompt}
        omml={question.promptOmml}
        mediaUrl={question.mediaUrl}
        className="text-sm font-semibold text-[#F4F7FF]"
      />

      {/* Input Controls by Question Type */}
      {(question.type === 'mcq_single' || question.type === 'true_false') && (
        <div className="grid gap-2 sm:grid-cols-2">
          {(question.options || []).map((opt) => {
            const selected = String(value ?? '') === opt.id;
            const isCorrectOpt = Boolean(opt.isCorrect || question.correctAnswer === opt.id);
            let cls = 'border-white/10 bg-[#0A1226] text-[#F4F7FF] hover:border-[#2E7CF6]/45';
            if (showSolution && isCorrectOpt) {
              cls = 'border-[#34D399]/60 bg-[#34D399]/12 text-[#F4F7FF]';
            } else if (showSolution && selected && !isCorrectOpt) {
              cls = 'border-[#FB7185]/60 bg-[#FB7185]/12 text-[#F4F7FF]';
            } else if (selected) {
              cls = 'border-[#2E7CF6] bg-[#2E7CF6]/15 text-[#F4F7FF]';
            }
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                onClick={() => onChange?.(opt.id)}
                className={`flex items-start gap-2.5 rounded-xl border p-3 text-right text-xs transition-colors cursor-pointer disabled:cursor-default ${cls}`}
              >
                <span
                  className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border ${
                    selected ? 'border-[#2E7CF6] bg-[#2E7CF6]' : 'border-white/25'
                  }`}
                >
                  {selected && <span className="h-1.5 w-1.5 rounded-full bg-[#050A18]" />}
                </span>
                <div className="min-w-0 flex-1">
                  <RichMathContent text={opt.text} omml={opt.omml} mediaUrl={opt.mediaUrl} />
                </div>
              </button>
            );
          })}
        </div>
      )}

      {question.type === 'mcq_multi' && (
        <div className="space-y-1.5">
          <div className="text-[12px] text-[#A8B6D8]">يمكنك اختيار أكثر من إجابة صحيحة:</div>
          <div className="grid gap-2 sm:grid-cols-2">
            {(question.options || []).map((opt) => {
              const arr = Array.isArray(value) ? value.map(String) : [];
              const selected = arr.includes(opt.id);
              const correctSet = Array.isArray(question.correctAnswer)
                ? question.correctAnswer.map(String)
                : [];
              const isCorrectOpt = Boolean(opt.isCorrect || correctSet.includes(opt.id));
              let cls = 'border-white/10 bg-[#0A1226] text-[#F4F7FF] hover:border-[#2E7CF6]/45';
              if (showSolution && isCorrectOpt) {
                cls = 'border-[#34D399]/60 bg-[#34D399]/12';
              } else if (showSolution && selected && !isCorrectOpt) {
                cls = 'border-[#FB7185]/60 bg-[#FB7185]/12';
              } else if (selected) {
                cls = 'border-[#2E7CF6] bg-[#2E7CF6]/15';
              }
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => {
                    if (!onChange) return;
                    const next = selected ? arr.filter((x) => x !== opt.id) : [...arr, opt.id];
                    onChange(next);
                  }}
                  className={`flex items-start gap-2.5 rounded-xl border p-3 text-right text-xs transition-colors cursor-pointer disabled:cursor-default ${cls}`}
                >
                  <span
                    className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded border ${
                      selected ? 'border-[#2E7CF6] bg-[#2E7CF6] text-[#050A18]' : 'border-white/25'
                    }`}
                  >
                    {selected && <span className="text-[12px] font-black">✓</span>}
                  </span>
                  <div className="min-w-0 flex-1">
                    <RichMathContent text={opt.text} omml={opt.omml} mediaUrl={opt.mediaUrl} />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {(question.type === 'fill_blank' || question.type === 'short_answer') && (
        <div>
          <input
            type="text"
            dir="auto"
            disabled={disabled}
            value={String(value ?? '')}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder={question.type === 'fill_blank' ? 'اكتب الكلمة أو العبارة الناقصة…' : 'اكتب إجابتك باختصار…'}
            className="h-10 w-full rounded-xl border border-white/15 bg-[#0A1226] px-3.5 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none disabled:opacity-75"
          />
        </div>
      )}

      {question.type === 'essay' && (
        <div>
          <textarea
            rows={4}
            dir="auto"
            disabled={disabled}
            value={String(value ?? '')}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder="اكتب إجابتك المقالية أو خطوات الحل بالتفصيل…"
            className="w-full rounded-xl border border-white/15 bg-[#0A1226] p-3 text-sm text-[#F4F7FF] placeholder:text-[#7286B3] focus:border-[#2E7CF6] focus:outline-none disabled:opacity-75"
          />
        </div>
      )}

      {question.type === 'numeric' && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="number"
            step="any"
            dir="ltr"
            disabled={disabled}
            value={value ?? ''}
            onChange={(e) => onChange?.(e.target.value)}
            placeholder="أدخل الناتج الرقمي…"
            className="nb-tabular h-10 w-56 rounded-xl border border-white/15 bg-[#0A1226] px-3.5 font-mono text-sm text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none disabled:opacity-75"
          />
          {question.correctAnswer?.unit && (
            <span className="rounded-lg border border-white/10 bg-[#0A1226] px-3 py-2 font-mono text-xs text-[#C9D6F5]">
              {question.correctAnswer.unit}
            </span>
          )}
        </div>
      )}

      {question.type === 'ordering' && (
        <div className="space-y-1.5">
          <div className="text-[12px] text-[#A8B6D8]">رتب العناصر التالية من الأعلى للأسفل باستخدام الأسهم:</div>
          <div className="space-y-1.5">
            {activeOrderIds.map((id, idx) => (
              <div
                key={id}
                className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#0A1226] px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono text-[#2E7CF6] nb-tabular">{idx + 1}.</span>
                  <div className="min-w-0">
                    <RichMathContent text={orderItemMap.get(id) || id} />
                  </div>
                </div>
                {!disabled && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveOrderItem(idx, -1)}
                      className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#2E7CF6] disabled:opacity-30 cursor-pointer"
                      title="تحريك لأعلى"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === activeOrderIds.length - 1}
                      onClick={() => moveOrderItem(idx, 1)}
                      className="grid h-7 w-7 place-items-center rounded-lg border border-white/10 bg-[#050A18] text-[#C9D6F5] hover:border-[#2E7CF6] disabled:opacity-30 cursor-pointer"
                      title="تحريك لأسفل"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {question.type === 'matching' && (
        <div className="space-y-2">
          {matchingPairs.map((pair: any, pIdx: number) => {
            const valMap = value && typeof value === 'object' ? value : {};
            const selectedRight = String(valMap[pair.id] ?? '');
            return (
              <div
                key={pair.id || pIdx}
                className="grid gap-2 rounded-xl border border-white/10 bg-[#0A1226] p-2.5 sm:grid-cols-2 sm:items-center"
              >
                <div className="text-xs font-semibold text-[#F4F7FF]">
                  <RichMathContent text={pair.left} />
                </div>
                <select
                  disabled={disabled}
                  value={selectedRight}
                  onChange={(e) => {
                    if (!onChange) return;
                    onChange({ ...valMap, [pair.id]: e.target.value });
                  }}
                  className="h-9 rounded-lg border border-white/15 bg-[#050A18] px-2.5 text-xs text-[#F4F7FF] focus:border-[#2E7CF6] focus:outline-none disabled:opacity-75"
                >
                  <option value="">— اختر المطابق —</option>
                  {rightChoices.map((rc, rIdx) => (
                    <option key={`${rIdx}-${rc}`} value={rc}>
                      {rc}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </div>
      )}

      {/* Solution & Explanation */}
      {showSolution && (
        <div className="rounded-xl border border-[#34D399]/25 bg-[#34D399]/8 p-3 text-xs space-y-1.5">
          {(question.type === 'fill_blank' || question.type === 'short_answer') && (
            <div>
              <span className="font-bold text-[#34D399]">الإجابة النموذجية: </span>
              <span className="text-[#F4F7FF]">
                {Array.isArray(question.correctAnswer)
                  ? question.correctAnswer.join(' / ')
                  : String(question.correctAnswer || '')}
              </span>
            </div>
          )}
          {question.type === 'numeric' && (
            <div className="nb-tabular">
              <span className="font-bold text-[#34D399]">القيمة الصحيحة: </span>
              <span dir="ltr" className="font-mono text-[#F4F7FF]">
                {question.correctAnswer?.value} {question.correctAnswer?.unit || ''}
              </span>
            </div>
          )}
          {question.type === 'essay' && question.correctAnswer && (
            <div>
              <span className="font-bold text-[#34D399]">نموذج الإجابة: </span>
              <RichMathContent text={String(question.correctAnswer)} className="mt-1 text-[#F4F7FF]" />
            </div>
          )}
          {question.explanation && (
            <div className="text-[#C9D6F5]">
              <span className="font-bold text-[#2E7CF6]">التفسير: </span>
              <RichMathContent text={question.explanation} className="inline" />
            </div>
          )}
          {grade?.comment && (
            <div className="text-[#FBBF24]">
              <span className="font-bold">ملاحظة المعلم: </span>
              <span>{grade.comment}</span>
            </div>
          )}
        </div>
      )}
    </article>
  );
};
