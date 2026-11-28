import { useEffect, useMemo, useState } from 'react';

import { type NoParamMessageKey, useI18n } from '@/core/i18n';
import {
  SHORTCUT_SHEET_CATALOG,
  type ShortcutCategoryId,
  type ShortcutSheetEntry,
  type ShortcutSubgroupId,
  type ShortcutSurfaceContext,
  captureEventKeycaps,
  distributeGroupsIntoTwoColumns,
  formatDisplayKeyToken,
  getSheetEntryKeycaps,
  matchesKeycaps,
} from '@/core/shortcuts/contextualShortcuts';
import { getPrimaryModPrefix } from '@/core/shortcuts/registry';
import { type SemanticIconId, SkinIcon } from '@/design-system/icons';
import {
  IconButton,
  Keycap,
  ModalShell,
  pushEscapeLayer,
  useHorizontalTabStrip,
  usePresence,
} from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { executeAction } from './actionDispatcher';

type ShortcutFilterTab = 'contextual' | 'all' | ShortcutCategoryId;

const SCENE_PRIMARY_SUBGROUPS: Record<ShortcutSurfaceContext, readonly ShortcutSubgroupId[]> = {
  terminal: ['paneLayout', 'cliInput', 'terminalOutput'],
  code: ['codePeek'],
  git: ['gitFlow', 'codePeek'],
  database: ['dbWorkbench'],
  remote: ['remoteShell', 'paneLayout', 'cliInput', 'terminalOutput'],
  welcome: ['globalNav', 'remoteShell'],
};

const SCENE_META: Record<
  ShortcutSurfaceContext,
  { labelKey: NoParamMessageKey; icon: SemanticIconId }
> = {
  terminal: { labelKey: 'shortcuts.modal.sceneTerminal', icon: 'cli-shell' },
  code: { labelKey: 'shortcuts.modal.sceneCode', icon: 'view-code' },
  git: { labelKey: 'shortcuts.modal.sceneGit', icon: 'git-changes' },
  database: { labelKey: 'shortcuts.modal.sceneDatabase', icon: 'database' },
  remote: { labelKey: 'shortcuts.modal.sceneRemote', icon: 'remote-server' },
  welcome: { labelKey: 'shortcuts.modal.sceneWelcome', icon: 'project-folder' },
};

const SUBGROUP_ORDER: readonly {
  id: ShortcutSubgroupId;
  titleKey: NoParamMessageKey;
  icon: SemanticIconId;
}[] = [
  { id: 'paneLayout', titleKey: 'shortcuts.modal.groupPaneLayout', icon: 'split-horizontal' },
  { id: 'cliInput', titleKey: 'shortcuts.modal.groupCliInput', icon: 'draft-box' },
  { id: 'terminalOutput', titleKey: 'shortcuts.modal.groupTerminalOutput', icon: 'cli-shell' },
  { id: 'codePeek', titleKey: 'shortcuts.modal.groupCodePeek', icon: 'view-code' },
  { id: 'gitFlow', titleKey: 'shortcuts.modal.groupGitFlow', icon: 'git-changes' },
  { id: 'dbWorkbench', titleKey: 'shortcuts.modal.groupDbWorkbench', icon: 'database' },
  { id: 'remoteShell', titleKey: 'shortcuts.modal.groupRemoteShell', icon: 'remote-server' },
  { id: 'globalNav', titleKey: 'shortcuts.modal.groupGlobalNav', icon: 'command-palette' },
];

