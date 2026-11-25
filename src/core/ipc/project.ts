import type {
  ProjectConfig,
  ProjectConfigPatch,
  ProjectSummary,
  WindowOpenProjectResult,
} from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function projectListRecent(): Promise<ProjectSummary[]> {
  return invokeCommand<ProjectSummary[]>('project_list_recent');
}

export async function projectGetConfig(projectRoot: string): Promise<ProjectConfig> {
  return invokeCommand<ProjectConfig>('project_get_config', { projectRoot });
}

export async function projectSaveConfig(
  projectRoot: string,
  patch: ProjectConfigPatch,
): Promise<ProjectConfig> {
  return invokeCommand<ProjectConfig>('project_save_config', { projectRoot, patch });
}

export async function projectRemoveRecent(projectRoot: string): Promise<void> {
  await invokeCommand<void>('project_remove_recent', { projectRoot });
}

export async function windowRegisterProject(
  windowLabel: string,
  projectRoot: string | null,
): Promise<ProjectConfig | null> {
  return invokeCommand<ProjectConfig | null>('window_register_project', {
    windowLabel,
    projectRoot,
  });
}

export async function windowOpenProject(
  projectRoot: string,
  replaceWindowLabel: string | null,
): Promise<WindowOpenProjectResult> {
  return invokeCommand<WindowOpenProjectResult>('window_open_project', {
    projectRoot,
    replaceWindowLabel,
  });
}

export async function windowCloseCleanup(windowLabel: string): Promise<void> {
  await invokeCommand<void>('window_close_cleanup', { windowLabel });
}

export async function windowCloseCheckReturnWelcome(windowLabel: string): Promise<boolean> {
  return invokeCommand<boolean>('window_close_check_return_welcome', { windowLabel });
}
