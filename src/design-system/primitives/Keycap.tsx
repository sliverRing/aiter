import { formatDisplayKeyToken } from '@/core/shortcuts/contextualShortcuts';

export interface KeycapProps {
  keys: readonly string[];
  variant?: 'inline' | 'tactile' | undefined;
  className?: string | undefined;
}

export function Keycap({ keys, variant = 'inline', className }: KeycapProps) {
  if (variant === 'tactile') {
    return (
      <span
        className={['inline-flex shrink-0 items-center gap-1 select-none', className ?? ''].join(
          ' ',
        )}
      >
        {keys.map((raw) => {
          const { text, isSymbol } = formatDisplayKeyToken(raw);
          return (
            <kbd
              key={raw}
              className={[
                'shortcut-keycap inline-flex h-[21px] min-w-[22px] items-center justify-center px-1.5 leading-none',
                isSymbol
                  ? 'font-ui text-[12px] font-medium'
                  : 'font-mono text-[10.5px] font-medium tabular-nums',
              ].join(' ')}
            >
              {text}
            </kbd>
          );
        })}
      </span>
    );
  }

  return (
    <span className={['inline-flex items-center gap-0.5 select-none', className ?? ''].join(' ')}>
      {keys.map((raw) => {
        const { text } = formatDisplayKeyToken(raw);
        return (
          <kbd
            key={raw}
            className="keycap-flat inline-flex min-w-[20px] items-center justify-center px-1.5 py-0.5 font-mono text-[10px] leading-none text-secondary"
          >
            {text}
          </kbd>
        );
      })}
    </span>
  );
}
