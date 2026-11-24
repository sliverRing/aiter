import type { ChromeStyle } from '@/core/contracts/generated';

export interface SkinAmbientStageProps {
  variant?: 'hero' | 'subtle' | 'workspace' | undefined;
  chromeStyle?: ChromeStyle | undefined;
  fxEnabled?: boolean | undefined;
}

export function SkinAmbientStage({
  variant = 'hero',
  chromeStyle = 'modern',
  fxEnabled = true,
}: SkinAmbientStageProps) {
  const isHero = variant === 'hero';
  const isWorkspace = variant === 'workspace';
  const stageOpacity = isHero ? 'opacity-100' : isWorkspace ? 'opacity-90' : 'opacity-45';

  return (
    <div
      aria-hidden="true"
      className={[
        'pointer-events-none absolute inset-0 overflow-hidden select-none',
        isWorkspace ? 'z-30' : '',
        stageOpacity,
      ].join(' ')}
    >
      {!isWorkspace || chromeStyle === 'pixel' ? (
        <div className="ambient-grid absolute inset-0" />
      ) : null}

      {!isWorkspace ? (
        <>
          <div
            className={[
              'ambient-orb-primary absolute rounded-full blur-3xl',
              isHero
                ? '-top-44 left-1/2 h-[380px] w-[760px] -translate-x-1/2'
                : '-top-36 left-1/2 h-[260px] w-[520px] -translate-x-1/2',
            ].join(' ')}
          />
          <div
            className={[
              'ambient-orb-secondary absolute rounded-full blur-3xl',
              isHero
                ? '-bottom-48 left-1/2 h-[280px] w-[660px] -translate-x-1/2'
                : '-bottom-36 left-1/2 h-[200px] w-[420px] -translate-x-1/2',
            ].join(' ')}
          />
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'arcade' ? (
        <>
          {!isWorkspace ? <div className="absolute inset-x-4 top-3 h-[2px] bg-accent/25" /> : null}
          <div className="absolute right-4 bottom-2.5 flex items-center gap-2 opacity-40">
            <span className="h-[2px] w-4 bg-accent" />
            <span className="h-[2px] w-4 bg-accent-alt" />
            <span className="font-display text-[9px] font-bold tracking-widest text-accent">
              1P
            </span>
          </div>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'pixel' ? (
        <>
          <svg
            width="6"
            height="6"
            viewBox="0 0 6 6"
            shapeRendering="crispEdges"
            className="absolute top-2 left-2 text-accent opacity-50"
            aria-hidden="true"
          >
            <title>Pixel top-left</title>
            <rect x="0" y="0" width="6" height="2" fill="currentColor" />
            <rect x="0" y="2" width="2" height="4" fill="currentColor" />
          </svg>
          <svg
            width="6"
            height="6"
            viewBox="0 0 6 6"
            shapeRendering="crispEdges"
            className="absolute top-2 right-2 text-accent-alt opacity-50"
            aria-hidden="true"
          >
            <title>Pixel top-right</title>
            <rect x="0" y="0" width="6" height="2" fill="currentColor" />
            <rect x="4" y="2" width="2" height="4" fill="currentColor" />
          </svg>
          <svg
            width="6"
            height="6"
            viewBox="0 0 6 6"
            shapeRendering="crispEdges"
            className="absolute bottom-2 left-2 text-accent-alt opacity-50"
            aria-hidden="true"
          >
            <title>Pixel bottom-left</title>
            <rect x="0" y="0" width="2" height="4" fill="currentColor" />
            <rect x="0" y="4" width="6" height="2" fill="currentColor" />
          </svg>
          <svg
            width="6"
            height="6"
            viewBox="0 0 6 6"
            shapeRendering="crispEdges"
            className="absolute right-2 bottom-2 text-accent opacity-50"
            aria-hidden="true"
          >
            <title>Pixel bottom-right</title>
            <rect x="4" y="0" width="2" height="4" fill="currentColor" />
            <rect x="0" y="4" width="6" height="2" fill="currentColor" />
          </svg>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'neon' ? (
        <>
          <div className="absolute inset-x-0 top-0 h-[1px] bg-gradient-to-r from-accent via-accent-alt to-accent opacity-45" />
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            className="absolute top-2 left-2 opacity-45"
            aria-hidden="true"
          >
            <title>HUD top-left</title>
            <path d="M1 11V1h10" stroke="var(--accent)" strokeWidth="1.4" />
          </svg>
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            className="absolute top-2 right-2 opacity-45"
            aria-hidden="true"
          >
            <title>HUD top-right</title>
            <path d="M1 1h10v10" stroke="var(--accent-alt)" strokeWidth="1.4" />
          </svg>
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            className="absolute bottom-2 left-2 opacity-45"
            aria-hidden="true"
          >
            <title>HUD bottom-left</title>
            <path d="M1 1v10h10" stroke="var(--accent-alt)" strokeWidth="1.4" />
          </svg>
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            className="absolute right-2 bottom-2 opacity-45"
            aria-hidden="true"
          >
            <title>HUD bottom-right</title>
            <path d="M11 1v10H1" stroke="var(--accent)" strokeWidth="1.4" />
          </svg>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'crt' && !isWorkspace ? (
        <svg
          className="absolute inset-0 h-full w-full text-accent-alt opacity-15"
          fill="none"
          aria-hidden="true"
        >
          <title>CRT calibration reticle</title>
          <line x1="50%" y1="12%" x2="50%" y2="88%" stroke="currentColor" strokeDasharray="2 6" />
          <line x1="12%" y1="50%" x2="88%" y2="50%" stroke="currentColor" strokeDasharray="2 6" />
        </svg>
      ) : null}

      {fxEnabled && chromeStyle === 'paper' && !isWorkspace ? (
        <div className="absolute inset-4 rounded-[6px] border border-subtle opacity-60" />
      ) : null}

      <div className="crt-scanlines absolute inset-0" />
    </div>
  );
}
