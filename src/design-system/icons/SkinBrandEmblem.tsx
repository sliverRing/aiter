import type { ChromeStyle } from '@/core/contracts/generated';

export interface SkinBrandEmblemProps {
  size?: number | undefined;
  chromeStyle?: ChromeStyle | undefined;
  className?: string | undefined;
}

const RADIUS_CLASS: Record<ChromeStyle, string> = {
  modern: 'rounded-[14px]',
  field: 'rounded-[6px]',
  ceramic: 'rounded-[6px]',
  frost: 'rounded-[9px]',
  moss: 'rounded-[9px]',
  dusk: 'rounded-[12px]',
  eink: 'rounded-[4px]',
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
          <path d="M5 4h22v24H5z" stroke="currentColor" strokeWidth="2" strokeLinejoin="miter" />
          <rect x="6" y="5" width="20" height="4" fill="var(--accent)" />
          <path d="M8 11.5h16" stroke="var(--accent-alt)" strokeWidth="2" />
          <path d="M9.5 16.5 15 20l-5.5 3.5" stroke="currentColor" strokeWidth="2.4" />
          <path
            d="M21.5 15.5 L23 19 L26.5 20.5 L23 22 L21.5 25.5 L20 22 L16.5 20.5 L20 19 Z"
            fill="var(--accent-alt)"
            className="emblem-cursor"
          />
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
          <rect x="1" y="1" width="14" height="1" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="1" y="14" width="14" height="1" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="1" y="2" width="1" height="12" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="14" y="2" width="1" height="12" fill="var(--accent-alt)" fillOpacity="0.65" />
          <rect x="3" y="5" width="2" height="2" />
          <rect x="5" y="7" width="2" height="2" />
          <rect x="3" y="9" width="2" height="2" />
          <g fill="var(--accent)" className="emblem-cursor">
            <rect x="10" y="6" width="1" height="5" />
            <rect x="8" y="8" width="5" height="1" />
            <rect x="9" y="7" width="3" height="3" fillOpacity="0.72" />
          </g>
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
          <polygon
            points="7,3 25,3 29,7 29,25 25,29 7,29 3,25 3,7"
            stroke="var(--accent)"
            strokeWidth="1.8"
            fill="var(--accent)"
            fillOpacity="0.08"
          />
          <path d="M8.5 11.5 14.5 16l-6 4.5" stroke="currentColor" strokeWidth="2.4" />
          <path
            d="M21 11.5 L22.3 15 L25.8 16.3 L22.3 17.6 L21 21.1 L19.7 17.6 L16.2 16.3 L19.7 15 Z"
            fill="var(--accent-alt)"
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
          <path d="m8.5 13 4.5 3-4.5 3" stroke="currentColor" strokeWidth="2.2" />
          <path
            d="M19.5 12.2 L20.6 15.1 L23.5 16.2 L20.6 17.3 L19.5 20.2 L18.4 17.3 L15.5 16.2 L18.4 15.1 Z"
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
            d="m9.5 12 5 4-5 4"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M20.5 12 Q21.2 15.6 24.5 16.2 Q21.2 16.8 20.5 20.4 Q19.8 16.8 16.5 16.2 Q19.8 15.6 20.5 12 Z"
            fill="var(--accent)"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'ceramic' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <rect
            x="3.5"
            y="3.5"
            width="25"
            height="25"
            rx="4"
            stroke="currentColor"
            strokeOpacity="0.24"
            strokeWidth="1.4"
            fill="var(--accent)"
            fillOpacity="0.05"
          />
          <circle cx="24" cy="8" r="1.8" fill="var(--accent-alt)" />
          <path
            d="m8.5 12.5 5 4-5 4"
            stroke="var(--accent)"
            strokeWidth="2.3"
            strokeLinecap="square"
          />
          <rect
            x="16.5"
            y="18.5"
            width="7"
            height="2"
            rx="0.8"
            fill="currentColor"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'field' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <polygon
            points="6,3.5 26,3.5 28.5,6 28.5,26 26,28.5 6,28.5 3.5,26 3.5,6"
            stroke="var(--accent-alt)"
            strokeOpacity="0.52"
            strokeWidth="1.4"
            fill="var(--accent-alt)"
            fillOpacity="0.06"
          />
          <circle cx="24" cy="8" r="2.1" fill="var(--accent)" className="emblem-cursor" />
          <path d="M7 8h8" stroke="var(--accent-alt)" strokeOpacity="0.55" strokeWidth="1.4" />
          <path
            d="m8.5 14 5.5 4.2-5.5 4.2"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="butt"
            strokeLinejoin="bevel"
          />
          <rect x="16.5" y="21" width="7.5" height="2.2" fill="var(--accent-alt)" />
        </svg>
      ) : null}

      {chromeStyle === 'frost' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <polygon
            points="16,3 28,9.5 28,22.5 16,29 4,22.5 4,9.5"
            stroke="var(--accent-alt)"
            strokeOpacity="0.45"
            strokeWidth="1.4"
            fill="var(--accent)"
            fillOpacity="0.07"
          />
          <path
            d="m9.5 12 5.5 4-5.5 4"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="miter"
          />
          <polygon
            points="20.5,11.5 24,16 20.5,20.5 17,16"
            fill="var(--accent)"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'moss' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <rect
            x="4"
            y="4"
            width="24"
            height="24"
            rx="6"
            stroke="var(--accent)"
            strokeOpacity="0.45"
            strokeWidth="1.4"
            fill="var(--accent)"
            fillOpacity="0.07"
          />
          <path
            d="m9 12 5.5 4-5.5 4"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M17.5 20.5C17.5 15 20.8 11.8 25 11.8c0 4.2-3.2 8.7-7.5 8.7Z"
            fill="var(--accent)"
            className="emblem-cursor"
          />
          <circle cx="23.5" cy="9" r="1.4" fill="var(--accent-alt)" />
        </svg>
      ) : null}

      {chromeStyle === 'dusk' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <circle
            cx="16"
            cy="16"
            r="12"
            stroke="var(--accent)"
            strokeOpacity="0.42"
            strokeWidth="1.35"
            fill="var(--accent)"
            fillOpacity="0.06"
          />
          <path
            d="m9.5 12 5.5 4-5.5 4"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M20.5 11 Q21.3 15.2 25.5 16 Q21.3 16.8 20.5 21 Q19.7 16.8 15.5 16 Q19.7 15.2 20.5 11 Z"
            fill="var(--accent-alt)"
            className="emblem-cursor"
          />
        </svg>
      ) : null}

      {chromeStyle === 'eink' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <rect
            x="4"
            y="4"
            width="24"
            height="24"
            stroke="currentColor"
            strokeOpacity="0.55"
            strokeWidth="1.4"
          />
          <rect
            x="21.5"
            y="6.5"
            width="4"
            height="4"
            fill="var(--accent)"
            className="emblem-cursor"
          />
          <path
            d="m8.5 12.5 5.5 4-5.5 4"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="butt"
            strokeLinejoin="miter"
          />
          <rect x="16" y="19.2" width="7" height="2" fill="var(--accent-alt)" />
        </svg>
      ) : null}

      {chromeStyle === 'modern' ? (
        <svg
          width={innerSize}
          height={innerSize}
          viewBox="0 0 32 32"
          fill="none"
          aria-hidden="true"
          className="relative z-10 text-primary"
        >
          <path
            d="m7.5 10.5 6.5 5.5-6.5 5.5"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M21 10.5 Q22 15.4 26.8 16.4 Q22 17.4 21 22.3 Q20 17.4 15.2 16.4 Q20 15.4 21 10.5 Z"
            fill="var(--accent-alt)"
            className="emblem-cursor"
          />
        </svg>
      ) : null}
    </div>
  );
}
