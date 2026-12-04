use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Mutex};

use crate::contracts::{
    OmniDialogueAskResult, OmniDialogueReplyRequest, OmniLspQueryReplyRequest, OmniLspQueryResult,
    OmniReviewReplyRequest, OmniReviewResult,
};
use crate::error::{AppError, ErrorCode};

#[derive(Default)]
struct DialogueState {
    pending_asks: HashMap<String, mpsc::SyncSender<OmniDialogueAskResult>>,
    pending_reviews: HashMap<String, mpsc::SyncSender<OmniReviewResult>>,
    pending_lsp_queries: HashMap<String, mpsc::SyncSender<OmniLspQueryResult>>,
    request_windows: HashMap<String, String>,
    request_scopes: HashMap<String, String>,
    external_to_internal: HashMap<String, String>,
    internal_to_external: HashMap<String, String>,
    window_requests: HashMap<String, Vec<String>>,
    session_grants: HashSet<(String, String)>,
}

impl DialogueState {
    fn track_window_request(
        &mut self,
        request_id: &str,
        window_label: &str,
        grant_scope: Option<&str>,
    ) {
        self.request_windows
            .insert(request_id.to_string(), window_label.to_string());
        if let Some(scope) = grant_scope.map(str::trim).filter(|s| !s.is_empty()) {
            self.request_scopes
                .insert(request_id.to_string(), scope.to_string());
        }
        self.window_requests
            .entry(window_label.to_string())
            .or_default()
            .push(request_id.to_string());
    }

    fn untrack_request(&mut self, request_id: &str) -> (Option<String>, Option<String>) {
        let window_label = self.request_windows.remove(request_id);
        let scope = self.request_scopes.remove(request_id);
        if let Some(ext) = self.internal_to_external.remove(request_id) {
            self.external_to_internal.remove(&ext);
        }
        if let Some(ref lbl) = window_label {
            if let Some(ids) = self.window_requests.get_mut(lbl) {
                ids.retain(|id| id != request_id);
                if ids.is_empty() {
                    self.window_requests.remove(lbl);
                }
            }
        }
        (window_label, scope)
    }
}

/// Phase 2 原生 UI 交互阻塞代理：管理等待池、会话授权缓存与窗口清理取消
#[derive(Default)]
pub struct OmniDialogueBroker {
    inner: Mutex<DialogueState>,
}

impl OmniDialogueBroker {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    #[cfg(test)]
    #[must_use]
    pub fn pending_count(&self) -> usize {
        self.inner.lock().map_or(0, |g| {
            g.pending_asks.len() + g.pending_reviews.len() + g.pending_lsp_queries.len()
        })
    }

    #[must_use]
    pub fn has_session_grant(&self, window_label: &str, scope: &str) -> bool {
        let Ok(guard) = self.inner.lock() else {
            return false;
        };
        guard
            .session_grants
            .contains(&(window_label.to_string(), scope.to_string()))
    }

    /// 注册一条 `omni_ui_ask` 或 L2 交互审批请求，并返回单次唤醒通道接收端
    ///
    /// # Errors
    /// 当请求 ID 为空或存在冲突时返回 `invalid_input`
    pub fn register_ask(
        &self,
        request_id: &str,
        window_label: &str,
    ) -> Result<mpsc::Receiver<OmniDialogueAskResult>, AppError> {
        self.register_ask_with_scope(request_id, window_label, None)
    }

