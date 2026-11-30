import type { MouseEvent as ReactMouseEvent } from 'react';

import { useI18n } from '@/core/i18n';
import { SidebarHeader, SidebarHeaderAction, useResizeDrag } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { DatabaseSidebarPane } from './DatabaseSidebarPane';
import { useDatabaseStore } from './store';

export function DatabaseWorkbenchSidebar() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const trackResize = useResizeDrag();

  const workspaceKind = useWorkspaceStore((s) => s.workspaceKind);
  const sidebarWidth = useWorkspaceStore((s) => s.sidebarWidth);
  const sidebarCollapsed = useWorkspaceStore((s) => s.sidebarCollapsed);
  const sidebarResizing = useWorkspaceStore((s) => s.sidebarResizing);
  const setSidebarWidth = useWorkspaceStore((s) => s.setSidebarWidth);
  const setSidebarResizing = useWorkspaceStore((s) => s.setSidebarResizing);
  const connectionCount = useDatabaseStore((s) => s.connections.length);
  const openConnectionModal = useDatabaseStore((s) => s.openConnectionModal);
  const setDiffModalOpen = useDatabaseStore((s) => s.setDiffModalOpen);
  const openTransferModal = useDatabaseStore((s) => s.openTransferModal);
  const setMcpModalOpen = useDatabaseStore((s) => s.setMcpModalOpen);

  const headerTitle =
    workspaceKind === 'database-workbench' ? t('db.workbenchTitle') : t('rail.database');

  const startResize = (e: ReactMouseEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const initialW = sidebarWidth;
    let latestW = initialW;
    setSidebarResizing(true);
    trackResize(
      'col-resize',
      (moveEvt) => {
        latestW = initialW + (moveEvt.clientX - startX);
        setSidebarWidth(latestW, false);
      },
      () => {
        setSidebarResizing(false);
        setSidebarWidth(latestW, true);
      },
    );
  };

  return (
    <div
      data-collapsed={sidebarCollapsed ? 'true' : 'false'}
      data-resizing={sidebarResizing ? 'true' : 'false'}
      aria-hidden={sidebarCollapsed}
      style={{ width: sidebarCollapsed ? '0px' : `${sidebarWidth}px` }}
      className="sidebar-shell relative flex h-full shrink-0"
    >
      <div className="h-full w-full overflow-hidden">
        <aside
          data-focus-scope="sidebar"
          style={{ minWidth: `${sidebarWidth}px` }}
          className="panel-island flex h-full w-full flex-col overflow-hidden rounded-skin-md bg-sidebar select-none"
        >
          <SidebarHeader
            icon="database"
            packId={packId}
            title={headerTitle}
            count={connectionCount}
            actions={
              <>
                <SidebarHeaderAction
                  icon="view-diff"
                  packId={packId}
                  label={t('db.schemaDiff')}
                  onClick={() => setDiffModalOpen(true)}
                />
                <SidebarHeaderAction
                  icon="save"
                  packId={packId}
                  label={t('db.transferTitle')}
                  onClick={() => openTransferModal(null)}
                />
                <SidebarHeaderAction
                  icon="tunnel-link"
                  packId={packId}
                  label={t('db.mcpTitle')}
                  onClick={() => setMcpModalOpen(true)}
                />
                <SidebarHeaderAction
                  icon="plus"
                  packId={packId}
                  label={t('db.newConnection')}
                  onClick={() => openConnectionModal(null, null)}
                />
              </>
            }
          />
          <div className="min-h-0 flex-1 overflow-hidden">
            <DatabaseSidebarPane hideToolbar />
          </div>
        </aside>
      </div>

      {!sidebarCollapsed ? (
        <hr
          aria-orientation="vertical"
          tabIndex={0}
          onMouseDown={startResize}
          className="-right-[8px] absolute top-0 z-10 m-0 flex h-full w-[8px] cursor-col-resize items-center justify-center border-0 bg-transparent after:h-10 after:w-[2px] after:rounded-full after:bg-accent-alt after:opacity-0 after:transition-opacity after:content-[''] hover:after:opacity-80"
        />
      ) : null}
    </div>
  );
}
