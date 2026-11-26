import { useCallback, useEffect, useRef, useState } from 'react';

import { formatAppError, translate } from '@/core/i18n';
import { clipboardWriteText, normalizeIpcError } from '@/core/ipc';
import { showToast } from '@/core/toast';

export async function copyWithToast(text: string, successMessage: string): Promise<boolean> {
  try {
    await clipboardWriteText(text);
    showToast(successMessage, 'info');
    return true;
  } catch (err: unknown) {
    showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
    return false;
  }
}

export function useCopyFeedback(durationMs = 1500) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const triggerCopy = useCallback(
    async (text: string, onError?: (err: unknown) => void): Promise<boolean> => {
      try {
        await clipboardWriteText(text);
        setCopied(true);
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, durationMs);
        return true;
      } catch (err: unknown) {
        if (onError) {
          onError(err);
        } else {
          showToast(formatAppError(normalizeIpcError(err), translate()), 'error');
        }
        return false;
      }
    },
    [durationMs],
  );

  return { copied, triggerCopy };
}
