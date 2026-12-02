import { useEffect, useState } from 'react';

import type {
  DbConnectionConfig,
  DbConnectionSaveRequest,
  DbEngine,
  DbEnvTag,
  DbImportedConnectionCandidate,
  DbSslMode,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import {
  dbConnectionTest,
  dbConnectionsList,
  dbDriverInstall,
  dbImportCompetitorScan,
  dbParseUri,
  normalizeIpcError,
  pickExecutableFile,
} from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { pathBasename } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import {
  ModalShell,
  SegmentedControl,
  Select,
  Switch,
  usePresence,
} from '@/design-system/primitives';
import { useRemoteStore } from '@/features/remote';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { useDatabaseStore } from './store';

const ENGINES: { id: DbEngine; label: string; port: number | null; sidecar?: boolean }[] = [
  { id: 'postgres', label: 'PostgreSQL', port: 5432 },
  { id: 'mysql', label: 'MySQL', port: 3306 },
  { id: 'sqlite', label: 'SQLite', port: null },
  { id: 'redis', label: 'Redis', port: 6379 },
  { id: 'duckdb', label: 'DuckDB', port: null, sidecar: true },
  { id: 'mongodb', label: 'MongoDB', port: 27017, sidecar: true },
  { id: 'clickhouse', label: 'ClickHouse', port: 8123, sidecar: true },
  { id: 'mssql', label: 'SQL Server', port: 1433, sidecar: true },
];

const BUILTIN_ENGINES = ENGINES.filter((e) => !e.sidecar);
const EXTENSION_ENGINES = ENGINES.filter((e) => e.sidecar);

export function DbConnectionModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const open = useDatabaseStore((s) => s.connectionModalOpen);
  const projectRoot = useDatabaseStore((s) => s.projectRoot);
  const editing = useDatabaseStore((s) => s.editingConnection);
  const prefill = useDatabaseStore((s) => s.prefillSource);
  const drivers = useDatabaseStore((s) => s.drivers);
  const close = useDatabaseStore((s) => s.closeConnectionModal);
  const loadDrivers = useDatabaseStore((s) => s.loadDrivers);
  const saveConnection = useDatabaseStore((s) => s.saveConnection);
  const deleteConnection = useDatabaseStore((s) => s.deleteConnection);
  const connectAndInspect = useDatabaseStore((s) => s.connectAndInspect);

  const sshHosts = useRemoteStore((s) => (s.globalHosts.length > 0 ? s.globalHosts : s.hosts));
  const loadGlobalSshHosts = useRemoteStore((s) => s.loadGlobalHosts);
  const tunnelCapableSshHosts = sshHosts.filter((h) => h.role === 'server' || h.role === 'bastion');

  const [tab, setTab] = useState<'form' | 'import' | 'link'>('form');
  const [uriInput, setUriInput] = useState('');
  const [name, setName] = useState('');
  const [engine, setEngine] = useState<DbEngine>('postgres');
  const [envTag, setEnvTag] = useState<DbEnvTag>('dev');
  const [host, setHost] = useState('127.0.0.1');
  const [port, setPort] = useState('5432');
  const [database, setDatabase] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [filePath, setFilePath] = useState('');
  const [sslMode, setSslMode] = useState<DbSslMode>('disable');
  const [caCertPath, setCaCertPath] = useState('');
  const [sshHostId, setSshHostId] = useState('');
  const [redisDb, setRedisDb] = useState('0');
  const [readOnly, setReadOnly] = useState(false);
  const [mcpAllowed, setMcpAllowed] = useState(false);
  const [workbenchVisible, setWorkbenchVisible] = useState(false);
  const [testing, setTesting] = useState(false);

  const [sidecarSource, setSidecarSource] = useState('');
  const [sidecarSha, setSidecarSha] = useState('');
  const [installingDriver, setInstallingDriver] = useState(false);

  const [importedList, setImportedList] = useState<DbImportedConnectionCandidate[]>([]);
  const [scanningImport, setScanningImport] = useState(false);
  const [linkableList, setLinkableList] = useState<DbConnectionConfig[]>([]);

  useEffect(() => {
    if (!open) return;
    void loadDrivers();
    void loadGlobalSshHosts();
    setTab('form');
    setUriInput('');
    setPassword('');
    if (editing) {
      setName(editing.name);
      setEngine(editing.engine);
      setEnvTag(editing.envTag);
      setHost(editing.host ?? '127.0.0.1');
      setPort(editing.port ? String(editing.port) : '');
      setDatabase(editing.database ?? '');
      setUsername(editing.username ?? '');
      setFilePath(editing.filePath ?? '');
      setSslMode(editing.sslMode);
      setCaCertPath(editing.caCertPath ?? '');
      setSshHostId(editing.sshHostId ?? '');
      setRedisDb(String(editing.redisDb ?? 0));
      setReadOnly(editing.readOnly);
      setMcpAllowed(editing.mcpReadonlyAllowed);
      setWorkbenchVisible(editing.workbenchVisible);
    } else if (prefill) {
      setName(prefill.label);
      setEngine(prefill.engine);
      setEnvTag(prefill.suggestedEnvTag);
      setHost(prefill.host ?? '127.0.0.1');
      setPort(prefill.port ? String(prefill.port) : '');
      setDatabase(prefill.database ?? '');
      setUsername(prefill.username ?? '');
      setPassword(prefill.password ?? '');
      setFilePath(prefill.filePath ?? '');
      setSslMode('disable');
      setCaCertPath('');
      setSshHostId('');
      setRedisDb(
        prefill.engine === 'redis' && prefill.database && /^\d+$/.test(prefill.database)
          ? prefill.database
          : '0',
      );
      setReadOnly(prefill.suggestedEnvTag === 'prod');
      setMcpAllowed(false);
      setWorkbenchVisible(!projectRoot);
    } else {
      setName('');
      setEngine('postgres');
      setEnvTag('dev');
      setHost('127.0.0.1');
      setPort('5432');
      setDatabase('');
      setUsername('');
      setFilePath('');
      setSslMode('disable');
      setCaCertPath('');
      setSshHostId('');
      setRedisDb('0');
      setReadOnly(false);
      setMcpAllowed(false);
      setWorkbenchVisible(!projectRoot);
    }
    void dbConnectionsList('*')
      .then((all) => {
        const curIds = new Set(useDatabaseStore.getState().connections.map((c) => c.id));
        setLinkableList(all.filter((c) => !curIds.has(c.id)));
      })
      .catch(() => {});
  }, [open, editing, prefill, projectRoot, loadDrivers, loadGlobalSshHosts]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const isFileEngine = engine === 'sqlite' || engine === 'duckdb';
  const driverInfo = drivers.find((d) => d.engine === engine);

  const buildSaveReq = (): DbConnectionSaveRequest => {
    const parsedPort = Number.parseInt(port, 10);
    const cfg: DbConnectionConfig = {
      id: editing?.id ?? '',
      name:
        name.trim() || (isFileEngine ? pathBasename(filePath) || 'Local DB' : `${engine}@${host}`),
      engine,
      envTag,
      host: isFileEngine ? null : host.trim() || '127.0.0.1',
      port: isFileEngine || !Number.isFinite(parsedPort) ? null : parsedPort,
      database: database.trim() || null,
      username: username.trim() || null,
      filePath: isFileEngine ? filePath.trim() || null : null,
      sslMode,
      caCertPath: caCertPath.trim() || null,
      sshHostId: sshHostId || null,
      secretRefId: editing?.secretRefId ?? null,
      tlsSecretRefId: editing?.tlsSecretRefId ?? null,
      readOnly: envTag === 'prod' ? true : readOnly,
      mcpReadonlyAllowed: envTag === 'prod' ? false : mcpAllowed,
      pinnedProjectRoots: editing ? editing.pinnedProjectRoots : projectRoot ? [projectRoot] : [],
      workbenchVisible: projectRoot ? workbenchVisible : true,
      redisDb:
        engine === 'redis' ? Math.min(15, Math.max(0, Number.parseInt(redisDb, 10) || 0)) : null,
      extraParams: editing?.extraParams ?? {},
    };
    return {
      config: cfg,
      password: password.trim() ? password : null,
      clearPassword: false,
      tlsPassphrase: null,
      clearTlsPassphrase: false,
      discoveredSourceId: prefill?.id ?? null,
    };
  };

  const handleParseUri = async () => {
    if (!uriInput.trim()) return;
    try {
      const parsed = await dbParseUri(uriInput);
      setEngine(parsed.engine);
      setEnvTag(parsed.suggestedEnvTag);
      setName(parsed.suggestedName);
      setHost(parsed.host ?? '127.0.0.1');
      setPort(parsed.port ? String(parsed.port) : '');
      setDatabase(parsed.database ?? '');
      setUsername(parsed.username ?? '');
      setPassword(parsed.password ?? '');
      setFilePath(parsed.filePath ?? '');
      setSslMode(parsed.sslMode);
      if (parsed.engine === 'redis') {
        setRedisDb(String(parsed.redisDb ?? 0));
      }
      if (parsed.suggestedEnvTag === 'prod') {
        setReadOnly(true);
        setMcpAllowed(false);
      }
      showToast(t('db.uriParsedToast', { engine: parsed.engine }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const res = await dbConnectionTest(buildSaveReq());
      if (res.ok) {
        showToast(
          t('db.testSuccessToast', {
            ms: Number(res.latencyMs),
            version: res.serverVersion ?? engine,
          }),
          'info',
        );
      } else {
        showToast(
          formatAppError({ code: 'DB_ERROR', message: res.message, params: null }, t),
          'error',
        );
      }
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    try {
      const saved = await saveConnection(buildSaveReq());
      close();
      void connectAndInspect(saved.id, true);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const handleScanImport = async () => {
    setScanningImport(true);
    try {
      setImportedList(await dbImportCompetitorScan());
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setScanningImport(false);
    }
  };

  const handleImportCandidate = async (item: DbImportedConnectionCandidate) => {
    try {
      const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
      const candTuple = [
        item.engine,
        norm(item.host),
        item.port ?? 0,
        norm(item.database),
        norm(item.filePath ?? item.username),
      ].join('|');
      const allExisting = await dbConnectionsList('*');
      const matched = allExisting.find(
        (c) =>
          [
            c.engine,
            norm(c.host),
            c.port ?? 0,
            norm(c.database),
            norm(c.filePath ?? c.username),
          ].join('|') === candTuple,
      );
      if (matched) {
        const mergedRoots =
          projectRoot && !matched.pinnedProjectRoots.includes(projectRoot)
            ? [...matched.pinnedProjectRoots, projectRoot]
            : matched.pinnedProjectRoots;
        await saveConnection({
          config: {
            ...matched,
            pinnedProjectRoots: mergedRoots,
            workbenchVisible: matched.workbenchVisible || !projectRoot,
          },
          password: null,
          clearPassword: false,
          tlsPassphrase: null,
          clearTlsPassphrase: false,
          discoveredSourceId: null,
        });
        showToast(t('db.importedToast', { name: matched.name }), 'info');
        return;
      }
      await saveConnection({
        config: {
          id: '',
          name: item.name,
          engine: item.engine,
          envTag: item.envTag,
          host: item.host,
          port: item.port,
          database: item.database,
          username: item.username,
          filePath: item.filePath,
          sslMode: item.sslMode,
          caCertPath: null,
          sshHostId: null,
          secretRefId: null,
          tlsSecretRefId: null,
          readOnly: item.envTag === 'prod',
          mcpReadonlyAllowed: false,
          pinnedProjectRoots: projectRoot ? [projectRoot] : [],
          workbenchVisible: !projectRoot,
          redisDb: item.engine === 'redis' ? 0 : null,
          extraParams: {},
        },
        password: null,
        clearPassword: false,
        tlsPassphrase: null,
        clearTlsPassphrase: false,
        discoveredSourceId: null,
      });
      showToast(t('db.importedToast', { name: item.name }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  const footerNode =
    tab === 'form' ? (
      <>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px] font-medium disabled:opacity-50"
          >
            {testing ? t('db.testingLabel') : t('db.testBtn')}
          </button>
          {editing ? (
            <button
              type="button"
              onClick={() =>
                requestConfirm({
                  title: t('db.deleteBtn'),
                  body: t('db.deleteConfirmBody', { name: editing.name }),
                  onConfirm: () => {
                    void deleteConnection(editing.id).then(close);
                  },
                })
              }
              className="skin-btn-danger h-[30px] cursor-pointer px-2.5 text-[11.5px]"
            >
              {t('db.deleteBtn')}
            </button>
          ) : null}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={close}
            className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px]"
          >
            {t('db.transferCancelBtn')}
          </button>
          <button
            type="button"
            onClick={() => void handleSave()}
            className="skin-btn-primary h-[30px] cursor-pointer px-4 text-[11.5px] font-medium"
          >
            {t('db.saveBtn')}
          </button>
        </div>
      </>
    ) : null;

  return (
    <ModalShell
      open
      onClose={close}
      phase={phase}
      maxWidthClassName="max-w-[540px]"
      sheetClassName="max-h-[86vh]"
      headerIcon={
        <SkinIcon name="database" size={16} packId={packId} className="text-accent-alt" />
      }
      title={editing ? t('db.editConnection') : t('db.newConnection')}
      headerExtra={
        !editing ? (
          <SegmentedControl
            value={tab}
            onChange={(next) => {
              setTab(next);
              if (next === 'import' && importedList.length === 0) void handleScanImport();
            }}
            ariaLabel={t('db.newConnection')}
            options={[
              { id: 'form', label: t('db.tabManual') },
              ...(linkableList.length > 0
                ? [{ id: 'link' as const, label: t('db.tabLinkExisting') }]
                : []),
              { id: 'import', label: t('db.importCompetitor') },
            ]}
          />
        ) : undefined
      }
      footer={footerNode}
    >
      {tab === 'link' ? (
        <div className="flex-1 space-y-2 overflow-y-auto px-5 py-4 text-[12px]">
          {linkableList.map((conn) => (
            <div
              key={conn.id}
              className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2 font-medium text-primary">
                  <span className="truncate">{conn.name}</span>
                  <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
                    {conn.engine} · {conn.envTag}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">
                  {conn.filePath ?? `${conn.host ?? ''}:${conn.port ?? ''} ${conn.database ?? ''}`}
                </div>
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const nextPinned = projectRoot
                      ? Array.from(new Set([...conn.pinnedProjectRoots, projectRoot]))
                      : conn.pinnedProjectRoots;
                    const saved = await saveConnection({
                      config: {
                        ...conn,
                        pinnedProjectRoots: nextPinned,
                        workbenchVisible: projectRoot ? conn.workbenchVisible : true,
                      },
                      password: null,
                      clearPassword: false,
                      tlsPassphrase: null,
                      clearTlsPassphrase: false,
                      discoveredSourceId: null,
                    });
                    close();
                    await connectAndInspect(saved.id);
                  } catch (err: unknown) {
                    showToast(formatAppError(normalizeIpcError(err), t), 'error');
                  }
                }}
                className="skin-btn-primary h-[28px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
              >
                {t('db.linkExistingBtn')}
              </button>
            </div>
          ))}
        </div>
      ) : tab === 'import' ? (
        <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12px]">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => void handleScanImport()}
              className="skin-btn-secondary h-[30px] cursor-pointer px-3 text-[11.5px] font-medium"
            >
              {scanningImport ? t('db.testingLabel') : t('db.importScanBtn')}
            </button>
          </div>
          {importedList.length === 0 ? (
            <div className="skin-card-section py-10 text-center text-muted">
              {t('db.importEmpty')}
            </div>
          ) : (
            <div className="space-y-2">
              {importedList.map((item, idx) => (
                <div
                  key={`${item.app}-${item.name}-${idx}`}
                  className="skin-card-section flex items-center justify-between gap-3 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium text-primary">
                      <span className="truncate">{item.name}</span>
                      <span className="shrink-0 rounded-[4px] bg-active px-1.5 py-0.5 font-mono text-[10px] text-accent-alt">
                        {item.app} · {item.engine}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-muted">
                      {item.filePath ??
                        `${item.host ?? ''}:${item.port ?? ''} ${item.database ?? ''}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleImportCandidate(item)}
                    className="skin-btn-primary h-[28px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
                  >
                    {t('db.importAddBtn')}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-[12px]">
          {!editing ? (
            <div className="skin-card-section flex items-center gap-2 p-2">
              <input
                type="text"
                value={uriInput}
                onChange={(e) => setUriInput(e.target.value)}
                onKeyDown={(e) => !isImeComposing(e) && e.key === 'Enter' && void handleParseUri()}
                placeholder={t('db.uriPlaceholder')}
                className="skin-input h-[30px] min-w-0 flex-1 px-2.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
              />
              <button
                type="button"
                onClick={() => void handleParseUri()}
                className="skin-btn-secondary h-[30px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
              >
                {t('db.parseUriBtn')}
              </button>
            </div>
          ) : null}

          <section className="space-y-1.5">
            <h3 className="px-0.5 text-[11px] font-semibold text-muted">{t('db.sectionBasic')}</h3>
            <div className="skin-card-section space-y-3 p-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <span className="block text-[11px] text-secondary">{t('db.engineLabel')}</span>
                  <Select
                    value={engine}
                    onChange={(val) => {
                      const next = val as DbEngine;
                      setEngine(next);
                      const meta = ENGINES.find((item) => item.id === next);
                      if (meta && meta.port !== null && !editing) setPort(String(meta.port));
                    }}
                    ariaLabel={t('db.engineLabel')}
                    className="w-full"
                    options={[
                      ...BUILTIN_ENGINES.map((eng) => ({ value: eng.id, label: eng.label })),
                      ...EXTENSION_ENGINES.map((eng) => ({
                        value: eng.id,
                        label: `${eng.label} (Ext)`,
                      })),
                    ]}
                  />
                </div>
                <label className="space-y-1">
                  <span className="block text-[11px] text-secondary">{t('db.nameLabel')}</span>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={isFileEngine ? 'local.sqlite' : `${engine}@localhost`}
                    className="skin-input h-[30px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted outline-none"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-3 pt-0.5">
                <span className="text-[11.5px] text-secondary">{t('db.envTagLabel')}</span>
                <SegmentedControl
                  value={envTag}
                  onChange={(next) => {
                    setEnvTag(next);
                    if (next === 'prod') {
                      setReadOnly(true);
                      setMcpAllowed(false);
                    }
                  }}
                  ariaLabel={t('db.envTagLabel')}
                  options={[
                    { id: 'dev', label: 'DEV' },
                    { id: 'staging', label: 'STAGING' },
                    { id: 'prod', label: 'PROD' },
                  ]}
                />
              </div>

              {driverInfo && !driverInfo.installed ? (
                <div className="space-y-2 border-t border-subtle/60 pt-3 text-[11px]">
                  <div className="text-status-modified">{t('db.sidecarInstallHint')}</div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={sidecarSource}
                      onChange={(e) => setSidecarSource(e.target.value)}
                      placeholder={t('db.sidecarPathPlaceholder')}
                      className="skin-input h-[28px] flex-1 px-2 font-mono text-[11px] text-primary outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void pickExecutableFile().then((p) => {
                          if (p) setSidecarSource(p);
                        })
                      }
                      className="skin-btn-secondary h-[28px] cursor-pointer px-2.5 text-[11px]"
                    >
                      {t('db.transferPickFile')}
                    </button>
                  </div>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={sidecarSha}
                      onChange={(e) => setSidecarSha(e.target.value)}
                      placeholder={t('db.sidecarShaPlaceholder')}
                      className="skin-input h-[28px] flex-1 px-2 font-mono text-[11px] text-primary outline-none"
                    />
                    <button
                      type="button"
                      disabled={installingDriver || !sidecarSource.trim()}
                      onClick={async () => {
                        setInstallingDriver(true);
                        try {
                          await dbDriverInstall(engine, sidecarSource, sidecarSha || null, null);
                          await loadDrivers();
                          showToast(t('db.sidecarInstalledToast', { engine }), 'info');
                        } catch (err: unknown) {
                          showToast(formatAppError(normalizeIpcError(err), t), 'error');
                        } finally {
                          setInstallingDriver(false);
                        }
                      }}
                      className="skin-btn-primary h-[28px] cursor-pointer px-3 text-[11px] disabled:opacity-50"
                    >
                      {t('db.sidecarInstallBtn')}
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <section className="space-y-1.5">
            <h3 className="px-0.5 text-[11px] font-semibold text-muted">
              {t('db.sectionConnection')}
            </h3>
            <div className="skin-card-section space-y-3 p-3.5">
              {isFileEngine ? (
                <label className="block space-y-1">
                  <span className="block text-[11px] text-secondary">{t('db.filePathLabel')}</span>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={filePath}
                      onChange={(e) => setFilePath(e.target.value)}
                      className="skin-input h-[32px] min-w-0 flex-1 px-2.5 font-mono text-[11.5px] text-primary outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void pickExecutableFile(t('db.filePathLabel')).then((p) => {
                          if (p) setFilePath(p);
                        })
                      }
                      className="skin-btn-secondary h-[32px] shrink-0 cursor-pointer px-3 text-[11px]"
                    >
                      {t('db.transferPickFile')}
                    </button>
                  </div>
                </label>
              ) : (
                <>
                  <div className="grid grid-cols-12 gap-2.5">
                    <label className="col-span-9 space-y-1">
                      <span className="block text-[11px] text-secondary">{t('db.hostLabel')}</span>
                      <input
                        type="text"
                        value={host}
                        onChange={(e) => setHost(e.target.value)}
                        className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none"
                      />
                    </label>
                    <label className="col-span-3 space-y-1">
                      <span className="block text-[11px] text-secondary">{t('db.portLabel')}</span>
                      <input
                        type="text"
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none tabular-nums-strict"
                      />
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    {engine === 'redis' ? (
                      <label className="space-y-1">
                        <span className="block text-[11px] text-secondary">
                          {t('db.databaseLabel')} (0–15)
                        </span>
                        <input
                          type="number"
                          min={0}
                          max={15}
                          value={redisDb}
                          onChange={(e) => setRedisDb(e.target.value)}
                          className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none tabular-nums-strict"
                        />
                      </label>
                    ) : (
                      <label className="space-y-1">
                        <span className="block text-[11px] text-secondary">
                          {t('db.databaseLabel')}
                        </span>
                        <input
                          type="text"
                          value={database}
                          onChange={(e) => setDatabase(e.target.value)}
                          className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none"
                        />
                      </label>
                    )}
                    <label className="space-y-1">
                      <span className="block text-[11px] text-secondary">
                        {t('db.usernameLabel')}
                      </span>
                      <input
                        type="text"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none"
                      />
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-secondary">{t('db.passwordLabel')}</span>
                      {editing?.secretRefId ? (
                        <span className="rounded-[4px] bg-status-added/15 px-1.5 py-0.5 text-[10px] font-medium text-status-added">
                          {t('db.keychainSavedBadge')}
                        </span>
                      ) : null}
                    </div>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={
                        editing?.secretRefId || prefill?.hasPassword
                          ? t('db.passwordKeepPlaceholder')
                          : ''
                      }
                      className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
                    />
                  </label>
                </>
              )}
            </div>
          </section>

          <section className="space-y-1.5">
            <h3 className="px-0.5 text-[11px] font-semibold text-muted">
              {t('db.sectionSecurity')}
            </h3>
            <div className="skin-card-section divide-y divide-subtle/50">
              {!isFileEngine ? (
                <div className="grid grid-cols-2 gap-3 p-3.5">
                  <div className="space-y-1">
                    <span className="block text-[11px] text-secondary">{t('db.sslModeLabel')}</span>
                    <Select
                      value={sslMode}
                      onChange={(val) => setSslMode(val as DbSslMode)}
                      ariaLabel={t('db.sslModeLabel')}
                      className="w-full"
                      options={[
                        { value: 'disable', label: 'Disable' },
                        { value: 'prefer', label: 'Prefer' },
                        { value: 'require', label: 'Require TLS' },
                        { value: 'verify-ca', label: 'Verify CA' },
                        { value: 'verify-full', label: 'Verify Full' },
                      ]}
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="block text-[11px] text-secondary">
                      {t('db.sshTunnelLabel')}
                    </span>
                    <Select
                      value={sshHostId}
                      onChange={setSshHostId}
                      ariaLabel={t('db.sshTunnelLabel')}
                      className="w-full"
                      options={[
                        { value: '', label: t('db.sshTunnelNone') },
                        ...tunnelCapableSshHosts.map((h) => ({
                          value: h.id,
                          label: `${h.name} (${h.host})`,
                        })),
                      ]}
                    />
                  </div>
                </div>
              ) : null}
              {!isFileEngine && (sslMode === 'verify-ca' || sslMode === 'verify-full') ? (
                <label className="block space-y-1 px-3.5 pt-1 pb-2">
                  <span className="block text-[11px] text-secondary">
                    {t('db.caCertPathLabel')}
                  </span>
                  <input
                    type="text"
                    value={caCertPath}
                    onChange={(e) => setCaCertPath(e.target.value)}
                    placeholder="/path/to/ca.pem"
                    className="skin-input h-[28px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
                  />
                </label>
              ) : null}
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="text-[12px] text-primary">{t('db.readOnlyLabel')}</span>
                <Switch
                  checked={envTag === 'prod' ? true : readOnly}
                  disabled={envTag === 'prod'}
                  onCheckedChange={setReadOnly}
                  label={t('db.readOnlyLabel')}
                />
              </div>
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                <span className="text-[12px] text-primary">{t('db.mcpAllowedLabel')}</span>
                <Switch
                  checked={envTag === 'prod' ? false : mcpAllowed}
                  disabled={envTag === 'prod'}
                  onCheckedChange={setMcpAllowed}
                  label={t('db.mcpAllowedLabel')}
                />
              </div>
              {projectRoot ? (
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <span className="text-[12px] text-primary">{t('db.workbenchVisibleLabel')}</span>
                  <Switch
                    checked={workbenchVisible}
                    onCheckedChange={setWorkbenchVisible}
                    label={t('db.workbenchVisibleLabel')}
                  />
                </div>
              ) : null}
            </div>
          </section>
        </div>
      )}
    </ModalShell>
  );
}
