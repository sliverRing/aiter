import type {
  DockerContainerInfo,
  SftpTransferResult,
  SshHostConfig,
  SshHostSaveRequest,
  SshHostStats,
  SshHostTestResult,
  SshTunnelAcquireRequest,
  SshTunnelInfo,
  WindowOpenRemoteSftpResult,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function sshHostsList(): Promise<SshHostConfig[]> {
  return invokeCommand<SshHostConfig[]>('ssh_hosts_list');
}

export async function sshHostSave(req: SshHostSaveRequest): Promise<SshHostConfig> {
  return invokeCommand<SshHostConfig>('ssh_host_save', { req });
}

export async function sshHostDelete(hostId: string): Promise<void> {
  await invokeCommand<void>('ssh_host_delete', { hostId });
}

export async function sshHostTest(hostId: string): Promise<SshHostTestResult> {
  return invokeCommand<SshHostTestResult>('ssh_host_test', { hostId });
}

export async function dockerListContainers(): Promise<DockerContainerInfo[]> {
  return invokeCommand<DockerContainerInfo[]>('docker_list_containers');
}

export async function windowOpenRemoteSftp(
  hostId: string,
  remoteRoot?: string | null,
): Promise<WindowOpenRemoteSftpResult> {
  return invokeCommand<WindowOpenRemoteSftpResult>('window_open_remote_sftp', {
    hostId,
    remoteRoot: remoteRoot ?? null,
  });
}

export async function sftpUpload(
  localPath: string,
  remoteRelDir: string,
): Promise<SftpTransferResult> {
  return invokeCommand<SftpTransferResult>('sftp_upload', { localPath, remoteRelDir });
}

export async function sftpDownload(
  remoteRelPath: string,
  localDestPath: string,
): Promise<SftpTransferResult> {
  return invokeCommand<SftpTransferResult>('sftp_download', { remoteRelPath, localDestPath });
}

export async function sftpSetRoot(newRoot: string): Promise<string> {
  return invokeCommand<string>('sftp_set_root', { newRoot });
}

export async function sftpHostStats(): Promise<SshHostStats> {
  return invokeCommand<SshHostStats>('sftp_host_stats');
}

export async function windowEmitRemoteSendToAi(
  sourceHostName: string,
  relPath: string,
  text: string,
): Promise<boolean> {
  return invokeCommand<boolean>('window_emit_remote_send_to_ai', {
    sourceHostName,
    relPath,
    text,
  });
}

export async function sshTunnelAcquire(req: SshTunnelAcquireRequest): Promise<SshTunnelInfo> {
  return invokeCommand<SshTunnelInfo>('ssh_tunnel_acquire', { req });
}

export async function sshTunnelRelease(tunnelId: string): Promise<boolean> {
  return invokeCommand<boolean>('ssh_tunnel_release', { tunnelId });
}

export async function sshTunnelStatus(): Promise<SshTunnelInfo[]> {
  return invokeCommand<SshTunnelInfo[]>('ssh_tunnel_status');
}

export async function sshTunnelReconnectHost(hostId: string): Promise<SshTunnelInfo[]> {
  return invokeCommand<SshTunnelInfo[]>('ssh_tunnel_reconnect_host', { hostId });
}
