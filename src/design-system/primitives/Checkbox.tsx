export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string | undefined;
  title?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  title,
  disabled = false,
  className,
}: CheckboxProps) {
  return (
    <button
      type="button"
      // biome-ignore lint/a11y/useSemanticElements: custom skin-styled checkbox button matches active theme tokens
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-tooltip={title}
      data-state={checked ? 'checked' : 'unchecked'}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onCheckedChange(!checked);
      }}
      className={[
        'inline-flex h-[15px] w-[15px] shrink-0 cursor-pointer items-center justify-center rounded-skin-sm border transition-colors focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-45 select-none',
        checked
          ? 'border-[var(--btn-primary-bg)] bg-[var(--btn-primary-bg)] text-[var(--btn-primary-text)]'
          : 'border-strong bg-terminal hover:border-accent/60',
        className ?? '',
      ].join(' ')}
    >
      {checked ? (
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <path
            d="M2.5 6.2 5 8.7 9.5 3.5"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </button>
  );
}
