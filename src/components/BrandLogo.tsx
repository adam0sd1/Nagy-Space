import React from 'react';

export const BRAND_NAME = 'Nagy-Space';
export const BRAND_FULL_TITLE = 'Nagy-Space — رحلة البطل في مدار الفيزياء';
/** Brand olive (lime-olive of the homepage journey path) — logo icon + "-Space" everywhere. */
export const BRAND_OLIVE = '#a3e635';
export const BRAND_OLIVE_SOFT = '#d9f99d';

interface BrandLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  showWordmark?: boolean;
  showSubtitle?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLogoProps['size']>, { icon: number; title: string }> = {
  xs: { icon: 20, title: 'text-sm' },
  sm: { icon: 26, title: 'text-lg' },
  md: { icon: 32, title: 'text-xl' },
  lg: { icon: 40, title: 'text-2xl' }
};

export const BrandLogo: React.FC<BrandLogoProps> = ({
  size = 'sm',
  showWordmark = true,
  showSubtitle = false,
  className = ''
}) => {
  const cfg = SIZE_CLASSES[size];

  return (
    <span className={`inline-flex items-center gap-2.5 select-none ${className}`}>
      <svg
        width={cfg.icon}
        height={cfg.icon}
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className="shrink-0" style={{ color: BRAND_OLIVE }}
      >
        <rect x="3" y="4" width="18" height="14" rx="2.5" stroke="currentColor" strokeWidth="1.9" />
        <path d="M8 21h8M12 18v3" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        <path d="M7.5 13c1.5-3 3-3 4.5 0s3 1 4.5-3" stroke={BRAND_OLIVE_SOFT} strokeWidth="1.9" strokeLinecap="round" />
      </svg>
      {showWordmark && (
        <span className="flex flex-col leading-none">
          <span
            dir="ltr"
            className={`font-bold tracking-tight text-[#F4F7FF] whitespace-nowrap ${cfg.title}`}
            style={{ fontFamily: "'Cairo', sans-serif" }}
          >
            Nagy<span className="font-normal" style={{ color: BRAND_OLIVE }}>-Space</span>
          </span>
          {showSubtitle && (
            <span className="mt-1 text-xs font-medium text-[#A8B6D8] whitespace-nowrap">
              رحلة البطل في مدار الفيزياء
            </span>
          )}
        </span>
      )}
    </span>
  );
};
