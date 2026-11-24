export interface KeycapProps {
  keys: string[];
  className?: string | undefined;
}

export function Keycap({ keys, className }: KeycapProps) {
  return (
    <span className={['inline-flex items-center gap-0.5', className ?? ''].join(' ')}>
      {keys.map((key) => (
        <kbd
          key={key}
          className="keycap-flat inline-flex min-w-[20px] items-center justify-center px-1.5 py-0.5 font-mono text-[10px] leading-none text-secondary"
        >
          {key}
        </kbd>
      ))}
    </span>
  );
}
