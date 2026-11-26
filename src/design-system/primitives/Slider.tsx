import type { CSSProperties } from 'react';

export interface SliderProps {
  value: number;
  min: number;
  max: number;
  step?: number | undefined;
  disabled?: boolean | undefined;
  ariaLabel: string;
  onChange: (next: number) => void;
  className?: string | undefined;
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  disabled = false,
  ariaLabel,
  onChange,
  className,
}: SliderProps) {
  const span = Math.max(0.0001, max - min);
  const pct = Math.min(100, Math.max(0, ((value - min) / span) * 100));
  const trackStyle = { '--slider-pct': `${pct.toFixed(2)}%` } as CSSProperties;

  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      style={trackStyle}
      onChange={(e) => onChange(Number(e.target.value))}
      className={[
        'skin-slider w-full cursor-pointer disabled:cursor-not-allowed disabled:opacity-45',
        className ?? '',
      ].join(' ')}
    />
  );
}
