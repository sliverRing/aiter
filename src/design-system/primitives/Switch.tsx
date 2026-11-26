export interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label: string;
  title?: string | undefined;
  tooltip?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

export function Switch({
  checked,
  onCheckedChange,
  label,
  title,
  tooltip,
  disabled = false,
  className,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-tooltip={tooltip ?? title ?? label}
      disabled={disabled}
      data-state={checked ? 'checked' : 'unchecked'}
      onClick={() => onCheckedChange(!checked)}
      className={[
        'switch-track relative inline-flex h-[20px] w-[36px] shrink-0 cursor-pointer items-center p-[2px] outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-45 select-none',
        className ?? '',
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'switch-thumb pointer-events-none block h-[16px] w-[16px]',
          checked ? 'translate-x-[16px]' : 'translate-x-0',
        ].join(' ')}
      />
    </button>
  );
}
