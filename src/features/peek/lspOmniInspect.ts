import type {
  IdeDiagnosticItem,
  OmniLspLocationItem,
  OmniLspQueryEvent,
} from '@/core/contracts/generated';
import { fsReadFile, omniLspReply } from '@/core/ipc';
import { detectLspServerForPath, type LspRawDiagnostic, lspClient } from './lspClient';

const MAX_RETURNED_DIAGNOSTICS = 200;
const PER_FILE_DIAG_WAIT_MS = 2_400;
const DIAG_SETTLE_MS = 120;

function mapSeverityLabel(severity?: number): string {
  if (severity === 1) return 'error';
  if (severity === 2) return 'warning';
  if (severity === 4) return 'hint';
  return 'info';
}

function collectDiagnosticsForPath(
  projectRoot: string,
  relPath: string,
  budgetMs: number,
): Promise<LspRawDiagnostic[]> {
  return new Promise((resolve) => {
    let settled = false;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let latest = lspClient.getCachedDiagnostics(projectRoot, relPath);
    let unsub: () => void = () => {};

    const finish = (items: LspRawDiagnostic[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      if (settleTimer !== null) clearTimeout(settleTimer);
      unsub();
      resolve(items);
    };

    const hardTimer = setTimeout(
      () => {
        finish(latest);
      },
      Math.max(250, budgetMs),
    );

    unsub = lspClient.subscribeDiagnostics(projectRoot, relPath, (items) => {
      latest = items;
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = setTimeout(() => finish(latest), DIAG_SETTLE_MS);
    });
  });
}

async function queryFileDiagnostics(
  projectRoot: string,
  relPath: string,
  startIfStopped: boolean,
  deadlineMs: number,
): Promise<{ available: boolean; items: IdeDiagnosticItem[] }> {
  const serverId = detectLspServerForPath(relPath);
  if (!serverId) {
    return { available: false, items: [] };
  }
  const active = await lspClient.beginHeadlessOp(projectRoot, serverId, startIfStopped);
  if (!active) {
    return { available: false, items: [] };
  }
  let opened = false;
  try {
    const file = await fsReadFile(projectRoot, relPath);
    if (file.isBinary) {
      return { available: false, items: [] };
    }
    const remainingMs = Math.max(300, deadlineMs - Date.now());
    const waitPromise = collectDiagnosticsForPath(
      projectRoot,
      relPath,
      Math.min(PER_FILE_DIAG_WAIT_MS, remainingMs),
    );
    await lspClient.openDocument(projectRoot, relPath, file.content);
    opened = true;
    const raw = await waitPromise;
    const items = raw
      .filter((item) => Boolean(item.message))
      .map((item) => ({
        relPath,
        line: (item.range?.start.line ?? 0) + 1,
        severity: mapSeverityLabel(item.severity),
        message: item.message ?? '',
      }));
    return { available: true, items };
  } catch {
    return { available: false, items: [] };
  } finally {
    if (opened) {
      lspClient.closeDocument(projectRoot, relPath);
    }
    lspClient.endHeadlessOp(projectRoot, serverId);
  }
}

async function queryLocations(
  evt: OmniLspQueryEvent,
  relPath: string,
): Promise<{
  available: boolean;
  locations: OmniLspLocationItem[];
}> {
  const serverId = detectLspServerForPath(relPath);
  if (!serverId) {
    return { available: false, locations: [] };
  }
  const active = await lspClient.beginHeadlessOp(evt.projectRoot, serverId, evt.startIfStopped);
  if (!active) {
    return { available: false, locations: [] };
  }
  let opened = false;
  try {
    const file = await fsReadFile(evt.projectRoot, relPath);
    if (file.isBinary) {
      return { available: false, locations: [] };
    }
    await lspClient.openDocument(evt.projectRoot, relPath, file.content);
    opened = true;
    const zeroLine = Math.max(0, (evt.line ?? 1) - 1);
    const zeroCol = Math.max(0, (evt.column ?? 1) - 1);
    const locations =
      evt.kind === 'definition'
        ? await lspClient.requestDefinitionLocations(evt.projectRoot, relPath, zeroLine, zeroCol)
        : await lspClient.requestReferences(evt.projectRoot, relPath, zeroLine, zeroCol);
    return { available: true, locations };
  } finally {
    if (opened) {
      lspClient.closeDocument(evt.projectRoot, relPath);
    }
    lspClient.endHeadlessOp(evt.projectRoot, serverId);
  }
}

export async function handleOmniLspQuery(evt: OmniLspQueryEvent): Promise<void> {
  const diagnostics: IdeDiagnosticItem[] = [];
  let locations: OmniLspLocationItem[] = [];
  const queriedPaths: string[] = [];
  const unavailablePaths: string[] = [];
  let error: string | null = null;

  try {
    if (evt.kind === 'diagnostics') {
      const targets = evt.paths.length > 0 ? evt.paths : evt.path ? [evt.path] : [];
      const deadlineMs = Date.now() + Math.max(800, evt.timeoutMs - 400);
      for (const relPath of targets) {
        if (Date.now() >= deadlineMs && queriedPaths.length > 0) break;
        const res = await queryFileDiagnostics(
          evt.projectRoot,
          relPath,
          evt.startIfStopped,
          deadlineMs,
        );
        if (!res.available) {
          unavailablePaths.push(relPath);
          continue;
        }
        queriedPaths.push(relPath);
        for (const item of res.items) {
          if (diagnostics.length >= MAX_RETURNED_DIAGNOSTICS) break;
          diagnostics.push(item);
        }
      }
    } else if (evt.path) {
      const res = await queryLocations(evt, evt.path);
      if (res.available) {
        queriedPaths.push(evt.path);
        locations = res.locations;
      } else {
        unavailablePaths.push(evt.path);
      }
    } else {
      error = 'Missing target `path` for LSP location query';
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  await omniLspReply({
    requestId: evt.requestId,
    diagnostics,
    locations,
    queriedPaths,
    unavailablePaths,
    error,
  }).catch(() => {});
}
