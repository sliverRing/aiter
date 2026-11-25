import { type ReactNode, useEffect, useState } from 'react';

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
  dbDriverInstall,
  dbImportCompetitorScan,
  dbParseUri,
  normalizeIpcError,
  pickExecutableFile,
} from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { SkinIcon } from '@/design-system/icons';
import { IconButton, Switch, usePresence } from '@/design-system/primitives';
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

function StyledSelect({
  label,
  value,
  onChange,
  packId,
  children,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  packId: string;
  children: ReactNode;
}) {
  return (
    <label className="space-y-1">
      <span className="block text-[11px] text-secondary">{label}</span>
      <div className="relative">
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="skin-input h-[32px] w-full appearance-none pr-7 pl-2.5 text-[12px] text-primary outline-none"
        >
          {children}
        </select>
        <SkinIcon
          name="chevron-down"
          size={14}
          packId={packId}
          className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-muted"
        />
      </div>
    </label>
  );
}

export function DbConnectionModal() {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const showToast = useToastStore((s) => s.showToast);
  const requestConfirm = useWorkspaceStore((s) => s.requestConfirm);

  const open = useDatabaseStore((s) => s.connectionModalOpen);
  const editing = useDatabaseStore((s) => s.editingConnection);
  const prefill = useDatabaseStore((s) => s.prefillSource);
  const drivers = useDatabaseStore((s) => s.drivers);
  const close = useDatabaseStore((s) => s.closeConnectionModal);
  const loadDrivers = useDatabaseStore((s) => s.loadDrivers);
  const saveConnection = useDatabaseStore((s) => s.saveConnection);
  const deleteConnection = useDatabaseStore((s) => s.deleteConnection);
  const connectAndInspect = useDatabaseStore((s) => s.connectAndInspect);

  const sshHosts = useRemoteStore((s) => s.hosts);
  const loadSshHosts = useRemoteStore((s) => s.loadHosts);

  const [tab, setTab] = useState<'form' | 'import'>('form');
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
  const [sshHostId, setSshHostId] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [mcpAllowed, setMcpAllowed] = useState(false);
  const [testing, setTesting] = useState(false);

  const [sidecarSource, setSidecarSource] = useState('');
  const [sidecarSha, setSidecarSha] = useState('');
  const [installingDriver, setInstallingDriver] = useState(false);

  const [importedList, setImportedList] = useState<DbImportedConnectionCandidate[]>([]);
  const [scanningImport, setScanningImport] = useState(false);

  useEffect(() => {
    if (!open) return;
    void loadDrivers();
    void loadSshHosts();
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
      setSshHostId(editing.sshHostId ?? '');
      setReadOnly(editing.readOnly);
      setMcpAllowed(editing.mcpReadonlyAllowed);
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
      setSshHostId('');
      setReadOnly(prefill.suggestedEnvTag === 'prod');
      setMcpAllowed(false);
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
      setSshHostId('');
      setReadOnly(false);
      setMcpAllowed(false);
    }
  }, [open, editing, prefill, loadDrivers, loadSshHosts]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close]);

  const { mounted, phase } = usePresence(open, 150);
  if (!mounted) return null;

  const isFileEngine = engine === 'sqlite' || engine === 'duckdb';
  const driverInfo = drivers.find((d) => d.engine === engine);

  const buildSaveReq = (): DbConnectionSaveRequest => {
    const parsedPort = Number.parseInt(port, 10);
    const cfg: DbConnectionConfig = {
      id: editing?.id ?? '',
      name:
        name.trim() ||
        (isFileEngine ? filePath.split('/').pop() || 'Local DB' : `${engine}@${host}`),
      engine,
      envTag,
      host: isFileEngine ? null : host.trim() || '127.0.0.1',
      port: isFileEngine || !Number.isFinite(parsedPort) ? null : parsedPort,
      database: database.trim() || null,
      username: username.trim() || null,
      filePath: isFileEngine ? filePath.trim() || null : null,
      sslMode,
      sshHostId: sshHostId || null,
      secretRefId: editing?.secretRefId ?? null,
      tlsSecretRefId: editing?.tlsSecretRefId ?? null,
      readOnly: envTag === 'prod' ? true : readOnly,
      mcpReadonlyAllowed: envTag === 'prod' ? false : mcpAllowed,
      pinnedProjectRoots: editing?.pinnedProjectRoots ?? [],
      redisDb: engine === 'redis' ? 0 : null,
      extraParams: editing?.extraParams ?? {},
    };
    return {
      config: cfg,
      password: password.trim() ? password : null,
      clearPassword: false,
      tlsPassphrase: null,
      clearTlsPassphrase: false,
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
        showToast(res.message, 'error');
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
          sshHostId: null,
          secretRefId: null,
          tlsSecretRefId: null,
          readOnly: item.envTag === 'prod',
          mcpReadonlyAllowed: false,
          pinnedProjectRoots: [],
          redisDb: item.engine === 'redis' ? 0 : null,
          extraParams: {},
        },
        password: null,
        clearPassword: false,
        tlsPassphrase: null,
        clearTlsPassphrase: false,
      });
      showToast(t('db.importedToast', { name: item.name }), 'info');
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    }
  };

  return (
    <div
      data-phase={phase}
      className="overlay-backdrop fixed inset-0 z-50 flex items-center justify-center bg-app/55 px-4 backdrop-blur-xs"
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <div
        data-phase={phase}
        className="overlay-sheet glass-surface skin-modal flex max-h-[86vh] w-full max-w-[540px] flex-col overflow-hidden rounded-skin-md"
      >
        <div className="flex items-center justify-between border-b border-subtle/60 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <SkinIcon name="database" size={16} packId={packId} className="text-accent-alt" />
            <span className="font-display text-[13px] font-semibold text-primary">
              {editing ? t('db.editConnection') : t('db.newConnection')}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {!editing ? (
              <div className="flex items-center gap-0.5 rounded-skin-sm bg-sidebar p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTab('form')}
                  className={[
                    'h-[24px] cursor-pointer rounded-[5px] px-2.5 transition-colors',
                    tab === 'form'
                      ? 'bg-active font-medium text-primary'
                      : 'text-secondary hover:text-primary',
                  ].join(' ')}
                >
                  {t('db.tabManual')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('import');
                    if (importedList.length === 0) void handleScanImport();
                  }}
                  className={[
                    'h-[24px] cursor-pointer rounded-[5px] px-2.5 transition-colors',
                    tab === 'import'
                      ? 'bg-active font-medium text-primary'
                      : 'text-secondary hover:text-primary',
                  ].join(' ')}
                >
                  {t('db.importCompetitor')}
                </button>
              </div>
            ) : null}
            <IconButton label={t('confirm.cancel')} onClick={close}>
              <SkinIcon name="close" size={14} packId={packId} />
            </IconButton>
          </div>
        </div>

        {tab === 'import' ? (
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
                  onKeyDown={(e) => e.key === 'Enter' && void handleParseUri()}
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
              <h3 className="px-0.5 text-[11px] font-semibold text-muted">
                {t('db.sectionBasic')}
              </h3>
              <div className="skin-card-section space-y-3 p-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <StyledSelect
                    label={t('db.engineLabel')}
                    value={engine}
                    packId={packId}
                    onChange={(val) => {
                      const next = val as DbEngine;
                      setEngine(next);
                      const meta = ENGINES.find((item) => item.id === next);
                      if (meta && meta.port !== null && !editing) setPort(String(meta.port));
                    }}
                  >
                    <optgroup label={t('db.engineGroupBuiltin')}>
                      {BUILTIN_ENGINES.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label={t('db.engineGroupExtension')}>
                      {EXTENSION_ENGINES.map((eng) => (
                        <option key={eng.id} value={eng.id}>
                          {eng.label}
                        </option>
                      ))}
                    </optgroup>
                  </StyledSelect>
                  <label className="space-y-1">
                    <span className="block text-[11px] text-secondary">{t('db.nameLabel')}</span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={isFileEngine ? 'local.sqlite' : `${engine}@localhost`}
                      className="skin-input h-[32px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted outline-none"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between gap-3 pt-0.5">
                  <span className="text-[11.5px] text-secondary">{t('db.envTagLabel')}</span>
                  <div className="flex items-center gap-0.5 rounded-skin-sm bg-sidebar p-0.5 text-[11px]">
                    {(
                      [
                        {
                          id: 'dev',
                          label: 'DEV',
                          activeCls: 'bg-active font-semibold text-status-added',
                        },
                        {
                          id: 'staging',
                          label: 'STAGING',
                          activeCls: 'bg-active font-semibold text-status-modified',
                        },
                        {
                          id: 'prod',
                          label: 'PROD',
                          activeCls: 'bg-active font-semibold text-status-deleted',
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setEnvTag(opt.id);
                          if (opt.id === 'prod') {
                            setReadOnly(true);
                            setMcpAllowed(false);
                          }
                        }}
                        className={[
                          'h-[24px] cursor-pointer rounded-[5px] px-2.5 font-mono text-[10.5px] transition-colors',
                          envTag === opt.id ? opt.activeCls : 'text-secondary hover:text-primary',
                        ].join(' ')}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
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
                    <span className="block text-[11px] text-secondary">
                      {t('db.filePathLabel')}
                    </span>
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
                        <span className="block text-[11px] text-secondary">
                          {t('db.hostLabel')}
                        </span>
                        <input
                          type="text"
                          value={host}
                          onChange={(e) => setHost(e.target.value)}
                          className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none"
                        />
                      </label>
                      <label className="col-span-3 space-y-1">
                        <span className="block text-[11px] text-secondary">
                          {t('db.portLabel')}
                        </span>
                        <input
                          type="text"
                          value={port}
                          onChange={(e) => setPort(e.target.value)}
                          className="skin-input h-[32px] w-full px-2.5 font-mono text-[11.5px] text-primary outline-none tabular-nums-strict"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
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
                        placeholder={editing?.secretRefId ? t('db.passwordKeepPlaceholder') : ''}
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
                    <StyledSelect
                      label={t('db.sslModeLabel')}
                      value={sslMode}
                      packId={packId}
                      onChange={(val) => setSslMode(val as DbSslMode)}
                    >
                      <option value="disable">Disable</option>
                      <option value="prefer">Prefer</option>
                      <option value="require">Require TLS</option>
                    </StyledSelect>
                    <StyledSelect
                      label={t('db.sshTunnelLabel')}
                      value={sshHostId}
                      packId={packId}
                      onChange={setSshHostId}
                    >
                      <option value="">{t('db.sshTunnelNone')}</option>
                      {sshHosts.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name} ({h.host})
                        </option>
                      ))}
                    </StyledSelect>
                  </div>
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
              </div>
            </section>
          </div>
        )}

        {tab === 'form' ? (
          <div className="flex items-center justify-between border-t border-subtle/60 bg-sidebar/35 px-5 py-3">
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
                  className="h-[30px] cursor-pointer rounded-skin-sm px-2.5 text-[11.5px] text-status-deleted transition-colors hover:bg-status-deleted/15"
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
          </div>
        ) : null}
      </div>
    </div>
  );
}
