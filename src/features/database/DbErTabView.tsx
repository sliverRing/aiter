import { defineTabModel } from '@/core/workbench/tabRuntime';
import { useMemo, useRef, useState } from 'react';

import type { DbConnectionConfig, DbTableMeta } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  normalizeIpcError,
  pickLocalDownloadPath,
  ptyExportBytes,
  ptyExportText,
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { IconButton } from '@/design-system/primitives';
import { type OpenDbTabRequest, usePeekStore } from '@/features/peek';
import { DbFeedMenu } from './DbFeedMenu';
import { buildTableDdlSnippet } from './privacyMask';
import { useDatabaseStore } from './store';

export interface DbErTabViewProps {
  connection: DbConnectionConfig;
  onOpenDbTab?: ((req: OpenDbTabRequest) => void) | undefined;
}

type DragSession =
  | {
      kind: 'node';
      table: string;
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
    }
  | {
      kind: 'pan';
      startX: number;
      startY: number;
      origX: number;
      origY: number;
      moved: boolean;
    };

const ER_SVG_CSS_VARS = [
  '--bg-app',
  '--bg-surface',
  '--bg-sidebar',
  '--bg-terminal',
  '--text-primary',
  '--text-secondary',
  '--accent',
  '--accent-alt',
  '--border-strong',
];

function serializeSvgWithComputedColors(el: SVGSVGElement): string {
  const clone = el.cloneNode(true) as SVGSVGElement;
  const styles = getComputedStyle(document.documentElement);
  const resolved = new Map<string, string>();
  for (const v of ER_SVG_CSS_VARS) {
    const val = styles.getPropertyValue(v).trim();
    if (val) resolved.set(v, val);
  }
  const replaceVars = (raw: string): string =>
    raw.replace(
      /var\((--[a-zA-Z0-9-]+)\)/g,
      (_, name: string) => resolved.get(name) ?? 'currentColor',
    );

  const elements = [clone, ...Array.from(clone.querySelectorAll('*'))];
  for (const node of elements) {
    for (const attr of ['fill', 'stroke', 'style']) {
      const val = node.getAttribute(attr);
      if (val?.includes('var(')) {
        node.setAttribute(attr, replaceVars(val));
      }
    }
  }
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  const rect = el.getBoundingClientRect();
  clone.setAttribute('width', String(Math.max(800, Math.round(rect.width || 1200))));
  clone.setAttribute('height', String(Math.max(600, Math.round(rect.height || 800))));
  return new XMLSerializer().serializeToString(clone);
}

const useDiagramState = defineTabModel(() => ({
  filter: '',
  zoom: 1,
  pan: { x: 24, y: 24 },
  positions: {} as Record<string, { x: number; y: number }>,
  selected: {} as Record<string, boolean>,
}));

