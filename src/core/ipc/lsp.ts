import type { LspDetectItem, LspServerId, LspStartResult } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function lspDetect(projectRoot: string): Promise<LspDetectItem[]> {
  return invokeCommand<LspDetectItem[]>('lsp_detect', { projectRoot });
}

export async function lspStart(
  projectRoot: string,
  serverId: LspServerId,
): Promise<LspStartResult> {
  return invokeCommand<LspStartResult>('lsp_start', { projectRoot, serverId });
}

export async function lspRpcSend(sessionId: string, message: string): Promise<void> {
  await invokeCommand<void>('lsp_rpc_send', { sessionId, message });
}

export async function lspStop(sessionId: string): Promise<void> {
  await invokeCommand<void>('lsp_stop', { sessionId });
}
