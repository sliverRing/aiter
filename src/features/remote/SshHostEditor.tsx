import { useState } from 'react';

import type { SshAuthMethod, SshEnvTag, SshHostConfig } from '@/core/contracts/generated';
import { formatAppError, useI18n } from '@/core/i18n';
import { normalizeIpcError, pickExecutableFile } from '@/core/ipc';
import { useToastStore } from '@/core/toast';
import { parseSshCommand } from './sshCommandParser';
import { useRemoteStore } from './store';

export interface SshHostEditorProps {
  initial: SshHostConfig;
  allHosts: SshHostConfig[];
  onSaved: (saved: SshHostConfig) => void;
  onCancel: () => void;
}

export function SshHostEditor({ initial, allHosts, onSaved, onCancel }: SshHostEditorProps) {
  const { t } = useI18n();
  const saveHost = useRemoteStore((s) => s.saveHost);
  const showToast = useToastStore((s) => s.showToast);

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
    const picked = await pickExecutableFile(t('remote.browseKeyBtn'));
    if (picked) {
      setPrivateKeyPath(picked);
      setAuthMethod('privateKey');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericPort = Number.parseInt(port, 10);
    const validPort =
      Number.isFinite(numericPort) && numericPort >= 1 && numericPort <= 65535 ? numericPort : 22;
    setSaving(true);
    try {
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

  const jumpCandidates = allHosts.filter((h) => h.id !== initial.id);

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 p-4 text-[12px]">
      <div className="flex items-center justify-between">
        <h3 className="font-display text-[13px] font-semibold text-primary">
          {initial.id ? t('remote.editHostTitle') : t('remote.newHostTitle')}
        </h3>
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-skin-sm px-2 py-1 text-[11px] text-muted hover:bg-hover hover:text-primary"
        >
          {t('confirm.cancel')}
        </button>
      </div>

      <div className="rounded-skin-md border border-subtle bg-terminal/55 p-2.5">
        <div className="mb-1 text-[11px] font-medium text-secondary">
          {t('remote.pasteCliLabel')}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={cliPaste}
            onChange={(e) => setCliPaste(e.target.value)}
            placeholder={t('remote.pasteCliPlaceholder')}
            className="skin-input min-w-0 flex-1 px-2.5 py-1.5 font-mono text-[11px] text-primary placeholder:text-muted outline-none"
          />
          <button
            type="button"
            onClick={handleParseCli}
            className="glass-pill cursor-pointer rounded-skin-sm px-2.5 py-1.5 text-[11px] font-medium text-accent-alt hover:text-primary"
          >
            {t('remote.parseCliBtn')}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldName')}</span>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldGroup')}</span>
          <input
            type="text"
            value={group}
            onChange={(e) => setGroup(e.target.value)}
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary outline-none"
          />
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldHost')}</span>
          <input
            type="text"
            required
            value={host}
            onChange={(e) => setHost(e.target.value)}
            className="skin-input w-full px-2.5 py-1.5 font-mono text-[12px] text-primary outline-none"
          />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="block text-[11px] text-secondary">{t('remote.fieldUser')}</span>
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="skin-input w-full px-2.5 py-1.5 font-mono text-[12px] text-primary outline-none"
            />
          </label>
          <label className="space-y-1">
            <span className="block text-[11px] text-secondary">{t('remote.fieldPort')}</span>
            <input
              type="number"
              min={1}
              max={65535}
              value={port}
              onChange={(e) => setPort(e.target.value)}
              className="skin-input w-full px-2.5 py-1.5 font-mono text-[12px] text-primary outline-none tabular-nums-strict"
            />
          </label>
        </div>
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldAuthMethod')}</span>
          <select
            value={authMethod}
            onChange={(e) => setAuthMethod(e.target.value as SshAuthMethod)}
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary outline-none"
          >
            <option value="agent">{t('remote.authAgent')}</option>
            <option value="privateKey">{t('remote.authPrivateKey')}</option>
            <option value="password">{t('remote.authPassword')}</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldEnvTag')}</span>
          <select
            value={envTag}
            onChange={(e) => setEnvTag(e.target.value as SshEnvTag | '')}
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary outline-none"
          >
            <option value="">{t('remote.envNone')}</option>
            <option value="dev">DEV</option>
            <option value="staging">STAGING</option>
            <option value="prod">PROD</option>
          </select>
        </label>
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
              className="skin-input min-w-0 flex-1 px-2.5 py-1.5 font-mono text-[12px] text-primary outline-none"
            />
            <button
              type="button"
              onClick={() => void handleBrowseKey()}
              className="glass-pill cursor-pointer rounded-skin-sm px-2.5 py-1.5 text-[11px] text-secondary hover:text-primary"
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
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary placeholder:text-muted outline-none"
          />
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldJumpHost')}</span>
          <select
            value={jumpHostId}
            onChange={(e) => setJumpHostId(e.target.value)}
            className="skin-input w-full px-2.5 py-1.5 text-[12px] text-primary outline-none"
          >
            <option value="">{t('remote.jumpHostNone')}</option>
            {jumpCandidates.map((cand) => (
              <option key={cand.id} value={cand.id}>
                {cand.name} ({cand.host})
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="block text-[11px] text-secondary">{t('remote.fieldDefaultDir')}</span>
          <input
            type="text"
            value={defaultRemoteDir}
            onChange={(e) => setDefaultRemoteDir(e.target.value)}
            placeholder="/srv/app"
            className="skin-input w-full px-2.5 py-1.5 font-mono text-[12px] text-primary outline-none"
          />
        </label>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-skin-sm px-3 py-1.5 text-[12px] text-secondary hover:bg-hover hover:text-primary"
        >
          {t('confirm.cancel')}
        </button>
        <button
          type="submit"
          disabled={saving || !host.trim()}
          className="skin-btn-primary cursor-pointer px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
        >
          {saving ? t('remote.savingBtn') : t('remote.saveBtn')}
        </button>
      </div>
    </form>
  );
}
