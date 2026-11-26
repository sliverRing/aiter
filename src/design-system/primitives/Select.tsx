import { type KeyboardEvent, useId, useRef, useState } from 'react';

import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import { FloatingMenu } from './FloatingMenu';

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean | undefined;
}

export interface SelectProps<T extends string = string> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  ariaLabel?: string | undefined;
  title?: string | undefined;
  size?: 'sm' | 'md' | undefined;
  className?: string | undefined;
  menuClassName?: string | undefined;
}

export function Select<T extends string = string>({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  ariaLabel,
  title,
  size = 'md',
  className,
  menuClassName,
}: SelectProps<T>) {
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();
  const [open, setOpen] = useState(false);

  const selected = options.find((o) => o.value === value);
  const enabledOptions = options.filter((o) => !o.disabled);

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      if (enabledOptions.length === 0) return;
      const curIdx = enabledOptions.findIndex((o) => o.value === value);
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx =
        curIdx < 0 ? 0 : (curIdx + step + enabledOptions.length) % enabledOptions.length;
      const nextOpt = enabledOptions[nextIdx];
      if (nextOpt) onChange(nextOpt.value);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setOpen((prev) => !prev);
    }
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        // biome-ignore lint/a11y/useSemanticElements: custom skinned combobox trigger
        role="combobox"
        aria-expanded={open}
        aria-controls={listboxId}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        data-tooltip={title}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleKeyDown}
        className={[
          'skin-input flex items-center justify-between gap-1.5 text-left text-primary outline-none cursor-pointer disabled:cursor-not-allowed disabled:opacity-45 select-none',
          size === 'sm' ? 'h-[24px] px-2 text-[11px]' : 'h-[30px] px-2.5 text-[12px]',
          className ?? '',
        ].join(' ')}
      >
        <span className={selected ? 'min-w-0 truncate' : 'min-w-0 truncate text-muted'}>
          {selected?.label ?? placeholder ?? value}
        </span>
        <SkinIcon name="chevron-down" size={14} packId={packId} className="shrink-0 text-muted" />
      </button>

      <FloatingMenu
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        matchAnchorWidth
        // biome-ignore lint/a11y/useSemanticElements: floating portal listbox
        role="listbox"
        ariaLabel={ariaLabel}
        className={['max-h-[240px] overflow-y-auto', menuClassName ?? ''].join(' ')}
      >
        <div id={listboxId}>
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                // biome-ignore lint/a11y/useSemanticElements: custom option item inside portal listbox
                role="option"
                aria-selected={active}
                disabled={opt.disabled}
                onClick={() => {
                  if (opt.disabled) return;
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={[
                  'flex w-full items-center justify-between gap-2 rounded-skin-sm px-2 py-1.5 text-left text-[11px] transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-45',
                  active
                    ? 'bg-active font-medium text-primary'
                    : 'text-secondary hover:bg-hover hover:text-primary',
                ].join(' ')}
              >
                <span className="truncate">{opt.label}</span>
                {active ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" /> : null}
              </button>
            );
          })}
        </div>
      </FloatingMenu>
    </>
  );
}