export function DbErTabView({ connection, onOpenDbTab }: DbErTabViewProps) {
  const { t } = useI18n();
  const {
    state: { filter, zoom, pan, positions, selected },
    set,
  } = useDiagramState();
  const showToast = useToastStore((s) => s.showToast);
  const schemaTree = useDatabaseStore((s) => s.schemas[connection.id]);
  const peekOpenDbTab = usePeekStore((s) => s.openDbTab);
  const openDbTab = onOpenDbTab ?? peekOpenDbTab;
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragMovedRef = useRef(false);

  const [dragSession, setDragSession] = useState<DragSession | null>(null);

  const tables = useMemo<DbTableMeta[]>(() => {
    const list = schemaTree?.schemas.flatMap((s) => s.tables) ?? [];
    const q = filter.trim().toLowerCase();
    return q ? list.filter((tbl) => tbl.name.toLowerCase().includes(q)) : list;
  }, [schemaTree, filter]);

  const cardWidth = 220;
  const headerH = 28;
  const rowH = 18;

  const getPos = (tblName: string, idx: number) => {
    if (positions[tblName]) return positions[tblName];
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    return { x: col * 270, y: row * 240 };
  };

  const posMap = new Map<string, { x: number; y: number; h: number }>();
  tables.forEach((tbl, idx) => {
    const p = getPos(tbl.name, idx);
    const h = headerH + Math.min(tbl.columns.length, 10) * rowH + 8;
    posMap.set(tbl.name, { x: p.x, y: p.y, h });
  });

  const exportSvg = async () => {
    const el = svgRef.current;
    if (!el) return;
    const dest = await pickLocalDownloadPath(`${connection.name}-er.svg`, t('db.erExportSvg'));
    if (!dest) return;
    try {
      const str = serializeSvgWithComputedColors(el);
      await ptyExportText(dest, str);
      showToast(t('toast.exportedText', { path: dest }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const exportPng = async () => {
    const el = svgRef.current;
    if (!el) return;
    const dest = await pickLocalDownloadPath(`${connection.name}-er.png`, t('db.erExportPng'));
    if (!dest) return;
    const str = serializeSvgWithComputedColors(el);
    const img = new Image();
    const svgBlob = new Blob([str], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const rect = el.getBoundingClientRect();
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1600, Math.round((rect.width || 900) * 2));
      canvas.height = Math.max(1000, Math.round((rect.height || 600) * 2));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim();
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.scale(
          canvas.width / Math.max(800, rect.width || 900),
          canvas.height / Math.max(600, rect.height || 600),
        );
        ctx.drawImage(img, 0, 0);
        canvas.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (!blob) return;
          void blob.arrayBuffer().then(async (buf) => {
            try {
              await ptyExportBytes(dest, Array.from(new Uint8Array(buf)));
              showToast(t('toast.exportedText', { path: dest }), 'info');
            } catch (err: unknown) {
              showToast(formatAppError(normalizeIpcError(err), t), 'error');
            }
          });
        }, 'image/png');
        return;
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const selectedTables = tables.filter((tbl) => selected[tbl.name]);

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle bg-sidebar/35 px-3 py-1.5 text-[11px]">
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={filter}
            onChange={(e) => set('filter', e.target.value)}
            placeholder={t('db.erFilterPlaceholder')}
            className="skin-input h-[24px] w-[180px] px-2 text-primary outline-none"
          />
          <button
            type="button"
            onClick={() => set('zoom', (z) => Math.max(0.35, Number((z - 0.15).toFixed(2))))}
            className="cursor-pointer rounded-[4px] border border-subtle px-2 py-0.5 text-secondary hover:bg-hover"
          >
            -
          </button>
          <span className="font-mono text-muted">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => set('zoom', (z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
            className="cursor-pointer rounded-[4px] border border-subtle px-2 py-0.5 text-secondary hover:bg-hover"
          >
            +
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void exportSvg()}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
          >
            {t('db.erExportSvg')}
          </button>
          <button
            type="button"
            onClick={() => void exportPng()}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
          >
            {t('db.erExportPng')}
          </button>
          <DbFeedMenu
            label={t('db.feedDdlSelectedToAi')}
            compact
            buildPayload={() => {
              const target = selectedTables.length > 0 ? selectedTables : tables.slice(0, 8);
              return target.map((tbl) => buildTableDdlSnippet(tbl)).join('\n\n');
            }}
          />
        </div>
      </div>

      <div
        className="relative min-h-0 flex-1 overflow-hidden bg-terminal/35"
        onWheel={(e) => {
          const factor = e.deltaY > 0 ? -0.08 : 0.08;
          set('zoom', (z) => Math.min(2.5, Math.max(0.35, Number((z + factor).toFixed(2)))));
        }}
        onMouseMove={(e) => {
          if (!dragSession) return;
          const dist = Math.hypot(e.clientX - dragSession.startX, e.clientY - dragSession.startY);
          if (!dragSession.moved && dist < 4) return;
          if (!dragSession.moved) {
            dragMovedRef.current = true;
            setDragSession({ ...dragSession, moved: true });
          }
          if (dragSession.kind === 'pan') {
            set('pan', {
              x: dragSession.origX + (e.clientX - dragSession.startX),
              y: dragSession.origY + (e.clientY - dragSession.startY),
            });
          } else {
            const dx = (e.clientX - dragSession.startX) / zoom;
            const dy = (e.clientY - dragSession.startY) / zoom;
            set('positions', (prev) => ({
              ...prev,
              [dragSession.table]: { x: dragSession.origX + dx, y: dragSession.origY + dy },
            }));
          }
        }}
        onMouseUp={() => setDragSession(null)}
        onMouseLeave={() => setDragSession(null)}
      >
        <svg
          ref={svgRef}
          role="img"
          aria-label={t('db.openEr')}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            dragMovedRef.current = false;
            setDragSession({
              kind: 'pan',
              startX: e.clientX,
              startY: e.clientY,
              origX: pan.x,
              origY: pan.y,
              moved: false,
            });
          }}
          className="h-full w-full cursor-grab select-none active:cursor-grabbing"
        >
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {tables.flatMap((tbl) =>
              tbl.foreignKeys.map((fk, fi) => {
                const from = posMap.get(tbl.name);
                const to = posMap.get(fk.refTable);
                if (!from || !to) return null;
                const x1 = from.x + cardWidth;
                const y1 = from.y + 36;
                const x2 = to.x;
                const y2 = to.y + 36;
                return (
                  <path
                    key={`${tbl.name}-${fk.name}-${fi}`}
                    d={`M ${x1} ${y1} C ${x1 + 50} ${y1}, ${x2 - 50} ${y2}, ${x2} ${y2}`}
                    fill="none"
                    stroke="var(--accent-alt)"
                    strokeWidth={1.6}
                    strokeOpacity={0.75}
                  />
                );
              }),
            )}

            {tables.map((tbl, idx) => {
              const p = posMap.get(tbl.name);
              if (!p) return null;
              const isSel = Boolean(selected[tbl.name]);
              const shownCols = tbl.columns.slice(0, 10);
              const clipId = `er-card-clip-${idx}`;
              return (
                <g
                  key={tbl.name}
                  tabIndex={0}
                  transform={`translate(${p.x}, ${p.y})`}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    dragMovedRef.current = false;
                    setDragSession({
                      kind: 'node',
                      table: tbl.name,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: p.x,
                      origY: p.y,
                      moved: false,
                    });
                  }}
                  onClick={() => {
                    if (dragMovedRef.current) {
                      dragMovedRef.current = false;
                      return;
                    }
                    set('selected', (prev) => ({ ...prev, [tbl.name]: !prev[tbl.name] }));
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      set('selected', (prev) => ({ ...prev, [tbl.name]: !prev[tbl.name] }));
                    }
                  }}
                  onDoubleClick={() =>
                    openDbTab({
                      kind: 'db-table',
                      title: tbl.name,
                      connectionId: connection.id,
                      schemaName: tbl.schema,
                      tableName: tbl.name,
                      envTag: connection.envTag,
                    })
                  }
                  className="cursor-grab"
                >
                  <defs>
                    <clipPath id={clipId}>
                      <rect width={cardWidth} height={p.h} rx={6} />
                    </clipPath>
                  </defs>
                  <g clipPath={`url(#${clipId})`}>
                    <rect width={cardWidth} height={p.h} rx={6} fill="var(--bg-surface)" />
                    <path
                      d={`M 0 6 Q 0 0 6 0 H ${cardWidth - 6} Q ${cardWidth} 0 ${cardWidth} 6 V ${headerH} H 0 Z`}
                      fill="var(--bg-sidebar)"
                    />
                    <text
                      x={10}
                      y={18}
                      fill="var(--text-primary)"
                      fontSize={11.5}
                      fontWeight="bold"
                      fontFamily="monospace"
                    >
                      {tbl.name}
                    </text>
                    {shownCols.map((col, ci) => (
                      <text
                        key={col.name}
                        x={10}
                        y={headerH + 14 + ci * rowH}
                        fill={col.isPrimaryKey ? 'var(--accent-alt)' : 'var(--text-secondary)'}
                        fontSize={10.5}
                        fontFamily="monospace"
                      >
                        {col.isPrimaryKey ? '* ' : ''}
                        {col.name}: {col.dataType}
                      </text>
                    ))}
                  </g>
                  <rect
                    width={cardWidth}
                    height={p.h}
                    rx={6}
                    fill="none"
                    stroke={isSel ? 'var(--accent)' : 'var(--border-strong)'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                </g>
              );
            })}
          </g>
        </svg>

        <div className="absolute right-3 bottom-3 flex items-center gap-1">
          <IconButton
            variant="ghost"
            label={t('db.erPanLeftAria')}
            onClick={() => set('pan', (p) => ({ ...p, x: p.x + 40 }))}
            className="border border-subtle bg-surface/80"
          >
            <SkinIcon name="chevron-right" size={14} className="rotate-180" />
          </IconButton>
          <IconButton
            variant="ghost"
            label={t('db.erPanUpAria')}
            onClick={() => set('pan', (p) => ({ ...p, y: p.y + 40 }))}
            className="border border-subtle bg-surface/80"
          >
            <SkinIcon name="chevron-down" size={14} className="rotate-180" />
          </IconButton>
          <button
            type="button"
            onClick={() => {
              set('pan', { x: 24, y: 24 });
              set('zoom', 1);
            }}
            className="h-[24px] cursor-pointer rounded-skin-sm border border-subtle bg-surface/80 px-2 text-[10.5px] text-secondary hover:bg-hover hover:text-primary"
          >
            {t('db.erResetViewBtn')}
          </button>
          <IconButton
            variant="ghost"
            label={t('db.erPanDownAria')}
            onClick={() => set('pan', (p) => ({ ...p, y: p.y - 40 }))}
            className="border border-subtle bg-surface/80"
          >
            <SkinIcon name="chevron-down" size={14} />
          </IconButton>
          <IconButton
            variant="ghost"
            label={t('db.erPanRightAria')}
            onClick={() => set('pan', (p) => ({ ...p, x: p.x - 40 }))}
            className="border border-subtle bg-surface/80"
          >
            <SkinIcon name="chevron-right" size={14} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
