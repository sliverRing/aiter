import { useEffect, useState } from 'react';

import type {
  SshAuthMethod,
  SshEnvTag,
  SshHostConfig,
  SshHostRole,
} from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError, pickExecutableFile } from '@/core/ipc';
import { isImeComposing } from '@/core/shortcuts/ime';
import { useToastStore } from '@/core/toast';
import { joinFsPath, pathIncludes } from '@/core/utils';
import { SkinIcon } from '@/design-system/icons';
import { SegmentedControl, Select } from '@/design-system/primitives';
import { useWorkspaceStore } from '@/features/workspace';
import { useSkinStore } from '@/skins';
import { parseSshCommand } from './sshCommandParser';
import { useRemoteStore } from './store';

export interface SshHostEditorState {
  canSubmit: boolean;
  saving: boolean;
}

export interface SshHostEditorProps {
  formId: string;
  initial: SshHostConfig;
  allHosts: SshHostConfig[];
  currentProjectRoot?: string | null | undefined;
  onSaved: (saved: SshHostConfig) => void;
  onStateChange?: ((state: SshHostEditorState) => void) | undefined;
}

export function SshHostEditor({
  formId,
  initial,
  allHosts,
  currentProjectRoot,
  onSaved,
  onStateChange,
}: SshHostEditorProps) {
  const { t } = useI18n();
  const packId = useSkinStore((s) => s.activeSkin.icons.packId);
  const saveHost = useRemoteStore((s) => s.saveHost);
  const patchHostPrefs = useRemoteStore((s) => s.patchHostPrefs);
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const showToast = useToastStore((s) => s.showToast);
  const isReadOnlySshConfig = initial.source === 'ssh-config';

  const [cliPaste, setCliPaste] = useState('');
  const [name, setName] = useState(initial.name);
  const [group, setGroup] = useState(initial.group ?? '');
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(String(initial.port || 22));
  const [username, setUsername] = useState(initial.username);
  const [authMethod, setAuthMethod] = useState<SshAuthMethod>(initial.authMethod);
  const [privateKeyPath, setPrivateKeyPath] = useState(initial.privateKeyPath ?? '');
  const [secretInput, setSecretInput] = useState('');
  const [hasSavedSecret, setHasSavedSecret] = useState(Boolean(initial.secretRefId));
  const [clearSecret, setClearSecret] = useState(false);
  const [jumpHostId, setJumpHostId] = useState(initial.jumpHostId ?? '');
  const [defaultRemoteDir, setDefaultRemoteDir] = useState(initial.defaultRemoteDir ?? '');
  const [envTag, setEnvTag] = useState<SshEnvTag | ''>(initial.envTag ?? '');
  const [roleOverride, setRoleOverride] = useState<SshHostRole | ''>(initial.roleOverride ?? '');
  const [saving, setSaving] = useState(false);

  const handleParseCli = () => {
    const parsed = parseSshCommand(cliPaste);
    if (!parsed) {
      showToast(t('remote.cliParseEmptyToast'), 'error');
      return;
    }
    if (!name.trim() && parsed.name) setName(parsed.name);
    setHost(parsed.host);
    setPort(String(parsed.port));
    if (parsed.username) setUsername(parsed.username);
    if (parsed.authMethod) setAuthMethod(parsed.authMethod);
    if (parsed.privateKeyPath) setPrivateKeyPath(parsed.privateKeyPath);
    if (parsed.jumpHostHint) {
      const matchedJump = allHosts.find(
        (h) => h.name === parsed.jumpHostHint || h.host === parsed.jumpHostHint,
      );
      if (matchedJump) setJumpHostId(matchedJump.id);
    }
    showToast(t('remote.cliParsedToast'), 'info');
  };

  const handleBrowseKey = async () => {
    const defaultDir = homeDir ? joinFsPath(homeDir, '.ssh') : undefined;
    const picked = await pickExecutableFile(t('remote.browseKeyBtn'), defaultDir);
    if (picked) {
      setPrivateKeyPath(picked);
      setAuthMethod('privateKey');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const nextRoots =
        currentProjectRoot && !pathIncludes(initial.pinnedProjectRoots, currentProjectRoot)
          ? [...initial.pinnedProjectRoots, currentProjectRoot]
          : initial.pinnedProjectRoots;
      if (isReadOnlySshConfig) {
        const updated = await patchHostPrefs({
          hostId: initial.id,
          envTag: envTag || null,
          roleOverride: roleOverride || null,
          defaultRemoteDir: defaultRemoteDir.trim() || null,
          pinnedProjectRoots: nextRoots,
          workbenchVisible: initial.workbenchVisible,
        });
        showToast(t('remote.hostSavedToast', { name: updated.name }), 'info');
        onSaved(updated);
        return;
      }
      const numericPort = Number.parseInt(port, 10);
      const validPort =
        Number.isFinite(numericPort) && numericPort >= 1 && numericPort <= 65535 ? numericPort : 22;
      const saved = await saveHost({
        host: {
          id: initial.id,
          name: name.trim() || host.trim(),
          group: group.trim() || null,
          host: host.trim(),
          port: validPort,
          username: username.trim(),
          authMethod,
          privateKeyPath: privateKeyPath.trim() || null,
          secretRefId: initial.secretRefId,
          jumpHostId: jumpHostId || null,
          defaultRemoteDir: defaultRemoteDir.trim() || null,
          envTag: envTag || null,
          env: initial.env,
          source: 'aiter',
          role: roleOverride || initial.role,
          roleOverride: roleOverride || null,
          pinnedProjectRoots: nextRoots,
          workbenchVisible: initial.workbenchVisible,
          lastConnectedAtMs: initial.lastConnectedAtMs,
        },
        secretValue: secretInput ? secretInput : null,
        clearSecret,
      });
      showToast(t('remote.hostSavedToast', { name: saved.name }), 'info');
      onSaved(saved);
    } catch (err: unknown) {
      showToast(formatAppError(normalizeIpcError(err), t), 'error');
    } finally {
      setSaving(false);
    }
  };

  const jumpCandidates = allHosts.filter(
    (h) => h.id !== initial.id && (h.role === 'server' || h.role === 'bastion'),
  );
  const canSubmit = isReadOnlySshConfig || host.trim().length > 0;

  useEffect(() => {
    onStateChange?.({ canSubmit, saving });
  }, [canSubmit, onStateChange, saving]);

  return (
    <form
      id={formId}
      onSubmit={(e) => void handleSubmit(e)}
      className="mx-auto max-w-[640px] space-y-4 px-5 py-4 text-[12px]"
    >
      {isReadOnlySshConfig ? (
        <div className="skin-card-section flex items-center gap-2 px-3 py-2 text-[11px] text-secondary">
          <SkinIcon
            name="remote-server"
            size={14}
            packId={packId}
            className="shrink-0 text-accent-alt"
          />
          <span>{t('remote.sshConfigReadOnlyHint')}</span>
        </div>
      ) : (
        <div className="skin-card-section flex items-center gap-2 p-2">
          <SkinIcon
            name="cli-shell"
            size={14}
            packId={packId}
            className="ml-1 shrink-0 text-muted"
          />
          <input
            type="text"
            value={cliPaste}
            onChange={(e) => setCliPaste(e.target.value)}
            onKeyDown={(e) => {
              if (!isImeComposing(e) && e.key === 'Enter') {
                e.preventDefault();
                handleParseCli();
              }
            }}
            placeholder={t('remote.pasteCliPlaceholder')}
            className="skin-input h-[30px] min-w-0 flex-1 px-2.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
          />
          <button
            type="button"
            onClick={handleParseCli}
            className="skin-btn-secondary h-[30px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
          >
            {t('remote.parseCliBtn')}
          </button>
        </div>
      )}

      <section className="space-y-1.5">
        <h3 className="px-0.5 text-[11px] font-semibold text-muted">{t('remote.sectionBasic')}</h3>
        <div className="skin-card-section space-y-3 p-3.5">
          <div className="grid grid-cols-2 gap-3">
            <label className="space-y-1">
              <span className="block text-[11px] text-secondary">{t('remote.fieldName')}</span>
              <input
                type="text"
                disabled={isReadOnlySshConfig}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('remote.namePlaceholder')}
                className="skin-input h-[30px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted outline-none disabled:opacity-60"
              />
            </label>
            <label className="space-y-1">
              <span className="block text-[11px] text-secondary">{t('remote.fieldGroup')}</span>
              <input
                type="text"
                disabled={isReadOnlySshConfig}
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder={t('remote.groupPlaceholder')}
                className="skin-input h-[30px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted outline-none disabled:opacity-60"
              />
            </label>
          </div>

          <div className="grid grid-cols-12 gap-2.5">
            <label className="col-span-6 space-y-1">
              <span className="block text-[11px] text-secondary">{t('remote.fieldHost')}</span>
              <input
                type="text"
                required
                disabled={isReadOnlySshConfig}
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder={t('remote.hostPlaceholder')}
                className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none disabled:opacity-60"
              />
            </label>
            <label className="col-span-4 space-y-1">
              <span className="block text-[11px] text-secondary">{t('remote.fieldUser')}</span>
              <input
                type="text"
                disabled={isReadOnlySshConfig}
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="root"
                className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none disabled:opacity-60"
              />
            </label>
            <label className="col-span-2 space-y-1">
              <span className="block text-[11px] text-secondary">{t('remote.fieldPort')}</span>
              <input
                type="text"
                inputMode="numeric"
                disabled={isReadOnlySshConfig}
                value={port}
                onChange={(e) => setPort(e.target.value.replace(/[^\d]/g, ''))}
                placeholder="22"
                className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none tabular-nums-strict disabled:opacity-60"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <span className="text-[11.5px] text-secondary">{t('remote.fieldEnvTag')}</span>
            <SegmentedControl
              value={envTag}
              onChange={(val) => setEnvTag(val as SshEnvTag | '')}
              ariaLabel={t('remote.fieldEnvTag')}
              options={[
                { id: '', label: t('remote.envNone') },
                { id: 'dev', label: 'DEV' },
                { id: 'staging', label: 'STAGING' },
                { id: 'prod', label: 'PROD' },
              ]}
            />
          </div>

          <div className="flex items-center justify-between gap-3 pt-0.5">
            <span className="text-[11.5px] text-secondary">{t('remote.roleLabel')}</span>
            <Select
              value={roleOverride}
              onChange={(val) => setRoleOverride(val as SshHostRole | '')}
              ariaLabel={t('remote.roleLabel')}
              className="w-[180px]"
              options={[
                {
                  value: '',
                  label: `${t('remote.roleAuto')} (${t(`remote.role.${initial.role}`)})`,
                },
                { value: 'server', label: t('remote.role.server') },
                { value: 'bastion', label: t('remote.role.bastion') },
                { value: 'sftp-only', label: t('remote.role.sftp-only') },
                { value: 'git-identity', label: t('remote.role.git-identity') },
              ]}
            />
          </div>
        </div>
      </section>

      {isReadOnlySshConfig ? (
        <section className="space-y-1.5">
          <div className="skin-card-section p-3.5">
            <label className="block space-y-1">
              <span className="block text-[11px] text-secondary">
                {t('remote.fieldDefaultDir')}
              </span>
              <input
                type="text"
                value={defaultRemoteDir}
                onChange={(e) => setDefaultRemoteDir(e.target.value)}
                placeholder="/srv/app"
                className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
              />
            </label>
          </div>
        </section>
      ) : (
        <section className="space-y-1.5">
          <h3 className="px-0.5 text-[11px] font-semibold text-muted">{t('remote.sectionAuth')}</h3>
          <div className="skin-card-section space-y-3 p-3.5">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11.5px] text-secondary">{t('remote.fieldAuthMethod')}</span>
              <SegmentedControl
                value={authMethod}
                onChange={(val) => setAuthMethod(val as SshAuthMethod)}
                ariaLabel={t('remote.fieldAuthMethod')}
                options={[
                  { id: 'agent', label: t('remote.authAgentShort') },
                  { id: 'privateKey', label: t('remote.authPrivateKey') },
                  { id: 'password', label: t('remote.authPasswordShort') },
                ]}
              />
            </div>

            {authMethod === 'privateKey' ? (
              <div className="space-y-1">
                <span className="block text-[11px] text-secondary">
                  {t('remote.fieldPrivateKeyPath')}
                </span>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={privateKeyPath}
                    onChange={(e) => setPrivateKeyPath(e.target.value)}
                    placeholder="~/.ssh/id_ed25519"
                    className="skin-input h-[30px] min-w-0 flex-1 px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleBrowseKey()}
                    className="skin-btn-secondary h-[30px] shrink-0 cursor-pointer px-3 text-[11px] font-medium"
                  >
                    {t('remote.browseKeyBtn')}
                  </button>
                </div>
              </div>
            ) : null}

            {authMethod !== 'agent' ? (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-secondary">{t('remote.fieldSecret')}</span>
                  {hasSavedSecret && !clearSecret ? (
                    <div className="flex items-center gap-1.5">
                      <span className="rounded-[4px] bg-status-added/15 px-1.5 py-0.5 text-[10px] font-medium text-status-added">
                        {t('remote.secretSavedBadge')}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setClearSecret(true);
                          setHasSavedSecret(false);
                          setSecretInput('');
                        }}
                        className="cursor-pointer text-[10px] text-status-deleted hover:underline"
                      >
                        {t('remote.clearSecretBtn')}
                      </button>
                    </div>
                  ) : null}
                </div>
                <input
                  type="password"
                  value={secretInput}
                  onChange={(e) => {
                    setSecretInput(e.target.value);
                    if (e.target.value) setClearSecret(false);
                  }}
                  placeholder={
                    hasSavedSecret && !clearSecret
                      ? t('remote.secretPlaceholderSaved')
                      : t('remote.secretPlaceholderNew')
                  }
                  className="skin-input h-[30px] w-full px-2.5 text-[12px] text-primary placeholder:text-muted outline-none"
                />
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <span className="block text-[11px] text-secondary">
                  {t('remote.fieldJumpHost')}
                </span>
                <Select
                  value={jumpHostId}
                  onChange={setJumpHostId}
                  ariaLabel={t('remote.fieldJumpHost')}
                  className="w-full"
                  options={[
                    { value: '', label: t('remote.jumpHostNone') },
                    ...jumpCandidates.map((cand) => ({
                      value: cand.id,
                      label: `${cand.name} (${cand.host})`,
                    })),
                  ]}
                />
              </div>
              <label className="space-y-1">
                <span className="block text-[11px] text-secondary">
                  {t('remote.fieldDefaultDir')}
                </span>
                <input
                  type="text"
                  value={defaultRemoteDir}
                  onChange={(e) => setDefaultRemoteDir(e.target.value)}
                  placeholder="/srv/app"
                  className="skin-input h-[30px] w-full px-2.5 font-mono text-[11.5px] text-primary placeholder:text-muted outline-none"
                />
              </label>
            </div>
          </div>
        </section>
      )}
    </form>
  );
}
