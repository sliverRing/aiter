/**
 * Parses an OSC 52 payload (`<selection>;<base64>`), returning UTF-8 decoded text
 * or `null` for query (`?`), empty clears, or malformed input.
 */
export function parseOsc52ClipboardPayload(rawPayload: string): string | null {
  const sepIdx = rawPayload.indexOf(';');
  if (sepIdx === -1) return null;

  const target = rawPayload.slice(0, sepIdx).trim();
  if (target.length > 0 && !/^[cps0-7]+$/.test(target)) {
    return null;
  }

  const encoded = rawPayload.slice(sepIdx + 1).trim();
  if (!encoded || encoded === '?') {
    return null;
  }

  try {
    const normalized = encoded.replace(/\s+/g, '');
    if (normalized.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
      return null;
    }
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
