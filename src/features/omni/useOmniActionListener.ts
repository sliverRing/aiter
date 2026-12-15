import { useEffect } from 'react';

import {
  onOmniAction,
  onOmniDialogueDismissed,
  onOmniDialoguePrompt,
  onOmniLspQuery,
  onOmniNotify,
  onOmniReviewPrompt,
  subscribeTauriEvent,
  windowNotify,
} from '@/core/ipc';
import { showToast } from '@/core/toast';
import { useOmniStore } from '@/features/omni-ui';
import { handleOmniLspQuery } from '@/features/peek';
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
      subscribeTauriEvent(onOmniDialogueDismissed, (evt) => {
        const store = useOmniStore.getState();
        store.removeDialogue(evt.requestId);
        store.removeReview(evt.requestId);
      }),
      subscribeTauriEvent(onOmniReviewPrompt, (evt) => {
        useOmniStore.getState().pushReview(evt);
        openOmniReviewTarget(evt.path, evt.diffMode, evt.worktreeRoot, evt.baseRef);
      }),
      subscribeTauriEvent(onOmniLspQuery, (evt) => {
        void handleOmniLspQuery(evt);
      }),
      subscribeTauriEvent(onOmniNotify, (evt) => {
        if (evt.paneId && (evt.stepTotal !== null || evt.level === 'progress')) {
          const store = useOmniStore.getState();
          if (evt.stepTotal === 0 || (evt.stepCurrent === 0 && evt.stepTotal === null)) {
            store.clearPaneStep(evt.paneId);
          } else if (evt.stepCurrent !== null && evt.stepTotal !== null && evt.stepTotal > 0) {
            store.setPaneStep(evt.paneId, {
              current: evt.stepCurrent,
              total: evt.stepTotal,
              label: evt.title,
            });
          }
        }
        if (
          evt.level !== 'progress' ||
          !evt.paneId ||
          evt.stepTotal === null ||
          evt.stepCurrent === null
        ) {
          const text = evt.body ? `${evt.title}: ${evt.body}` : evt.title;
          showToast(text, evt.level === 'error' ? 'error' : 'info');
        }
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
