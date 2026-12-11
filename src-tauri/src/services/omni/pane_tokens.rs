use std::collections::HashMap;
use std::sync::RwLock;

use uuid::Uuid;

#[derive(Debug, Default)]
struct PaneTokenState {
    by_token: HashMap<String, (String, String)>,
    by_pane: HashMap<String, String>,
}

/// Issues and verifies per-pane capability tokens injected via `AITER_CTL_TOKEN` into PTYs.
#[derive(Debug, Default)]
pub struct OmniPaneTokenRegistry {
    inner: RwLock<PaneTokenState>,
}

impl OmniPaneTokenRegistry {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[must_use]
    pub fn issue_token(&self, window_label: &str, pane_id: &str) -> String {
        let token = format!("ptok-{}", Uuid::new_v4().simple());
        if let Ok(mut guard) = self.inner.write() {
            if let Some(old_token) = guard.by_pane.remove(pane_id) {
                guard.by_token.remove(&old_token);
            }
            guard.by_pane.insert(pane_id.to_string(), token.clone());
            guard.by_token.insert(
                token.clone(),
                (window_label.to_string(), pane_id.to_string()),
            );
        }
        token
    }

    #[must_use]
    pub fn resolve(&self, token: &str) -> Option<(String, String)> {
        let clean = token.trim();
        if clean.is_empty() {
            return None;
        }
        let guard = self.inner.read().ok()?;
        guard.by_token.get(clean).cloned()
    }

    pub fn revoke_pane(&self, pane_id: &str) {
        if let Ok(mut guard) = self.inner.write() {
            if let Some(tok) = guard.by_pane.remove(pane_id) {
                guard.by_token.remove(&tok);
            }
        }
    }

    pub fn revoke_window(&self, window_label: &str) {
        if let Ok(mut guard) = self.inner.write() {
            let mut removed_panes = Vec::new();
            guard.by_token.retain(|_, (win, pane_id)| {
                if win == window_label {
                    removed_panes.push(pane_id.clone());
                    false
                } else {
                    true
                }
            });
            for pane_id in removed_panes {
                guard.by_pane.remove(&pane_id);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::OmniPaneTokenRegistry;

    #[test]
    fn issues_rotates_and_revokes_per_pane_tokens() {
        let reg = OmniPaneTokenRegistry::new();
        let tok1 = reg.issue_token("main", "pane-1");
        let tok2 = reg.issue_token("main", "pane-2");
        let tok_other = reg.issue_token("proj-2", "pane-3");

        assert_eq!(
            reg.resolve(&tok1),
            Some(("main".to_string(), "pane-1".to_string()))
        );
        assert_eq!(
            reg.resolve(&tok2),
            Some(("main".to_string(), "pane-2".to_string()))
        );
        assert_eq!(reg.resolve("invalid"), None);

        // Re-issuing for the same pane revokes the previous token.
        let tok1_next = reg.issue_token("main", "pane-1");
        assert_eq!(reg.resolve(&tok1), None);
        assert_eq!(
            reg.resolve(&tok1_next),
            Some(("main".to_string(), "pane-1".to_string()))
        );

        reg.revoke_pane("pane-2");
        assert_eq!(reg.resolve(&tok2), None);
        assert!(reg.resolve(&tok1_next).is_some());

        reg.revoke_window("main");
        assert_eq!(reg.resolve(&tok1_next), None);
        assert_eq!(
            reg.resolve(&tok_other),
            Some(("proj-2".to_string(), "pane-3".to_string()))
        );
    }
}