    /// 注册带可选 L2 会话授权域的交互提问请求
    ///
    /// # Errors
    /// 当请求 ID 为空或存在冲突时返回 `invalid_input`
    pub fn register_ask_with_scope(
        &self,
        request_id: &str,
        window_label: &str,
        grant_scope: Option<&str>,
    ) -> Result<mpsc::Receiver<OmniDialogueAskResult>, AppError> {
        let req_id = request_id.trim();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "dialogue request_id must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        if guard.pending_asks.contains_key(req_id) || guard.pending_reviews.contains_key(req_id) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "duplicate dialogue request_id",
            ));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        guard.pending_asks.insert(req_id.to_string(), tx);
        guard.track_window_request(req_id, window_label, grant_scope);
        Ok(rx)
    }

    /// 唤醒并完成等待中的 `omni_ui_ask` / L2 交互请求
    ///
    /// # Errors
    /// 请求不存在或已过期时返回 `InvalidInput`
    pub fn resolve_ask(&self, reply: OmniDialogueReplyRequest) -> Result<(), AppError> {
        let req_id = reply.request_id.trim().to_string();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "requestId must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        let tx = guard.pending_asks.remove(&req_id).ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "pending dialogue request not found",
            )
        })?;
        let (window_label, stored_scope) = guard.untrack_request(&req_id);
        let granted_for_session = reply.approved && reply.grant_for_session;
        if granted_for_session {
            let effective_scope = reply
                .grant_scope
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or(stored_scope);
            if let (Some(win), Some(scope)) = (window_label, effective_scope) {
                guard.session_grants.insert((win, scope));
            }
        }
        drop(guard);

        let mut selected_option_ids: Vec<String> = reply
            .selected_option_ids
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let clean_single = reply
            .selected_option_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if selected_option_ids.is_empty() {
            if let Some(ref id) = clean_single {
                selected_option_ids.push(id.clone());
            }
        }
        let selected_option_id = clean_single.or_else(|| selected_option_ids.first().cloned());

        let _ = tx.send(OmniDialogueAskResult {
            request_id: req_id,
            approved: reply.approved,
            selected_option_id,
            selected_option_ids,
            text: reply.text,
            timed_out: false,
            cancelled: false,
            granted_for_session,
        });
        Ok(())
    }

    pub fn finish_ask_timeout(&self, request_id: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pending_asks.remove(request_id);
            guard.untrack_request(request_id);
        }
    }

    /// 注册一条 `omni_ui_review` 请求，并返回单次唤醒通道接收端
    ///
    /// # Errors
    /// 当请求 ID 为空或冲突时返回 `invalid_input`
    pub fn register_review(
        &self,
        request_id: &str,
        window_label: &str,
    ) -> Result<mpsc::Receiver<OmniReviewResult>, AppError> {
        let req_id = request_id.trim();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "review request_id must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        if guard.pending_asks.contains_key(req_id) || guard.pending_reviews.contains_key(req_id) {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "duplicate review request_id",
            ));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        guard.pending_reviews.insert(req_id.to_string(), tx);
        guard.track_window_request(req_id, window_label, None);
        Ok(rx)
    }

    /// 唤醒并完成等待中的 `omni_ui_review` 请求
    ///
    /// # Errors
    /// 请求不存在或已过期时返回 `InvalidInput`
    pub fn resolve_review(&self, reply: OmniReviewReplyRequest) -> Result<(), AppError> {
        let req_id = reply.request_id.trim().to_string();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "requestId must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        let tx = guard.pending_reviews.remove(&req_id).ok_or_else(|| {
            AppError::new(ErrorCode::InvalidInput, "pending review request not found")
        })?;
        let _ = guard.untrack_request(&req_id);
        drop(guard);

        let _ = tx.send(OmniReviewResult {
            request_id: req_id,
            approved: reply.approved,
            summary_comment: reply.summary_comment,
            line_comments: reply.line_comments,
            timed_out: false,
            cancelled: false,
        });
        Ok(())
    }

    pub fn finish_review_timeout(&self, request_id: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pending_reviews.remove(request_id);
            guard.untrack_request(request_id);
        }
    }

    /// 注册一条 `omni_lsp_inspect` 请求，并返回单次唤醒通道接收端
    ///
    /// # Errors
    /// 当请求 ID 为空或冲突时返回 `invalid_input`
    pub fn register_lsp_query(
        &self,
        request_id: &str,
        window_label: &str,
    ) -> Result<mpsc::Receiver<OmniLspQueryResult>, AppError> {
        let req_id = request_id.trim();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "lsp query request_id must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        if guard.pending_asks.contains_key(req_id)
            || guard.pending_reviews.contains_key(req_id)
            || guard.pending_lsp_queries.contains_key(req_id)
        {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "duplicate lsp query request_id",
            ));
        }
        let (tx, rx) = mpsc::sync_channel(1);
        guard.pending_lsp_queries.insert(req_id.to_string(), tx);
        guard.track_window_request(req_id, window_label, None);
        Ok(rx)
    }

    /// 唤醒并完成等待中的 `omni_lsp_inspect` 请求
    ///
    /// # Errors
    /// 请求不存在或已过期时返回 `InvalidInput`
    pub fn resolve_lsp_query(&self, reply: OmniLspQueryReplyRequest) -> Result<(), AppError> {
        let req_id = reply.request_id.trim().to_string();
        if req_id.is_empty() {
            return Err(AppError::new(
                ErrorCode::InvalidInput,
                "requestId must not be empty",
            ));
        }
        let mut guard = self.inner.lock().map_err(|_| {
            AppError::new(
                ErrorCode::InternalError,
                "omni dialogue broker lock poisoned",
            )
        })?;
        let tx = guard.pending_lsp_queries.remove(&req_id).ok_or_else(|| {
            AppError::new(
                ErrorCode::InvalidInput,
                "pending lsp query request not found",
            )
        })?;
        let _ = guard.untrack_request(&req_id);
        drop(guard);

        let _ = tx.send(OmniLspQueryResult {
            request_id: req_id,
            diagnostics: reply.diagnostics,
            locations: reply.locations,
            queried_paths: reply.queried_paths,
            unavailable_paths: reply.unavailable_paths,
            error: reply.error,
            timed_out: false,
        });
        Ok(())
    }

    pub fn finish_lsp_query_timeout(&self, request_id: &str) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.pending_lsp_queries.remove(request_id);
            guard.untrack_request(request_id);
        }
    }

    pub fn bind_external_id(&self, external_id: &str, internal_id: &str) {
        let ext = external_id.trim();
        let internal = internal_id.trim();
        if ext.is_empty() || internal.is_empty() {
            return;
        }
        if let Ok(mut guard) = self.inner.lock() {
            if guard.pending_asks.contains_key(internal)
                || guard.pending_reviews.contains_key(internal)
                || guard.pending_lsp_queries.contains_key(internal)
            {
                guard
                    .external_to_internal
                    .insert(ext.to_string(), internal.to_string());
                guard
                    .internal_to_external
                    .insert(internal.to_string(), ext.to_string());
            }
        }
    }

    pub fn cancel_by_external_id(&self, external_id: &str) -> bool {
        let ext = external_id.trim();
        if ext.is_empty() {
            return false;
        }
        let Ok(mut guard) = self.inner.lock() else {
            return false;
        };
        let Some(req_id) = guard.external_to_internal.remove(ext) else {
            return false;
        };
        let ask_tx = guard.pending_asks.remove(&req_id);
        let review_tx = guard.pending_reviews.remove(&req_id);
        let lsp_tx = guard.pending_lsp_queries.remove(&req_id);
        let _ = guard.untrack_request(&req_id);
        drop(guard);

        if let Some(tx) = ask_tx {
            let _ = tx.send(OmniDialogueAskResult {
                request_id: req_id,
                cancelled: true,
                ..Default::default()
            });
            return true;
        }
        if let Some(tx) = review_tx {
            let _ = tx.send(OmniReviewResult {
                request_id: req_id,
                approved: false,
                summary_comment: None,
                line_comments: Vec::new(),
                timed_out: false,
                cancelled: true,
            });
            return true;
        }
        if let Some(tx) = lsp_tx {
            let _ = tx.send(OmniLspQueryResult {
                request_id: req_id,
                error: Some("CANCELLED: LSP query cancelled".to_string()),
                ..Default::default()
            });
            return true;
        }
        false
    }

    /// 窗口关闭/清理时取消该窗口下所有挂起提问与审阅，并清理会话授权
    pub fn cancel_window(&self, window_label: &str) -> usize {
        let Ok(mut guard) = self.inner.lock() else {
            return 0;
        };
        let outgoing_prefix = format!("l2:cross_window:{window_label}->");
        guard
            .session_grants
            .retain(|(win, scope)| win != window_label && !scope.starts_with(&outgoing_prefix));
        let Some(ids) = guard.window_requests.remove(window_label) else {
            return 0;
        };
        let mut ask_senders = Vec::new();
        let mut review_senders = Vec::new();
        let mut lsp_senders = Vec::new();
        for id in ids {
            guard.request_windows.remove(&id);
            guard.request_scopes.remove(&id);
            if let Some(tx) = guard.pending_asks.remove(&id) {
                ask_senders.push((id, tx));
            } else if let Some(tx) = guard.pending_reviews.remove(&id) {
                review_senders.push((id, tx));
            } else if let Some(tx) = guard.pending_lsp_queries.remove(&id) {
                lsp_senders.push((id, tx));
            }
        }
        drop(guard);

        let cancelled_count = ask_senders.len() + review_senders.len() + lsp_senders.len();
        for (request_id, tx) in ask_senders {
            let _ = tx.send(OmniDialogueAskResult {
                request_id,
                cancelled: true,
                ..Default::default()
            });
        }
        for (request_id, tx) in review_senders {
            let _ = tx.send(OmniReviewResult {
                request_id,
                approved: false,
                summary_comment: None,
                line_comments: Vec::new(),
                timed_out: false,
                cancelled: true,
            });
        }
        for (request_id, tx) in lsp_senders {
            let _ = tx.send(OmniLspQueryResult {
                request_id,
                error: Some("CANCELLED: Window closed".to_string()),
                ..Default::default()
            });
        }
        cancelled_count
    }

    /// 紧急制动或应用退出时取消全部窗口挂起请求
    pub fn cancel_all(&self) -> usize {
        let Ok(mut guard) = self.inner.lock() else {
            return 0;
        };
        guard.window_requests.clear();
        guard.request_windows.clear();
        guard.request_scopes.clear();
        guard.external_to_internal.clear();
        guard.internal_to_external.clear();
        guard.session_grants.clear();
        let ask_senders: Vec<_> = guard.pending_asks.drain().collect();
        let review_senders: Vec<_> = guard.pending_reviews.drain().collect();
        let lsp_senders: Vec<_> = guard.pending_lsp_queries.drain().collect();
        drop(guard);

        let cancelled_count = ask_senders.len() + review_senders.len() + lsp_senders.len();
        for (request_id, tx) in ask_senders {
            let _ = tx.send(OmniDialogueAskResult {
                request_id,
                cancelled: true,
                ..Default::default()
            });
        }
        for (request_id, tx) in review_senders {
            let _ = tx.send(OmniReviewResult {
                request_id,
                approved: false,
                summary_comment: None,
                line_comments: Vec::new(),
                timed_out: false,
                cancelled: true,
            });
        }
        for (request_id, tx) in lsp_senders {
            let _ = tx.send(OmniLspQueryResult {
                request_id,
                error: Some("CANCELLED: Omni broker shut down".to_string()),
                ..Default::default()
            });
        }
        cancelled_count
    }
}
