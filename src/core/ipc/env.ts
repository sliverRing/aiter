import type { EnvSummary } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function envGetSummary(): Promise<EnvSummary> {
  return invokeCommand<EnvSummary>('env_get_summary');
}
