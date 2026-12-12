use super::WindowRegistry;
use crate::contracts::PeekOpenFileEvent;
use crate::error::{AppError, ErrorCode};
use tokio::sync::oneshot;

pub(super) struct PendingPeek {
    id: String,
    payload: Option<PeekOpenFileEvent>,
    receipt: oneshot::Sender<bool>,
}

impl WindowRegistry {
    // A window may only receive a second transfer after acknowledging the first.
    pub fn begin_peek_transfer(
        &self,
        label: &str,
        payload: PeekOpenFileEvent,
    ) -> Result<(String, oneshot::Receiver<bool>), AppError> {
        let mut guard = self
            .inner
            .lock()
            .map_err(|_| AppError::new(ErrorCode::InternalError, "Window registry unavailable"))?;
        if guard.peek_payloads.contains_key(label) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "Preview transfer in progress",
            ));
        }
        let (receipt, rx) = oneshot::channel();
        let id = payload.transfer_id.clone();
        guard.peek_payloads.insert(
            label.to_string(),
            PendingPeek {
                id: id.clone(),
                payload: Some(payload),
                receipt,
            },
        );
        Ok((id, rx))
    }

    pub fn take_peek_payload(&self, label: &str) -> Option<PeekOpenFileEvent> {
        let mut guard = self.inner.lock().ok()?;
        let pending = guard.peek_payloads.get_mut(label)?;
        pending.payload.take()
    }

    pub fn finish_peek_transfer(&self, label: &str, id: &str, accepted: bool) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if guard
            .peek_payloads
            .get(label)
            .is_some_and(|p| p.id == id && (!accepted || p.payload.is_none()))
        {
            if let Some(pending) = guard.peek_payloads.remove(label) {
                let _ = pending.receipt.send(accepted);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::PeekViewMode;

    fn event() -> PeekOpenFileEvent {
        PeekOpenFileEvent {
            project_root: "/project".into(),
            rel_path: "a.ts".into(),
            mode: PeekViewMode::Code,
            line: None,
            transfer_id: uuid::Uuid::new_v4().to_string(),
            state: None,
        }
    }

    #[test]
    fn detached_transfer_requires_matching_receipt_after_delivery() -> Result<(), AppError> {
        let registry = WindowRegistry::default();
        let (first, mut rx) = registry.begin_peek_transfer("peek", event())?;
        registry.finish_peek_transfer("peek", &first, true);
        assert!(registry.begin_peek_transfer("peek", event()).is_err());
        assert!(registry.take_peek_payload("other").is_none());
        assert!(registry.take_peek_payload("peek").is_some());
        assert!(registry.take_peek_payload("peek").is_none());
        registry.finish_peek_transfer("peek", &first, false);
        assert_eq!(rx.try_recv(), Ok(false));
        let (next, mut rx) = registry.begin_peek_transfer("peek", event())?;
        let _ = registry.take_peek_payload("peek");
        registry.finish_peek_transfer("peek", &first, true);
        assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        registry.finish_peek_transfer("peek", &next, true);
        assert_eq!(rx.try_recv(), Ok(true));
        let (_, mut rx) = registry.begin_peek_transfer("peek", event())?;
        registry.remove_window("peek");
        assert_eq!(rx.try_recv(), Err(oneshot::error::TryRecvError::Closed));
        Ok(())
    }
}
