use std::sync::OnceLock;

use regex::Regex;

use crate::contracts::{ProjectLastLayout, SavedTabLayout, SplitLayoutNode};

pub const MAX_GHOST_TAIL_LINES: usize = 200;

static PEM_RE: OnceLock<Option<Regex>> = OnceLock::new();
static BEARER_RE: OnceLock<Option<Regex>> = OnceLock::new();
static SK_KEY_RE: OnceLock<Option<Regex>> = OnceLock::new();
static KV_SECRET_RE: OnceLock<Option<Regex>> = OnceLock::new();

pub fn redact_secrets(input: &str) -> String {
    let pem_re = PEM_RE.get_or_init(|| {
        Regex::new(
            r"(?s)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----",
        )
        .ok()
    });
    let bearer_re =
        BEARER_RE.get_or_init(|| Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._\-+=]{6,}").ok());
    let sk_re = SK_KEY_RE.get_or_init(|| Regex::new(r"\bsk-(?:ant-)?[A-Za-z0-9_\-]{16,}\b").ok());
    let kv_re = KV_SECRET_RE.get_or_init(|| {
        Regex::new(r#"(?i)\b([A-Z0-9_]*(?:TOKEN|API_KEY|SECRET|PASSWORD|PASSWD))\s*=\s*([^\s'"]+|'[^']*'|"[^"]*")"#)
            .ok()
    });

    let mut out = input.to_string();
    if let Some(re) = pem_re.as_ref() {
        out = re
            .replace_all(
                &out,
                "-----BEGIN PRIVATE KEY-----\n[REDACTED]\n-----END PRIVATE KEY-----",
            )
            .into_owned();
    }
    if let Some(re) = bearer_re.as_ref() {
        out = re.replace_all(&out, "Bearer [REDACTED]").into_owned();
    }
    if let Some(re) = sk_re.as_ref() {
        out = re.replace_all(&out, "[REDACTED_KEY]").into_owned();
    }
    if let Some(re) = kv_re.as_ref() {
        out = re.replace_all(&out, "$1=[REDACTED]").into_owned();
    }
    out
}

pub fn redact_lines(lines: &[String], max_lines: usize) -> Vec<String> {
    if max_lines == 0 {
        return Vec::new();
    }
    let start = lines.len().saturating_sub(max_lines);
    lines[start..]
        .iter()
        .map(|line| redact_secrets(line))
        .collect()
}

fn transform_split_node(node: &SplitLayoutNode, keep_tail: bool) -> SplitLayoutNode {
    match node {
        SplitLayoutNode::Leaf {
            preset_id,
            title,
            live_cwd,
            ai_session_id,
            ghost_tail_lines,
            workbench_state: _,
        } => SplitLayoutNode::Leaf {
            preset_id: preset_id.clone(),
            title: title.clone(),
            live_cwd: live_cwd.clone(),
            ai_session_id: ai_session_id.clone(),
            ghost_tail_lines: if keep_tail {
                redact_lines(ghost_tail_lines, MAX_GHOST_TAIL_LINES)
            } else {
                Vec::new()
            },
            workbench_state: None,
        },
        SplitLayoutNode::Split {
            direction,
            ratio,
            first,
            second,
        } => SplitLayoutNode::Split {
            direction: *direction,
            ratio: *ratio,
            first: Box::new(transform_split_node(first, keep_tail)),
            second: Box::new(transform_split_node(second, keep_tail)),
        },
    }
}

pub fn redact_layout(layout: &ProjectLastLayout) -> ProjectLastLayout {
    ProjectLastLayout {
        active_tab_id: layout.active_tab_id.clone(),
        tabs: layout
            .tabs
            .iter()
            .map(|tab| SavedTabLayout {
                id: tab.id.clone(),
                title: tab.title.clone(),
                root: transform_split_node(&tab.root, true),
                custom_title: tab.custom_title,
                focused_leaf_index: tab.focused_leaf_index,
                zoomed_leaf_index: tab.zoomed_leaf_index,
            })
            .collect(),
    }
}

pub fn strip_ghost_tail(layout: &ProjectLastLayout) -> ProjectLastLayout {
    ProjectLastLayout {
        active_tab_id: layout.active_tab_id.clone(),
        tabs: layout
            .tabs
            .iter()
            .map(|tab| SavedTabLayout {
                id: tab.id.clone(),
                title: tab.title.clone(),
                root: transform_split_node(&tab.root, false),
                custom_title: tab.custom_title,
                focused_leaf_index: tab.focused_leaf_index,
                zoomed_leaf_index: tab.zoomed_leaf_index,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_tokens_bearer_sk_keys_and_pem_blocks() {
        let raw = concat!(
            "export API_KEY=supersecret123 OPENAI_TOKEN=\"tok_abc\"\n",
            "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig\n",
            "key=sk-ant-1234567890abcdef1234\n",
            "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----"
        );
        let cleaned = redact_secrets(raw);
        assert!(!cleaned.contains("supersecret123"));
        assert!(!cleaned.contains("tok_abc"));
        assert!(!cleaned.contains("eyJhbGci"));
        assert!(!cleaned.contains("1234567890abcdef"));
        assert!(!cleaned.contains("MIIEowIBAAKCAQEA"));
        assert!(cleaned.contains("API_KEY=[REDACTED]"));
        assert!(cleaned.contains("Bearer [REDACTED]"));
        assert!(cleaned.contains("[REDACTED_KEY]"));
    }

    #[test]
    fn redact_lines_keeps_tail_up_to_limit() {
        let lines: Vec<String> = (1..=250).map(|i| format!("line-{i}")).collect();
        let redacted = redact_lines(&lines, MAX_GHOST_TAIL_LINES);
        assert_eq!(redacted.len(), MAX_GHOST_TAIL_LINES);
        assert_eq!(redacted.first().map(String::as_str), Some("line-51"));
        assert_eq!(redacted.last().map(String::as_str), Some("line-250"));
    }
}