export function ShortcutsModal() {
  const { t, tPlain } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);

  const open = useWorkspaceStore((s) => s.shortcutsModalOpen);
  const initialCtx = useWorkspaceStore((s) => s.shortcutsInitialContext);
  const closeShortcutsModal = useWorkspaceStore((s) => s.closeShortcutsModal);

  const [filterTab, setFilterTab] = useState<ShortcutFilterTab>('contextual');
  const [query, setQuery] = useState('');
  const [recordingKey, setRecordingKey] = useState(false);
  const [recordedKeys, setRecordedKeys] = useState<string[] | null>(null);

  const activeScene: ShortcutSurfaceContext = initialCtx ?? 'terminal';

  useEffect(() => {
    if (!open) {
      setRecordingKey(false);
      return;
    }
    setFilterTab('contextual');
    setQuery('');
    setRecordedKeys(null);
    setRecordingKey(false);
  }, [open]);

  useEffect(() => {
    if (!open || !recordingKey) return;
    const releaseEscape = pushEscapeLayer(
      'shortcuts-key-capture',
      () => setRecordingKey(false),
      'capture',
    );
    const onCapture = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const captured = captureEventKeycaps(e);
      if (captured) {
        setRecordedKeys(captured);
        setRecordingKey(false);
      }
    };
    window.addEventListener('keydown', onCapture, true);
    return () => {
      releaseEscape();
      window.removeEventListener('keydown', onCapture, true);
    };
  }, [open, recordingKey]);

  const hasSearchOrKeyFilter = query.trim().length > 0 || (recordedKeys?.length ?? 0) > 0;

  const filteredAll = useMemo(() => {
    const q = query.trim().toLowerCase();
    return SHORTCUT_SHEET_CATALOG.filter((entry) => {
      const keycaps = getSheetEntryKeycaps(entry);
      if (recordedKeys && !matchesKeycaps(keycaps, recordedKeys)) return false;
      if (!q) return true;
      const desc = tPlain(entry.descriptionKey).toLowerCase();
      const keyStr = keycaps.join('+').toLowerCase();
      const keySpaced = keycaps.join(' ').toLowerCase();
      const glyphStr = keycaps
        .map((k) => formatDisplayKeyToken(k).text)
        .join('')
        .toLowerCase();
      return (
        desc.includes(q) ||
        keyStr.includes(q) ||
        keySpaced.includes(q) ||
        glyphStr.includes(q) ||
        entry.id.toLowerCase().includes(q)
      );
    });
  }, [query, recordedKeys, tPlain]);

  const activeEntries = useMemo(() => {
    if (hasSearchOrKeyFilter) {
      if (filterTab === 'all' || filterTab === 'contextual') return filteredAll;
      return filteredAll.filter((e) => e.category === filterTab);
    }
    if (filterTab === 'contextual') {
      const contextual = SHORTCUT_SHEET_CATALOG.filter((e) => e.contexts.includes(activeScene));
      if (activeScene === 'welcome') return contextual;
      const seen = new Set(contextual.map((e) => e.id));
      const globals = SHORTCUT_SHEET_CATALOG.filter((e) => e.essentialGlobal && !seen.has(e.id));
      return [...contextual, ...globals];
    }
    if (filterTab === 'all') return SHORTCUT_SHEET_CATALOG;
    return SHORTCUT_SHEET_CATALOG.filter((e) => e.category === filterTab);
  }, [activeScene, filterTab, filteredAll, hasSearchOrKeyFilter]);

  const groupedColumns = useMemo(() => {
    const rawGroups = SUBGROUP_ORDER.map((meta) => ({
      ...meta,
      items: activeEntries.filter((item) => item.subgroup === meta.id),
    })).filter((g) => g.items.length > 0);

    if (filterTab === 'contextual') {
      const priority = SCENE_PRIMARY_SUBGROUPS[activeScene];
      rawGroups.sort((a, b) => {
        const ra = priority.indexOf(a.id);
        const rb = priority.indexOf(b.id);
        const wa = ra >= 0 ? ra : 100 + SUBGROUP_ORDER.findIndex((s) => s.id === a.id);
        const wb = rb >= 0 ? rb : 100 + SUBGROUP_ORDER.findIndex((s) => s.id === b.id);
        return wa - wb;
      });
    }
    return distributeGroupsIntoTwoColumns(rawGroups);
  }, [activeEntries, activeScene, filterTab]);

  const { mounted, phase } = usePresence(open, 160);
  const filterTabStrip = useHorizontalTabStrip({
    activeId: filterTab,
    itemCount: 6,
  });
  if (!mounted) return null;

  const sceneMeta = SCENE_META[activeScene];
  const sceneName = t(sceneMeta.labelKey);

  const filterTabs: readonly {
    id: ShortcutFilterTab;
    label: string;
    icon?: SemanticIconId | undefined;
    isContextual?: boolean | undefined;
  }[] = [
    {
      id: 'contextual',
      label: `${t('shortcuts.modal.tabContextual')} · ${sceneName}`,
      icon: sceneMeta.icon,
      isContextual: true,
    },
    { id: 'all', label: t('shortcuts.modal.tabAll') },
    { id: 'terminal', label: t('shortcuts.modal.tabTerminal') },
    { id: 'codeGit', label: t('shortcuts.modal.tabCodeGit') },
    { id: 'database', label: t('shortcuts.modal.tabDatabase') },
    { id: 'remoteShell', label: t('shortcuts.modal.tabRemoteShell') },
  ];

  const renderEntryRow = (entry: ShortcutSheetEntry) => {
    const keycaps = getSheetEntryKeycaps(entry);
    const label = tPlain(entry.descriptionKey);
    const actionId = entry.actionId;
    const isCurrentSceneMatch = hasSearchOrKeyFilter && entry.contexts.includes(activeScene);
    const canExecuteNow =
      Boolean(actionId) && (activeScene !== 'welcome' || entry.contexts.includes('welcome'));

    const content = (
      <>
        <div className="flex min-w-0 items-center gap-2">
          {isCurrentSceneMatch ? (
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent-alt" />
          ) : null}
          <span className="truncate text-[12.5px] text-primary">{label}</span>
        </div>
        <Keycap variant="tactile" keys={keycaps} />
      </>
    );

    if (actionId && canExecuteNow) {
      return (
        <button
          key={entry.id}
          type="button"
          data-shortcut-action={actionId}
          onClick={() => {
            closeShortcutsModal();
            if (actionId !== 'workspace.shortcutsModal') {
              setTimeout(() => {
                void executeAction(actionId);
              }, 0);
            }
          }}
          className="shortcut-sheet-row flex h-[31px] w-full cursor-pointer items-center justify-between gap-3 px-2.5 text-left"
        >
          {content}
        </button>
      );
    }

    return (
      <div
        key={entry.id}
        data-shortcut-entry={entry.id}
        className="shortcut-sheet-row flex h-[31px] items-center justify-between gap-3 px-2.5"
      >
        {content}
      </div>
    );
  };

  const renderGroupSection = (group: {
    id: ShortcutSubgroupId;
    titleKey: NoParamMessageKey;
    icon: SemanticIconId;
    items: ShortcutSheetEntry[];
  }) => (
    <section key={group.id} className="space-y-1">
      <div className="mb-1.5 flex items-center gap-1.5 border-b border-subtle px-1 pb-1.5 select-none">
        <SkinIcon
          name={group.icon}
          size={14}
          packId={packId}
          className="shrink-0 text-accent-alt"
        />
        <h3 className="text-[11px] font-semibold tracking-wide text-secondary">
          {t(group.titleKey)}
        </h3>
      </div>
      <div className="space-y-0.5">{group.items.map((item) => renderEntryRow(item))}</div>
    </section>
  );

  return (
    <ModalShell
      open
      onClose={closeShortcutsModal}
      hideHeader
      phase={phase}
      maxWidthClassName="max-w-[780px]"
      sheetClassName="h-[580px] max-h-[84vh]"
      ariaLabel={t('shortcuts.modal.title')}
    >
      <div className="flex h-[48px] shrink-0 items-center gap-2.5 border-b border-subtle px-4">
        <SkinIcon
          name="search"
          size={16}
          packId={packId}
          className={recordingKey ? 'shrink-0 text-accent-alt' : 'shrink-0 text-muted'}
        />
        <input
          type="text"
          // biome-ignore lint/a11y/noAutofocus: spotlight-style shortcut cheat sheet focuses filter immediately
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('shortcuts.modal.searchPlaceholder', {
            mod: getPrimaryModPrefix(),
          })}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-primary placeholder:text-muted outline-none"
        />
        {query ? (
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={() => setQuery('')}
            className="cursor-pointer rounded-[4px] p-1 text-muted hover:bg-hover hover:text-primary"
          >
            <SkinIcon name="close" size={14} packId={packId} />
          </button>
        ) : null}

        {recordedKeys ? (
          <div className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-skin-sm border border-accent/45 bg-active px-2">
            <Keycap variant="tactile" keys={recordedKeys} />
            <button
              type="button"
              aria-label={t('shortcuts.modal.clearKeyBtn')}
              onClick={() => setRecordedKeys(null)}
              className="cursor-pointer rounded-[4px] p-0.5 text-muted hover:text-primary"
            >
              <SkinIcon name="close" size={14} packId={packId} />
            </button>
          </div>
        ) : null}

        <button
          type="button"
          data-record-shortcut-btn="true"
          aria-pressed={recordingKey}
          onClick={() => setRecordingKey((v) => !v)}
          className={[
            'inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-skin-sm border px-2.5 text-[11px] font-medium transition-colors select-none',
            recordingKey
              ? 'border-accent bg-active text-accent-alt'
              : 'border-subtle bg-surface/55 text-secondary hover:border-strong hover:bg-hover hover:text-primary',
          ].join(' ')}
        >
          <SkinIcon name="keyboard-shortcuts" size={14} packId={packId} />
          <span>
            {recordingKey
              ? t('shortcuts.modal.recordingKeyBtn')
              : t('shortcuts.modal.recordKeyBtn')}
          </span>
        </button>

        <span className="mx-0.5 h-3.5 w-px shrink-0 bg-subtle" />
        <Keycap variant="tactile" keys={['Esc']} />
        <IconButton
          variant="ghost"
          label={t('common.close')}
          onClick={closeShortcutsModal}
          className="h-[24px] w-[24px] px-0"
        >
          <SkinIcon name="close" size={14} packId={packId} />
        </IconButton>
      </div>

      <div className="flex h-[38px] shrink-0 items-center justify-between gap-3 border-b border-subtle/65 bg-sidebar/35 px-4 select-none">
        <div
          ref={filterTabStrip.stripRef}
          data-overflow={filterTabStrip.overflowSide}
          className="scrollbar-none tab-strip-scroll flex min-w-0 items-center gap-1 overflow-x-auto py-0.5"
        >
          {filterTabs.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-strip-item={tab.id}
                data-shortcut-tab={tab.id}
                data-detected-scene={tab.isContextual ? activeScene : undefined}
                onClick={() => {
                  setFilterTab(tab.id);
                  filterTabStrip.scrollItemIntoView(tab.id);
                }}
                className={[
                  'skin-tab inline-flex h-[25px] shrink-0 cursor-pointer items-center gap-1.5 rounded-skin-sm border px-2.5 text-[11.5px] font-medium',
                  active ? 'text-primary' : 'border-transparent text-secondary hover:text-primary',
                ].join(' ')}
                data-active={active ? 'true' : 'false'}
              >
                {tab.icon ? (
                  <SkinIcon
                    name={tab.icon}
                    size={14}
                    packId={packId}
                    className={active ? 'text-accent-alt' : 'text-muted'}
                  />
                ) : null}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted">
          {t('shortcuts.modal.itemCount', { count: activeEntries.length })}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {activeEntries.length === 0 ? (
          <div className="flex h-[240px] items-center justify-center text-[12px] text-muted">
            {t('shortcuts.modal.emptyMatch')}
          </div>
        ) : (
          <div
            key={`${filterTab}-${activeScene}-${hasSearchOrKeyFilter ? 'filtered' : 'base'}`}
            className="panel-content-enter grid grid-cols-1 items-start gap-x-8 gap-y-5 sm:grid-cols-2"
          >
            <div className="space-y-5">
              {groupedColumns[0].map((group) => renderGroupSection(group))}
            </div>
            <div className="space-y-5">
              {groupedColumns[1].map((group) => renderGroupSection(group))}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}
