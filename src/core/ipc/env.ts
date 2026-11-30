import type { EnvSummary, PathRegisterPlan, PathRegisterResult } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function envGetSummary(): Promise<EnvSummary> {
  return invokeCommand<EnvSummary>('env_get_summary');
}

export async function envPlanPathRegister(targetDir: string): Promise<PathRegisterPlan> {
  return invokeCommand<PathRegisterPlan>('env_plan_path_register', { targetDir });
}

export async function envApplyPathRegister(targetDir: string): Promise<PathRegisterResult> {
  return invokeCommand<PathRegisterResult>('env_apply_path_register', { targetDir });
}

export async function envUndoPathRegister(targetDir: string): Promise<PathRegisterResult> {
  return invokeCommand<PathRegisterResult>('env_undo_path_register', { targetDir });
}

export function envListPathRegistrations(): Promise<string[]> {
  return invokeCommand<string[]>('env_list_path_registrations');
}
