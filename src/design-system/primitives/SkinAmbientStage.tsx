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
  const stageOpacity = isHero ? 'opacity-100' : isWorkspace ? 'opacity-90' : 'opacity-60';

  return (
    <div
      aria-hidden="true"
      className={[
        'skin-stage-frame pointer-events-none absolute inset-0 overflow-hidden select-none',
        isWorkspace ? 'z-[5]' : '',
        stageOpacity,
      ].join(' ')}
    >
      {chromeStyle === 'pixel' || (isHero && chromeStyle === 'modern') ? (
        <div className="ambient-grid absolute inset-0" />
      ) : null}

      {fxEnabled && chromeStyle === 'modern' && !isWorkspace ? (
        <>
          <div className="absolute inset-x-12 top-3 h-[1px] bg-gradient-to-r from-transparent via-accent-alt/25 to-transparent" />
          <div className="absolute inset-x-24 bottom-3 h-[1px] bg-gradient-to-r from-transparent via-accent/20 to-transparent" />
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'ceramic' && !isWorkspace ? (
        <>
          <div className="ceramic-vernier-scale absolute inset-x-6 top-2.5 h-[3px] opacity-65" />
          <div className="absolute top-2.5 left-3 flex items-center gap-1 opacity-80">
            <span className="h-1.5 w-1.5 rounded-[1px] bg-accent" />
            <span className="h-1.5 w-1.5 rounded-full bg-accent-alt" />
          </div>
          <div className="absolute right-3 bottom-2.5 flex items-center gap-1 opacity-60">
            <span className="h-[1px] w-3 bg-accent/55" />
            <span className="h-1.5 w-[2px] bg-accent-alt" />
          </div>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'field' && !isWorkspace ? (
        <>
          <div className="field-vernier-scale absolute inset-x-6 top-2.5 h-[3px] opacity-55" />
          <div className="absolute top-2.5 left-3 flex items-center gap-1 opacity-75">
            <span className="h-1.5 w-1.5 rounded-[1px] bg-accent" />
            <span className="h-[1px] w-3 bg-accent-alt/60" />
          </div>
          <div className="absolute right-3 bottom-2.5 flex items-center gap-1 opacity-55">
            <span className="h-[1px] w-3 bg-accent-alt/60" />
            <span className="h-1.5 w-[2px] bg-accent-alt" />
          </div>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'arcade' && !isWorkspace ? (
        <div className="arcade-metal-bar absolute inset-x-5 top-3 h-[4px] rounded-[2px]" />
      ) : null}

      {fxEnabled && chromeStyle === 'pixel' ? (
        <>
          {!isWorkspace ? (
            <div className="pixel-checker-trim absolute inset-x-4 top-2.5 h-[4px] opacity-65" />
          ) : null}
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            shapeRendering="crispEdges"
            className="absolute top-2 left-2 text-accent opacity-65"
            aria-hidden="true"
          >
            <rect x="0" y="0" width="8" height="2" fill="currentColor" />
            <rect x="0" y="2" width="2" height="6" fill="currentColor" />
            <rect x="4" y="4" width="2" height="2" fill="currentColor" />
          </svg>
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            shapeRendering="crispEdges"
            className="absolute top-2 right-2 text-accent-alt opacity-65"
            aria-hidden="true"
          >
            <rect x="0" y="0" width="8" height="2" fill="currentColor" />
            <rect x="6" y="2" width="2" height="6" fill="currentColor" />
            <rect x="2" y="4" width="2" height="2" fill="currentColor" />
          </svg>
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            shapeRendering="crispEdges"
            className="absolute bottom-2 left-2 text-accent-alt opacity-65"
            aria-hidden="true"
          >
            <rect x="0" y="0" width="2" height="6" fill="currentColor" />
            <rect x="0" y="6" width="8" height="2" fill="currentColor" />
            <rect x="4" y="2" width="2" height="2" fill="currentColor" />
          </svg>
          <svg
            width="8"
            height="8"
            viewBox="0 0 8 8"
            shapeRendering="crispEdges"
            className="absolute right-2 bottom-2 text-accent opacity-65"
            aria-hidden="true"
          >
            <rect x="6" y="0" width="2" height="6" fill="currentColor" />
            <rect x="0" y="6" width="8" height="2" fill="currentColor" />
            <rect x="2" y="2" width="2" height="2" fill="currentColor" />
          </svg>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'neon' && !isWorkspace ? (
        <>
          <div className="neon-hud-ruler absolute inset-x-0 top-0 h-[5px] opacity-55" />
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            className="absolute top-2.5 left-2.5 opacity-55"
            aria-hidden="true"
          >
            <path d="M1 12V3l2-2h9" stroke="var(--accent)" strokeWidth="1.25" />
          </svg>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            className="absolute top-2.5 right-2.5 opacity-55"
            aria-hidden="true"
          >
            <path d="M1 1h10l2 2v9" stroke="var(--accent-alt)" strokeWidth="1.25" />
          </svg>
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            className="absolute bottom-2.5 left-2.5 opacity-55"
            aria-hidden="true"
          >
            <path d="M1 2v9l2 2h9" stroke="var(--accent-alt)" strokeWidth="1.25" />
          </svg>
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'crt' ? (
        <>
          <div className="crt-optical-frame absolute inset-0" />
          {!isWorkspace ? (
            <svg
              className="absolute inset-0 h-full w-full text-accent-alt opacity-15"
              fill="none"
              aria-hidden="true"
            >
              <line
                x1="50%"
                y1="10%"
                x2="50%"
                y2="90%"
                stroke="currentColor"
                strokeDasharray="2 6"
              />
              <line
                x1="10%"
                y1="50%"
                x2="90%"
                y2="50%"
                stroke="currentColor"
                strokeDasharray="2 6"
              />
            </svg>
          ) : null}
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'paper' && !isWorkspace ? (
        <>
          <div className="absolute inset-3.5 rounded-[5px] border border-subtle opacity-65" />
          <div className="absolute top-5 right-6 flex items-center gap-1 opacity-75">
            <span className="h-3 w-[2px] bg-accent" />
            <span className="h-3 w-[1px] bg-accent-alt/70" />
          </div>
        </>
      ) : null}

      {fxEnabled &&
      (chromeStyle === 'frost' || chromeStyle === 'moss' || chromeStyle === 'dusk') &&
      !isWorkspace ? (
        <>
          <div className="absolute inset-x-10 top-2.5 h-[1px] bg-gradient-to-r from-transparent via-accent/35 to-transparent" />
          <div className="absolute inset-x-20 bottom-2.5 h-[1px] bg-gradient-to-r from-transparent via-accent-alt/25 to-transparent" />
        </>
      ) : null}

      {fxEnabled && chromeStyle === 'eink' && !isWorkspace ? (
        <>
          <div className="absolute inset-3 border border-subtle opacity-80" />
          <span className="absolute top-4 right-5 h-2 w-2 bg-accent opacity-80" />
        </>
      ) : null}

      <div className="crt-scanlines absolute inset-0" />
    </div>
  );
}
