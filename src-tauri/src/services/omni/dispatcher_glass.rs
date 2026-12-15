use super::dispatcher::{
    non_empty_arg, require_non_empty_arg, OmniDispatcher, OmniHostBridge, OmniRequestMeta,
};
use super::dispatcher_ui::opt_u32_arg;
use crate::contracts::OmniActionEvent;
use serde_json::{json, Value};

impl OmniDispatcher {
    pub(super) fn handle_glass_control(
        &self,
        host: &dyn OmniHostBridge,
        params: &Value,
        meta: &OmniRequestMeta,
    ) -> Result<Value, String> {
        let action = require_non_empty_arg(params, "action")?;
        let target = self.resolve_target_window(
            host,
            non_empty_arg(params, "windowLabel").as_deref(),
            meta,
        )?;
        self.ensure_same_window(
            host,
            &target,
            meta,
            meta.caller_pane_id.as_deref(),
            "Controlling Glass",
        )?;

        let mut event = OmniActionEvent {
            kind: format!("glass_{action}"),
            title: non_empty_arg(params, "title"),
            start_line: opt_u32_arg(params, "startLine"),
            end_line: opt_u32_arg(params, "endLine"),
            base_ref: non_empty_arg(params, "baseRef"),
            ..Default::default()
        };

        match action.as_str() {
            "open" | "diff" => {
                let path = require_non_empty_arg(params, "path")?;
                if event.start_line == Some(0)
                    || event
                        .end_line
                        .is_some_and(|end| event.start_line.is_none_or(|start| end < start))
                {
                    return Err("INVALID_INPUT: Invalid line range".into());
                }
                if let Some(base) = &event.base_ref {
                    if action != "diff" {
                        return Err("INVALID_INPUT: baseRef requires diff".into());
                    }
                    event.base_ref = Some(self.pin_review_base(host, &target, base)?);
                }
                if let Ok(root) = self.resolve_window_project_root_or_err(host, &target) {
                    let raw = std::path::Path::new(&path);
                    let relative = raw.strip_prefix(&root).unwrap_or(raw).to_string_lossy();
                    let (_, file) = crate::services::fs_service::resolve_safe_path(
                        &root,
                        &relative,
                        action == "open",
                    )
                    .map_err(|_| "INVALID_INPUT: Invalid or missing Glass path".to_string())?;
                    if file.is_dir() || (action == "open" && !file.is_file()) {
                        return Err("INVALID_INPUT: Expected a file".into());
                    }
                    event.path = Some(relative.into_owned());
                } else if action == "open"
                    && std::path::Path::new(&path).is_absolute()
                    && std::path::Path::new(&path).is_file()
                {
                    event.path = Some(path);
                } else {
                    return Err(
                        "INVALID_INPUT: Glass needs a project or an absolute local file".into(),
                    );
                }
            }
            "preview" => {
                let md = params
                    .get("markdown")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        "INVALID_INPUT: `markdown` is required for `glass preview`".to_string()
                    })?;
                event.markdown = Some(md.to_string());
            }
            "mode" => {
                let pres = require_non_empty_arg(params, "presentation")?;
                if !matches!(pres.as_str(), "overlay" | "pinned" | "expanded" | "close") {
                    return Err(format!("INVALID_INPUT: Unsupported presentation `{pres}`"));
                }
                event.presentation = Some(pres);
            }
            _ => {
                return Err(format!(
                    "INVALID_INPUT: Unsupported glass action `{action}`"
                ))
            }
        }

        host.emit_omni_action(&target, event)?;
        Ok(json!({ "windowLabel": target, "action": action, "dispatched": true }))
    }
}
