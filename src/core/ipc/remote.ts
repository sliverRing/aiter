import type {
  DockerContainerInfo,
  SftpBindHostResult,
  SftpTransferResult,
  SshConfigHostPatchRequest,
  SshDiscoveredHost,
  SshHostConfig,
  SshHostSaveRequest,
  SshHostStats,
  SshHostTestResult,
  SshTunnelAcquireRequest,
  SshTunnelInfo,
  WindowOpenRemoteSftpResult,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function sshHostsList(projectRoot?: string | null): Promise<SshHostConfig[]> {
  return invokeCommand<SshHostConfig[]>('ssh_hosts_list', {
    projectRoot: projectRoot ?? null,
  });
}

export async function sshHostPatchPrefs(req: SshConfigHostPatchRequest): Promise<SshHostConfig> {
  return invokeCommand<SshHostConfig>('ssh_host_patch_prefs', { req });
}

export async function sshDiscoverProjectHosts(projectRoot: string): Promise<SshDiscoveredHost[]> {
  return invokeCommand<SshDiscoveredHost[]>('ssh_discover_project_hosts', { projectRoot });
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

export async function sftpBindWindowHost(
  hostId: string,
  remoteRoot?: string | null,
): Promise<SftpBindHostResult> {
  return invokeCommand<SftpBindHostResult>('sftp_bind_window_host', {
    hostId,
    remoteRoot: remoteRoot ?? null,
  });
}

export async function sftpUpload(
  localPath: string,
  remoteRelDir: string,
  hostId?: string | null,
): Promise<SftpTransferResult> {
  return invokeCommand<SftpTransferResult>('sftp_upload', {
    localPath,
    remoteRelDir,
    hostId: hostId ?? null,
  });
}

export async function sftpDownload(
  remoteRelPath: string,
  localDestPath: string,
  hostId?: string | null,
): Promise<SftpTransferResult> {
  return invokeCommand<SftpTransferResult>('sftp_download', {
    remoteRelPath,
    localDestPath,
    hostId: hostId ?? null,
  });
}

export async function sftpUploadTempImage(hostId: string, localPath: string): Promise<string> {
  return invokeCommand<string>('sftp_upload_temp_image', { hostId, localPath });
}

export async function sftpSetRoot(newRoot: string): Promise<string> {
  return invokeCommand<string>('sftp_set_root', { newRoot });
}

export async function sftpHostStats(
  hostId?: string | null,
  requireLiveSocket?: boolean,
): Promise<SshHostStats> {
  return invokeCommand<SshHostStats>('sftp_host_stats', {
    hostId: hostId ?? null,
    requireLiveSocket: requireLiveSocket ?? null,
  });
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
