import { useState } from 'react';
import type { OmniDialogueAttachment } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { fsReadExternalImagePreview, fsReadImagePreview, normalizeIpcError } from '@/core/ipc';
import { showToast } from '@/core/toast';
import { pathBasename } from '@/core/utils';
import { updateRange } from './dialogueAttachments';

interface Props {
  file: OmniDialogueAttachment;
  root: string;
  onChange: (ref: OmniDialogueAttachment | null) => void;
}

export function DialogueAttachment({ file, root, onChange }: Props) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<string>();
  const image = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(file.path);
  const project = file.scope === 'project';
  const name = pathBasename(file.path);
  const togglePreview = async () => {
    if (preview) {
      setPreview(undefined);
      return;
    }
    try {
      const result = project
        ? await fsReadImagePreview(root, file.path)
        : await fsReadExternalImagePreview(file.path);
      setPreview(result.dataUrl);
    } catch (err) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };
  const scope = project
    ? t('omni.attachmentProject')
    : file.scope === 'temporary'
      ? t('omni.attachmentTemporary')
      : t('omni.attachmentLocal');
  return (
    <div className="rounded-skin-md border border-subtle bg-surface px-2 py-1.5 text-[11px] text-secondary">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          {image ? (
            <button
              type="button"
              className="block max-w-full cursor-pointer truncate text-accent-alt hover:underline"
              onClick={() => void togglePreview()}
              data-tooltip={file.path}
            >
              {name}
            </button>
          ) : (
            <div className="truncate text-primary" data-tooltip={file.path}>
              {file.path}
            </div>
          )}
          <div className="truncate text-muted" data-tooltip={file.path}>
            {scope}
          </div>
        </div>
        {project && !image ? (
          <div className="flex items-center gap-1" data-tooltip={t('omni.attachmentRange')}>
            <input
              className="skin-input w-14 px-1"
              type="number"
              min={1}
              max={4294967295}
              aria-label={t('omni.startLine')}
              placeholder={t('omni.startLine')}
              value={file.startLine ?? ''}
              onChange={(e) =>
                onChange(updateRange(file, e.currentTarget.valueAsNumber, file.endLine))
              }
            />
            <input
              className="skin-input w-14 px-1"
              type="number"
              min={file.startLine ?? 1}
              max={4294967295}
              aria-label={t('omni.endLine')}
              placeholder={t('omni.endLine')}
              disabled={!file.startLine}
              defaultValue={file.endLine ?? ''}
              key={file.startLine ?? 0}
              onChange={(e) =>
                onChange(updateRange(file, file.startLine, e.currentTarget.valueAsNumber))
              }
              onBlur={(e) => {
                e.currentTarget.value = file.endLine?.toString() ?? '';
              }}
            />
          </div>
        ) : null}
        <button
          type="button"
          className="cursor-pointer px-1 text-muted hover:text-primary"
          aria-label={t('omni.attachmentRemove', { name })}
          onClick={() => onChange(null)}
        >
          ×
        </button>
      </div>
      {preview ? (
        <img
          src={preview}
          alt={name}
          className="mt-2 max-h-40 max-w-full rounded-skin-sm object-contain"
        />
      ) : null}
    </div>
  );
}
