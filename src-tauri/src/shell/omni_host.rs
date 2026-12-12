use tauri::{AppHandle, Emitter, Manager};

use super::ctl_server::{CtlAuthIdentity, CtlRequest};
use crate::contracts::{
    OmniActionEvent, OmniDialogueDismissEvent, OmniDialoguePromptEvent, OmniLspQueryEvent,
    OmniNotifyEvent, OmniPresetInfo, OmniReviewPromptEvent,
};
use crate::services::omni::dispatcher::{OmniDispatcher, OmniHostBridge, OmniRequestMeta};
use crate::shell::quick_terminal::QUICK_TERMINAL_LABEL;
use crate::AppState;

struct TauriOmniHostBridge {
    app: AppHandle,
}

impl TauriOmniHostBridge {
    fn emit_to_existing_window<T: serde::Serialize + Clone>(
        &self,
        window_label: &str,
        event_name: &str,
        payload: T,
    ) -> Result<(), String> {
        if self.app.get_webview_window(window_label).is_none() {
            return Err(format!(
                "WINDOW_NOT_FOUND: Window `{window_label}` not found"
            ));
        }
        self.app
            .emit_to(window_label, event_name, payload)
            .map_err(|e| e.to_string())
    }
}

impl OmniHostBridge for TauriOmniHostBridge {
    fn list_window_labels(&self) -> Vec<String> {
        self.app
            .webview_windows()
            .keys()
            .filter(|lbl| !lbl.starts_with("peek-") && lbl.as_str() != QUICK_TERMINAL_LABEL)
            .cloned()
            .collect()
    }

    fn focused_window_label(&self) -> Option<String> {
        self.app
            .webview_windows()
            .iter()
            .find(|(lbl, win)| {
                !lbl.starts_with("peek-")
                    && lbl.as_str() != QUICK_TERMINAL_LABEL
                    && win.is_focused().unwrap_or(false)
            })
            .map(|(lbl, _)| lbl.clone())
    }

    fn focus_window(&self, window_label: &str) -> Result<(), String> {
        let win = self
            .app
            .get_webview_window(window_label)
            .ok_or_else(|| format!("WINDOW_NOT_FOUND: Window `{window_label}` not found"))?;
        let _ = win.unminimize();
        let _ = win.show();
        win.set_focus().map_err(|e| e.to_string())
    }

    fn emit_omni_action(&self, window_label: &str, event: OmniActionEvent) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-action", event)
    }

    fn emit_omni_dialogue(
        &self,
        window_label: &str,
        event: OmniDialoguePromptEvent,
    ) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-dialogue-prompt", event)
    }

    fn emit_omni_dialogue_dismissed(
        &self,
        window_label: &str,
        event: OmniDialogueDismissEvent,
    ) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-dialogue-dismissed", event)
    }

    fn emit_omni_review(
        &self,
        window_label: &str,
        event: OmniReviewPromptEvent,
    ) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-review-prompt", event)
    }

    fn emit_omni_lsp_query(
        &self,
        window_label: &str,
        event: OmniLspQueryEvent,
    ) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-lsp-query", event)
    }

    fn emit_omni_notify(&self, window_label: &str, event: OmniNotifyEvent) -> Result<(), String> {
        self.emit_to_existing_window(window_label, "omni-notify", event)
    }

    fn resolve_window_project_root(&self, window_label: &str) -> Option<String> {
        let state = self.app.state::<AppState>();
        let (_, root, _) = state.window_registry.window_remote_snapshot(window_label);
        root
    }

    fn prefer_zh(&self) -> bool {
        let state = self.app.state::<AppState>();
        let Ok(settings) = state.config_service.get_settings() else {
            return false;
        };
        matches!(
            crate::shell::menu::resolve_native_locale(settings.locale),
            crate::shell::menu::NativeLocale::ZhCn
        )
    }

    fn has_project_preset(&self, window_label: &str, preset_id: &str) -> bool {
        self.resolve_window_project_root(window_label)
            .is_some_and(|root| {
                self.app
                    .state::<AppState>()
                    .config_service
                    .has_enabled_project_preset(&root, preset_id)
                    .unwrap_or(false)
            })
    }

    fn list_presets(&self) -> Vec<OmniPresetInfo> {
        let state = self.app.state::<AppState>();
        let mut presets = state.config_service.list_presets().unwrap_or_default();
        presets.sort_by_key(|p| p.order);
        let detect_map = state
            .config_service
            .detect_presets(&state.env_service, false)
            .unwrap_or_default();
        presets
            .into_iter()
            .map(|p| {
                let det = detect_map.get(&p.id);
                let installed = p.id == "shell"
                    || p.command.trim().is_empty()
                    || det.is_some_and(|d| d.installed);
                OmniPresetInfo {
                    id: p.id,
                    name: p.name,
                    short_label: p.short_label,
                    command: p.command,
                    args: p.args,
                    builtin: p.builtin,
                    enabled: p.enabled,
                    installed,
                    resolved_path: det.and_then(|d| d.bin_path.clone()),
                }
            })
            .collect()
    }
}

pub(super) fn dispatch_omni_ctl(
    app: &AppHandle,
    req: CtlRequest,
    auth: CtlAuthIdentity,
) -> Result<Option<serde_json::Value>, String> {
    let state = app.state::<AppState>();
    let dispatcher = OmniDispatcher::new(
        std::sync::Arc::clone(&state.omni_mirror),
        std::sync::Arc::clone(&state.pty_manager),
        std::sync::Arc::clone(&state.ssh_service),
        state.env_service.clone(),
        state.ctl_server.stop_flag(),
    )
    .with_dialogue(std::sync::Arc::clone(&state.omni_dialogue))
    .with_agent_bus(std::sync::Arc::clone(&state.omni_bus))
    .with_cancels(std::sync::Arc::clone(&state.omni_cancels));
    let params = req.params.unwrap_or_else(|| serde_json::json!({}));
    let (caller_window, caller_pane_id, is_external_token) = match auth {
        CtlAuthIdentity::Pane {
            window_label,
            pane_id,
        } => (Some(window_label), Some(pane_id), false),
        CtlAuthIdentity::External => (None, None, true),
    };
    let meta = OmniRequestMeta {
        caller_window,
        caller_pane_id,
        caller_cwd: req.caller_cwd,
        caller_pids: req.caller_pids,
        mcp_request_id: req.mcp_request_id,
        is_external_token,
    };
    let host = TauriOmniHostBridge { app: app.clone() };
    dispatcher
        .dispatch(&host, &req.action, &params, &meta)
        .map(Some)
}
