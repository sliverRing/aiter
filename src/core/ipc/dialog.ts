import { open } from '@tauri-apps/plugin-dialog';

export async function pickProjectFolder(title?: string): Promise<string | null> {
  const result = await open({
    directory: true,
    multiple: false,
    ...(title !== undefined ? { title } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}
