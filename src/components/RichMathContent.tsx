import React, { useMemo, useState } from 'react';
import katex from 'katex';
import { Code2, Sigma, Sparkles, X } from 'lucide-react';
import { isSafeMediaUrl } from '../lib/media-sanitizer';
import { convertOmmlToLatex, extractMixedMathSegments } from '../lib/omml-to-latex';

interface RichMathContentProps {
  text?: string | null;
  omml?: string | null;
  mediaUrl?: string | null;
  className?: string;
  imageClassName?: string;
}

export const RichMathContent: React.FC<RichMathContentProps> = ({
  text,
  omml,
  mediaUrl,
  className = '',
  imageClassName = 'mt-2 max-h-64 max-w-full rounded-xl border border-white/10 bg-[#050A18] object-contain p-1'
}) => {
  const segments = useMemo(() => extractMixedMathSegments(text || '', omml), [text, omml]);
  const safeImg = isSafeMediaUrl(mediaUrl) ? mediaUrl!.trim() : '';

  return (
    <div className={`space-y-1.5 ${className}`}>
      {segments.length > 0 && (
        <div className="whitespace-pre-wrap leading-relaxed break-words">
          {segments.map((seg, idx) => {
            if (seg.kind === 'text') {
              return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
            }
            let renderedHtml = '';
            try {
              renderedHtml = katex.renderToString(seg.tex, {
                displayMode: seg.display,
                throwOnError: false,
                strict: false,
                trust: false
              });
            } catch {
              renderedHtml = '';
            }
            if (!renderedHtml) {
              return (
                <code key={idx} dir="ltr" className="mx-1 rounded bg-white/10 px-1.5 py-0.5 font-mono text-xs">
                  {seg.tex}
                </code>
              );
            }
            return seg.display ? (
              <div
                key={idx}
                dir="ltr"
                className="my-2 overflow-x-auto rounded-lg bg-[#050A18]/60 px-3 py-2 text-center"
                dangerouslySetInnerHTML={{ __html: renderedHtml }}
              />
            ) : (
              <span
                key={idx}
                dir="ltr"
                className="mx-1 inline-block align-middle"
                dangerouslySetInnerHTML={{ __html: renderedHtml }}
              />
            );
          })}
        </div>
      )}

      {safeImg && (
        <div>
          <img
            src={safeImg}
            alt="مرفق السؤال"
            loading="lazy"
            className={imageClassName}
          />
        </div>
      )}
    </div>
  );
};

const QUICK_MATH_SNIPPETS: Array<{ label: string; tex: string }> = [
  { label: 'كسر', tex: '$\\frac{a}{b}$' },
  { label: 'جذر', tex: '$\\sqrt{x}$' },
  { label: 'أس', tex: '$x^{2}$' },
  { label: 'معامل سفلي', tex: '$v_{0}$' },
  { label: 'متجه', tex: '$\\vec{F}$' },
  { label: 'نيوتن 2', tex: '$F = m \\cdot a$' },
  { label: 'طاقة الحركة', tex: '$KE = \\frac{1}{2}mv^2$' },
  { label: 'أوم', tex: '$V = I \\cdot R$' },
  { label: 'دلتا', tex: '$\\Delta x$' },
  { label: 'تكامل', tex: '$\\int_{a}^{b} f(x)\\,dx$' },
  { label: 'مجموع', tex: '$\\sum_{i=1}^{n} x_i$' },
  { label: 'زاوية ثيتا', tex: '$\\theta$' }
];

export const MathEquationHelperBar: React.FC<{
  onInsertLatex: (snippet: string) => void;
  ommlValue?: string;
  onChangeOmml?: (nextOmml: string) => void;
}> = ({ onInsertLatex, ommlValue, onChangeOmml }) => {
  const [showOmmlBox, setShowOmmlBox] = useState(false);
  const [ommlDraft, setOmmlDraft] = useState(ommlValue || '');

  const convertedPreview = useMemo(() => convertOmmlToLatex(ommlDraft), [ommlDraft]);

  return (
    <div className="rounded-xl border border-white/10 bg-[#050A18]/70 p-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="inline-flex items-center gap-1.5 font-bold text-[#2E7CF6]">
          <Sigma className="h-3.5 w-3.5" />
          <span>إدراج رموز ومعادلات الفيزياء والرياضيات (LaTeX & OMML)</span>
        </span>
        <button
          type="button"
          onClick={() => setShowOmmlBox((v) => !v)}
          className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[12px] font-semibold cursor-pointer ${
            showOmmlBox
              ? 'border-[#34D399]/50 bg-[#34D399]/15 text-[#34D399]'
              : 'border-white/10 bg-[#0A1226] text-[#C9D6F5] hover:border-[#2E7CF6]/40'
          }`}
        >
          <Code2 className="h-3 w-3" />
          <span>لصق معادلة Word OMML</span>
        </button>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {QUICK_MATH_SNIPPETS.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => onInsertLatex(s.tex)}
            className="rounded-lg border border-white/10 bg-[#0A1226] px-2 py-1 text-[12px] text-[#F4F7FF] hover:border-[#2E7CF6]/50 hover:text-[#2E7CF6] cursor-pointer"
            title={s.tex}
          >
            {s.label}
          </button>
        ))}
      </div>

      {showOmmlBox && (
        <div className="rounded-xl border border-[#34D399]/30 bg-[#121725] p-3 space-y-2">
          <div className="flex items-center justify-between text-[12px] text-[#A8B6D8]">
            <span>الصق كود OMML (مثل &lt;m:oMath&gt;...&lt;/m:oMath&gt;) لتحويله فوراً أو إرفاقه بالسؤال:</span>
            <button
              type="button"
              onClick={() => setShowOmmlBox(false)}
              className="text-[#A8B6D8] hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <textarea
            dir="ltr"
            rows={3}
            value={ommlDraft}
            onChange={(e) => {
              setOmmlDraft(e.target.value);
              onChangeOmml?.(e.target.value);
            }}
            placeholder='<m:oMath><m:f><m:num><m:r><m:t>F</m:t></m:r></m:num><m:den><m:r><m:t>m</m:t></m:r></m:den></m:f></m:oMath>'
            className="w-full rounded-lg border border-white/10 bg-[#050A18] p-2 font-mono text-[12px] text-[#F4F7FF] focus:border-[#34D399] focus:outline-none"
          />
          {convertedPreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#050A18] px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <Sparkles className="h-3.5 w-3.5 text-[#34D399]" />
                <span className="text-[#A8B6D8]">معاينة:</span>
                <RichMathContent text={`$${convertedPreview}$`} />
              </div>
              <button
                type="button"
                onClick={() => {
                  onInsertLatex(`$${convertedPreview}$`);
                  if (!onChangeOmml) setOmmlDraft('');
                  setShowOmmlBox(false);
                }}
                className="rounded-lg bg-[#34D399] px-2.5 py-1 text-[12px] font-bold text-[#06231A] cursor-pointer"
              >
                إدراج في نص السؤال
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
