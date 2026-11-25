import { useState } from 'react';

import { useI18n } from '@/core/i18n';
import { FileTypeIcon, SkinIcon } from '@/design-system/icons';
import { useSkinStore } from '@/skins';
import type { GlassTabState } from './tabHelpers';

export interface GlassPeekTabBarProps {
  tabs: readonly GlassTabState[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onReorderTab: (fromTabId: string, toTabId: string) => void;
}

function formatTabDisplayTitle(tab: GlassTabState, allTabs: readonly GlassTabState[]): string {
  const sameBaseCount = allTabs.filter((item) => item.title === tab.title).length;
  if (sameBaseCount <= 1 || !tab.relPath.includes('/')) return tab.title;
  const parts = tab.relPath.split('/');
  if (parts.length < 2) return tab.title;
  return `${parts[parts.length - 2]}/${tab.title}`;
}

export function GlassPeekTabBar({
  tabs,
  activeTabId,
  onSelectTab,
  onCloseTab,
  onReorderTab,
}: GlassPeekTabBarProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  if (tabs.length === 0) return null;

  return (
    <div className="scrollbar-none flex h-[30px] w-full shrink-0 items-center gap-1 overflow-x-auto border-b border-subtle bg-sidebar/40 px-1.5 select-none">
      {tabs.map((tab) => {
        const active = tab.id === activeTabId;
        const dropTarget = dragOverId === tab.id && draggingId !== tab.id;
        const label = formatTabDisplayTitle(tab, tabs);
        return (
          <div
            key={tab.id}
            draggable
            data-active={active ? 'true' : 'false'}
            onDragStart={(e) => {
              setDraggingId(tab.id);
              e.dataTransfer.setData('application/x-aiter-glass-tab', tab.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes('application/x-aiter-glass-tab')) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverId !== tab.id) setDragOverId(tab.id);
            }}
            onDragLeave={(e) => {
              if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) {
                return;
              }
              if (dragOverId === tab.id) setDragOverId(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const fromId = e.dataTransfer.getData('application/x-aiter-glass-tab') || draggingId;
              setDraggingId(null);
              setDragOverId(null);
              if (fromId && fromId !== tab.id) {
                onReorderTab(fromId, tab.id);
              }
            }}
            onDragEnd={() => {
              setDraggingId(null);
              setDragOverId(null);
            }}
            className={[
              'skin-tab group/gtab flex h-[22px] max-w-[180px] shrink-0 items-center gap-1 rounded-skin-sm px-2 text-[11px] transition-colors',
              active
                ? 'bg-active font-medium text-primary'
                : 'text-secondary hover:bg-hover/70 hover:text-primary',
              dropTarget ? 'ring-1 ring-inset ring-accent-alt' : '',
            ].join(' ')}
          >
            <button
              type="button"
              data-tooltip={tab.relPath}
              onClick={() => onSelectTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseTab(tab.id);
                }
              }}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
            >
              {tab.viewMode === 'diff' ? (
                <SkinIcon
                  name="view-diff"
                  size={14}
                  packId={packId}
                  className="shrink-0 text-accent-alt"
                />
              ) : (
                <FileTypeIcon fileName={tab.title} size={14} />
              )}
              <span className="truncate">{label}</span>
            </button>
            {tab.isDirty ? (
              <span
                aria-label={t('peek.unsavedDotTitle')}
                className="h-1.5 w-1.5 shrink-0 rounded-full bg-status-modified"
              />
            ) : null}
            <button
              type="button"
              aria-label={t('peek.closeTabAria')}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.id);
              }}
              className={[
                'cursor-pointer rounded-[3px] p-0.5 text-muted transition-opacity hover:bg-hover hover:text-primary',
                active ? 'opacity-75 hover:opacity-100' : 'opacity-0 group-hover/gtab:opacity-90',
              ].join(' ')}
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
