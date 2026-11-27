import { renderDbTableGlyphA } from './dbTableGlyphsA';
import { renderDbTableGlyphB } from './dbTableGlyphsB';
import { DB_TABLE_ICON_TONES, resolveDbTableIconKind } from './dbTableResolver';

export interface DbTableIconProps {
  tableName: string;
  isView?: boolean | undefined;
  size?: 14 | 16 | undefined;
  className?: string | undefined;
}

export function DbTableIcon({ tableName, isView = false, size = 14, className }: DbTableIconProps) {
  const kind = resolveDbTableIconKind(tableName, isView);
  const tone = DB_TABLE_ICON_TONES[kind];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-db-table-kind={kind}
      data-file-tone={tone}
      className={['file-type-icon shrink-0', className ?? ''].join(' ')}
    >
      {renderDbTableGlyphA(kind) ?? renderDbTableGlyphB(kind)}
    </svg>
  );
}
