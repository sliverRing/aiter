import { useEffect } from 'react';

import {
  onOmniAction,
  onOmniDialoguePrompt,
  onOmniNotify,
  onOmniReviewPrompt,
  subscribeTauriEvent,
  windowNotify,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { useOmniStore } from '@/features/omni-ui';
import { handleOmniAction, openOmniReviewTarget } from './handleOmniAction';

export function useOmniActionListener(): void {
  useEffect(() => {
    const cleanups = [
      subscribeTauriEvent(onOmniAction, (evt) => {
        handleOmniAction(evt);
      }),
      subscribeTauriEvent(onOmniDialoguePrompt, (evt) => {
        useOmniStore.getState().pushDialogue(evt);
      }),
      subscribeTauriEvent(onOmniReviewPrompt, (evt) => {
        useOmniStore.getState().pushReview(evt);
        openOmniReviewTarget(evt.path, evt.diffMode);
      }),
      subscribeTauriEvent(onOmniNotify, (evt) => {
        const text = evt.body ? `${evt.title}: ${evt.body}` : evt.title;
        showToast(text, evt.level === 'error' ? 'error' : 'info');
        if (evt.osNotify) {
          void windowNotify(evt.title, evt.body).catch(() => {});
        }
      }),
    ];

    return () => {
      for (const unlisten of cleanups) {
        unlisten();
      }
    };
  }, []);
}
