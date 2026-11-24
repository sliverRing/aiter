import { useState } from 'react';

import type { PromptSnippet } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';

export interface SnippetPopoverProps {
  snippets: PromptSnippet[];
  activeIdx: number;
  onHoverIdx: (idx: number) => void;
  onSelect: (snippet: PromptSnippet) => void;
  onSaveNew: (snippet: PromptSnippet) => Promise<void>;
}

export function SnippetPopover({
  snippets,
  activeIdx,
  onHoverIdx,
  onSelect,
  onSaveNew,
}: SnippetPopoverProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [creating, setCreating] = useState(false);
  const [trigger, setTrigger] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');

  const handleSave = async () => {
    const cleanTrigger = trigger.trim().replace(/^\/+/, '');
    const cleanTitle = title.trim();
    const cleanBody = body.trim();
    if (!cleanTrigger || !cleanTitle || !cleanBody) return;
    const item: PromptSnippet = {
      id: `custom-${Date.now()}`,
      trigger: cleanTrigger,
      title: cleanTitle,
      body: cleanBody,
    };
    await onSaveNew(item);
    setTrigger('');
    setTitle('');
    setBody('');
    setCreating(false);
    onSelect(item);
  };

  return (
    <div className="glass-surface modal-enter mt-2 rounded-skin-md border border-strong p-1.5 text-[12px]">
      <div className="mb-1 flex items-center justify-between px-2 py-0.5 text-[10px] text-muted">
        <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wide">
          <SkinIcon name="snippet" size={14} packId={packId} className="text-accent-alt" />
          {t('palette.catSnippet')}
        </span>
        <button
          type="button"
          onClick={() => setCreating((v) => !v)}
          className="cursor-pointer rounded-[4px] px-1.5 py-0.5 text-accent-alt hover:bg-hover"
        >
          + {t('draft.snippetNewToggle')}
        </button>
      </div>

      {creating ? (
        <div className="space-y-1.5 p-1.5">
          <div className="flex gap-1.5">
            <input
              type="text"
              value={trigger}
              onChange={(e) => setTrigger(e.target.value)}
              placeholder={t('draft.snippetTriggerPlaceholder')}
              className="w-[130px] rounded-skin-sm border border-subtle bg-terminal px-2 py-1 text-[11px] text-primary placeholder:text-muted outline-none focus:border-strong"
            />
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('draft.snippetTitlePlaceholder')}
              className="min-w-0 flex-1 rounded-skin-sm border border-subtle bg-terminal px-2 py-1 text-[11px] text-primary placeholder:text-muted outline-none focus:border-strong"
            />
          </div>
          <textarea
            rows={2}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('draft.snippetBodyPlaceholder')}
            className="w-full resize-none rounded-skin-sm border border-subtle bg-terminal px-2 py-1 text-[11px] text-primary placeholder:text-muted outline-none focus:border-strong"
          />
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void handleSave()}
              className="cursor-pointer rounded-skin-sm bg-active px-2.5 py-1 text-[11px] font-medium text-primary hover:border-strong"
            >
              {t('draft.snippetSave')}
            </button>
          </div>
        </div>
      ) : snippets.length === 0 ? (
        <div className="px-3 py-3 text-center text-[11px] text-muted">
          {t('draft.snippetEmpty')}
        </div>
      ) : (
        <div className="max-h-[168px] overflow-y-auto">
          {snippets.map((snippet, idx) => (
            <button
              key={snippet.id}
              type="button"
              onMouseEnter={() => onHoverIdx(idx)}
              onClick={() => onSelect(snippet)}
              className={[
                'flex w-full cursor-pointer items-center justify-between gap-2 rounded-skin-sm px-2.5 py-1.5 text-left',
                idx === activeIdx ? 'bg-active text-primary' : 'text-secondary hover:bg-hover',
              ].join(' ')}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-accent-alt">/{snippet.trigger}</span>
                  <span className="truncate font-medium text-primary">{snippet.title}</span>
                </div>
                <p className="truncate text-[10px] text-muted">{snippet.body}</p>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
