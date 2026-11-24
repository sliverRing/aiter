import type { ChromeStyle } from '@/core/contracts/generated';

export interface SkinBrandEmblemProps {
  size?: number | undefined;
  chromeStyle?: ChromeStyle | undefined;
  className?: string | undefined;
}

const RADIUS_CLASS: Record<ChromeStyle, string> = {
  modern: 'rounded-[14px]',
  arcade: 'rounded-[6px]',
  pixel: 'rounded-[2px]',
  neon: 'rounded-[6px]',
  crt: 'rounded-[6px]',
  paper: 'rounded-[10px]',
};

export function SkinBrandEmblem({
  size = 60,
  chromeStyle = 'modern',
  className,
}: SkinBrandEmblemProps) {
  const innerSize = Math.round(size * 0.62);

  return (
    <div
      style={{ width: `${size}px`, height: `${size}px` }}
      className={[
        'skin-brand-emblem relative inline-flex shrink-0 items-center justify-center overflow-hidden bg-surface select-none',
        RADIUS_CLASS[chromeStyle],
        className ?? '',
      ].join(' ')}
    >
      {chromeStyle === 'arcade' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI Arcade</title>
          <path d="M5 4h22v24H5z" stroke="currentColor" strokeWidth="2" strokeLinejoin="miter" />
          <rect x="6" y="5" width="20" height="4" fill="var(--accent)" />
          <path d="M8 11.5h16" stroke="var(--accent-alt)" strokeWidth="2" />
          <path d="M9.5 16.5 15 20l-5.5 3.5" stroke="currentColor" strokeWidth="2.4" />
          <rect x="17" y="21.5" width="6.5" height="2.4" fill="var(--accent-alt)" />
        </svg>
      ) : null}

      {chromeStyle === 'pixel' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 16 16"
          fill="currentColor"
          shapeRendering="crispEdges"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI Pixel</title>
          <rect x="1" y="1" width="14" height="1" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="1" y="14" width="14" height="1" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="1" y="2" width="1" height="12" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="14" y="2" width="1" height="12" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="4" y="5" width="2" height="2" />
          <rect x="6" y="7" width="2" height="2" />
          <rect x="4" y="9" width="2" height="2" />
          <rect x="9" y="10" width="4" height="2" fill="var(--accent)" className="emblem-cursor" />
        </svg>
      ) : null}

      {chromeStyle === 'neon' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI Neon</title>
          <polygon
            points="7,3 25,3 29,7 29,25 25,29 7,29 3,25 3,7"
            stroke="var(--accent)"
            strokeWidth="1.8"
            fill="var(--accent)"
            fillOpacity="0.08"
          />
          <path d="M9.5 11.5 15.5 16l-6 4.5" stroke="currentColor" strokeWidth="2.4" />
          <line
            x1="17.5"
            y1="21"
            x2="23.5"
            y2="21"
            stroke="var(--accent-alt)"
            strokeWidth="2.6"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'crt' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI CRT</title>
          <rect
            x="3.5"
            y="5"
            width="25"
            height="22"
            rx="3"
            stroke="var(--accent-alt)"
            strokeWidth="1.8"
            fill="var(--accent)"
            fillOpacity="0.08"
          />
          <path d="M7.5 11h17M7.5 21h17" stroke="var(--accent-alt)" strokeOpacity="0.22" />
          <path d="m9.5 13 4.5 3-4.5 3" stroke="currentColor" strokeWidth="2.2" />
          <rect
            x="16.5"
            y="14"
            width="3.5"
            height="4"
            fill="var(--accent-alt)"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'paper' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI Paper</title>
          <rect
            x="4"
            y="4"
            width="24"
            height="24"
            rx="4"
            stroke="currentColor"
            strokeOpacity="0.28"
            strokeWidth="1.4"
          />
          <rect
            x="6.5"
            y="6.5"
            width="19"
            height="19"
            rx="2.5"
            stroke="var(--accent)"
            strokeOpacity="0.55"
            strokeWidth="1"
          />
          <path
            d="m10 12 5.5 4-5.5 4"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line
            x1="17"
            y1="20"
            x2="22"
            y2="20"
            stroke="var(--accent)"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      ) : null}

      {chromeStyle === 'modern' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <title>AICLI</title>
          <path d="m8.5 10.5 7 5.5-7 5.5" />
          <line x1="17.5" y1="21.5" x2="24" y2="21.5" className="emblem-cursor text-accent-alt" />
        </svg>
      ) : null}
    </div>
  );
}
