import type { PromptSnippet } from '@/core/contracts/generated';
import { invokeCommand } from './client';

export async function snippetsList(): Promise<PromptSnippet[]> {
  return invokeCommand<PromptSnippet[]>('snippets_list');
}

export async function snippetsSave(snippets: PromptSnippet[]): Promise<void> {
  await invokeCommand<void>('snippets_save', { snippets });
}
