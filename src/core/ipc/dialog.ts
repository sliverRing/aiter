import { open, save } from '@tauri-apps/plugin-dialog';

export async function pickProjectFolder(title?: string): Promise<string | null> {
  const result = await open({
    directory: true,
    multiple: false,
    ...(title !== undefined ? { title } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}

export async function pickExportTextPath(
  defaultPath?: string,
  title?: string,
): Promise<string | null> {
  const result = await save({
    filters: [{ name: 'Terminal Log', extensions: ['log', 'txt'] }],
    ...(defaultPath !== undefined ? { defaultPath } : {}),
    ...(title !== undefined ? { title } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}

export async function pickExecutableFile(
  title?: string,
  defaultPath?: string,
  extensions?: string[],
): Promise<string | null> {
  const result = await open({
    ...(extensions ? { filters: [{ name: title ?? 'CLI', extensions }] } : {}),
    directory: false,
    multiple: false,
    ...(title !== undefined ? { title } : {}),
    ...(defaultPath !== undefined ? { defaultPath } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}

export async function pickLocalUploadFiles(title?: string): Promise<string[]> {
  const result = await open({
    directory: false,
    multiple: true,
    ...(title !== undefined ? { title } : {}),
  });
  return Array.isArray(result)
    ? result.filter((p): p is string => typeof p === 'string' && p.length > 0)
    : [];
}

export async function pickLocalDownloadPath(
  defaultPath?: string,
  title?: string,
): Promise<string | null> {
  const result = await save({
    ...(defaultPath !== undefined ? { defaultPath } : {}),
    ...(title !== undefined ? { title } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}

export async function pickBackgroundMediaFile(title?: string): Promise<string | null> {
  const result = await open({
    directory: false,
    multiple: false,
    filters: [
      {
        name: 'Images & Videos',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'mp4', 'webm', 'mov', 'm4v'],
      },
    ],
    ...(title !== undefined ? { title } : {}),
  });
  return typeof result === 'string' && result.length > 0 ? result : null;
}
