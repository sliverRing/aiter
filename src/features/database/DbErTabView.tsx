import { useMemo, useRef, useState } from 'react';

import type { DbConnectionConfig, DbTableMeta } from '@/core/contracts/generated';
import { useI18n } from '@/core/i18n';
import { usePeekStore } from '@/features/peek';
import { DbFeedMenu } from './DbFeedMenu';
import { buildTableDdlSnippet } from './privacyMask';
import { useDatabaseStore } from './store';

export interface DbErTabViewProps {
  connection: DbConnectionConfig;
}

export function DbErTabView({ connection }: DbErTabViewProps) {
  const { t } = useI18n();
  const schemaTree = useDatabaseStore((s) => s.schemas[connection.id]);
  const openDbTab = usePeekStore((s) => s.openDbTab);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const [filter, setFilter] = useState('');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 24, y: 24 });
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [dragging, setDragging] = useState<{
    table: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);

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

  const exportSvg = () => {
    const el = svgRef.current;
    if (!el) return;
    const serializer = new XMLSerializer();
    const str = serializer.serializeToString(el);
    const blob = new Blob([str], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${connection.name}-er.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPng = () => {
    const el = svgRef.current;
    if (!el) return;
    const serializer = new XMLSerializer();
    const str = serializer.serializeToString(el);
    const img = new Image();
    const svgBlob = new Blob([str], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 1800;
      canvas.height = 1200;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-app').trim();
        if (bg) {
          ctx.fillStyle = bg;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.drawImage(img, 0, 0);
        const pngUrl = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `${connection.name}-er.png`;
        a.click();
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
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('db.erFilterPlaceholder')}
            className="skin-input h-[24px] w-[180px] px-2 text-primary outline-none"
          />
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
            className="cursor-pointer rounded-[4px] border border-subtle px-2 py-0.5 text-secondary hover:bg-hover"
          >
            -
          </button>
          <span className="font-mono text-muted">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
            className="cursor-pointer rounded-[4px] border border-subtle px-2 py-0.5 text-secondary hover:bg-hover"
          >
            +
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={exportSvg}
            className="h-[24px] cursor-pointer rounded-[4px] border border-subtle px-2 text-secondary hover:bg-hover hover:text-primary"
          >
            {t('db.erExportSvg')}
          </button>
          <button
            type="button"
            onClick={exportPng}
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
        onMouseMove={(e) => {
          if (!dragging) return;
          const dx = (e.clientX - dragging.startX) / zoom;
          const dy = (e.clientY - dragging.startY) / zoom;
          setPositions((prev) => ({
            ...prev,
            [dragging.table]: { x: dragging.origX + dx, y: dragging.origY + dy },
          }));
        }}
        onMouseUp={() => setDragging(null)}
      >
        <svg
          ref={svgRef}
          role="img"
          aria-label={t('db.openEr')}
          className="h-full w-full select-none"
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

            {tables.map((tbl) => {
              const p = posMap.get(tbl.name);
              if (!p) return null;
              const isSel = Boolean(selected[tbl.name]);
              const shownCols = tbl.columns.slice(0, 10);
              return (
                <g
                  key={tbl.name}
                  tabIndex={0}
                  transform={`translate(${p.x}, ${p.y})`}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setDragging({
                      table: tbl.name,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: p.x,
                      origY: p.y,
                    });
                  }}
                  onClick={() => setSelected((prev) => ({ ...prev, [tbl.name]: !prev[tbl.name] }))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelected((prev) => ({ ...prev, [tbl.name]: !prev[tbl.name] }));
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
                  <rect
                    width={cardWidth}
                    height={p.h}
                    rx={6}
                    fill="var(--bg-surface)"
                    stroke={isSel ? 'var(--accent)' : 'var(--border-strong)'}
                    strokeWidth={isSel ? 2 : 1}
                  />
                  <rect width={cardWidth} height={headerH} rx={6} fill="var(--bg-sidebar)" />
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
              );
            })}
          </g>
        </svg>

        <div className="absolute right-3 bottom-3 flex gap-1">
          <button
            type="button"
            aria-label="Pan left"
            onClick={() => setPan((p) => ({ ...p, x: p.x + 40 }))}
            className="cursor-pointer rounded-[4px] border border-subtle bg-surface/80 px-2 py-0.5 text-[10px] text-secondary"
          >
            &lt;
          </button>
          <button
            type="button"
            onClick={() => setPan({ x: 24, y: 24 })}
            className="cursor-pointer rounded-[4px] border border-subtle bg-surface/80 px-2 py-0.5 text-[10px] text-secondary"
          >
            Reset
          </button>
          <button
            type="button"
            aria-label="Pan right"
            onClick={() => setPan((p) => ({ ...p, x: p.x - 40 }))}
            className="cursor-pointer rounded-[4px] border border-subtle bg-surface/80 px-2 py-0.5 text-[10px] text-secondary"
          >
            &gt;
          </button>
        </div>
      </div>
    </div>
  );
}
