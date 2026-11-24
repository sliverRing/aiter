import { renderFileGlyphA } from './fileGlyphsA';
import { renderFileGlyphB } from './fileGlyphsB';
import { FILE_ICON_META, resolveFileIconKind } from './fileTypeResolver';

export interface FileTypeIconProps {
  fileName: string;
  size?: 14 | 16 | undefined;
  className?: string | undefined;
}

export function FileTypeIcon({ fileName, size = 14, className }: FileTypeIconProps) {
  const kind = resolveFileIconKind(fileName);
  const meta = FILE_ICON_META[kind];

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-file-kind={kind}
      data-file-tone={meta.tone}
      className={['file-type-icon shrink-0', className ?? ''].join(' ')}
    >
      {renderFileGlyphA(kind) ?? renderFileGlyphB(kind)}
    </svg>
  );
}
