import type { ReactNode } from 'react';

export interface SegmentedOption<T extends string = string> {
  id: T;
  label: ReactNode;
  title?: string | undefined;
  badge?: ReactNode | undefined;
  disabled?: boolean | undefined;
}

export interface SegmentedControlProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel?: string | undefined;
  fullWidth?: boolean | undefined;
  size?: 'sm' | 'md' | undefined;
  className?: string | undefined;
}

export function SegmentedControl<T extends string = string>({
  value,
  options,
  onChange,
  ariaLabel,
  fullWidth = false,
  size = 'sm',
  className,
}: SegmentedControlProps<T>) {
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value),
  );
  const count = Math.max(1, options.length);

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={[
        'skin-segmented-track relative grid items-center rounded-skin-sm p-0.5 select-none',
        fullWidth ? 'w-full' : 'inline-grid',
        size === 'sm' ? 'h-[26px] text-[11px]' : 'h-[30px] text-[12px]',
        className ?? '',
      ].join(' ')}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="skin-segmented-thumb pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-skin-sm transition-transform duration-150"
        style={{
          width: `calc((100% - 4px) / ${count})`,
          transform: `translateX(calc(${activeIdx} * 100%))`,
        }}
      />
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={opt.disabled}
            data-active={active ? 'true' : 'false'}
            data-tooltip={opt.title}
            onClick={() => {
              if (!opt.disabled) onChange(opt.id);
            }}
            className={[
              'skin-segmented-btn relative z-10 inline-flex h-full cursor-pointer items-center justify-center gap-1 px-2 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45',
              active ? 'text-primary' : 'text-secondary hover:text-primary',
            ].join(' ')}
          >
            <span className="truncate">{opt.label}</span>
            {opt.badge}
          </button>
        );
      })}
    </div>
  );
}
