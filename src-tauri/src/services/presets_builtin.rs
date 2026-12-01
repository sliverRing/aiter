use crate::contracts::{CliIconId, CliPreset, ImagePasteMode};

struct BuiltinDef<'a> {
    id: &'a str,
    name: &'a str,
    short_label: &'a str,
    icon: CliIconId,
    command: &'a str,
    args: &'a [&'a str],
    resume_args: Option<&'a [&'a str]>,
    detect_bin: Option<&'a str>,
    file_ref: &'a str,
    line_ref: &'a str,
    newline_seq: &'a str,
    paste_mode: ImagePasteMode,
    triggers: &'a [&'a str],
    order: u32,
}

fn to_preset(def: &BuiltinDef<'_>) -> CliPreset {
    CliPreset {
        id: def.id.to_string(),
        name: def.name.to_string(),
        short_label: def.short_label.to_string(),
        icon: def.icon,
        command: def.command.to_string(),
        args: def.args.iter().map(|s| (*s).to_string()).collect(),
        resume_args: def
            .resume_args
            .map(|items| items.iter().map(|s| (*s).to_string()).collect()),
        env: None,
        detect_bin: def.detect_bin.map(str::to_string),
        file_ref_template: def.file_ref.to_string(),
        line_ref_template: def.line_ref.to_string(),
        newline_sequence: def.newline_seq.to_string(),
        image_paste_mode: def.paste_mode,
        triggers: def.triggers.iter().map(|s| (*s).to_string()).collect(),
        builtin: true,
        enabled: true,
        order: def.order,
    }
}

const DEFS: &[BuiltinDef<'_>] = &[
    BuiltinDef {
        id: "claude",
        name: "Claude Code",
        short_label: "Claude",
        icon: CliIconId::CliClaude,
        command: "claude",
        args: &[],
        resume_args: Some(&["--continue"]),
        detect_bin: Some("claude"),
        file_ref: "@{{relPath}} ",
        line_ref: "@{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\x1b[13;2u",
        paste_mode: ImagePasteMode::Template,
        triggers: &["Waiting for approval"],
        order: 1,
    },
    BuiltinDef {
        id: "codex",
        name: "Codex CLI",
        short_label: "Codex",
        icon: CliIconId::CliCodex,
        command: "codex",
        args: &["--disable", "tui_workspace"],
        resume_args: Some(&["resume", "--last"]),
        detect_bin: Some("codex"),
        file_ref: "@{{relPath}} ",
        line_ref: "@{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\x1b\r",
        paste_mode: ImagePasteMode::Template,
        triggers: &["Waiting for approval"],
        order: 2,
    },
    BuiltinDef {
        id: "antigravity",
        name: "Antigravity CLI",
        short_label: "Antigravity",
        icon: CliIconId::CliAntigravity,
        command: "agy",
        args: &[],
        resume_args: Some(&["--continue"]),
        detect_bin: Some("agy"),
        file_ref: "@{{relPath}} ",
        line_ref: "@{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\x1b[13;2u",
        paste_mode: ImagePasteMode::Template,
        triggers: &["Waiting for approval"],
        order: 3,
    },
    BuiltinDef {
        id: "aider",
        name: "Aider",
        short_label: "Aider",
        icon: CliIconId::CliAider,
        command: "aider",
        args: &[],
        resume_args: Some(&["--restore-chat-history"]),
        detect_bin: Some("aider"),
        file_ref: "/add {{relPath}}\n",
        line_ref: "{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\x1b\r",
        paste_mode: ImagePasteMode::Template,
        triggers: &["Waiting for approval"],
        order: 4,
    },
    BuiltinDef {
        id: "opencode",
        name: "OpenCode",
        short_label: "OpenCode",
        icon: CliIconId::CliOpencode,
        command: "opencode",
        args: &[],
        resume_args: Some(&["--continue"]),
        detect_bin: Some("opencode"),
        file_ref: "@{{relPath}} ",
        line_ref: "@{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\x1b[13;2u",
        paste_mode: ImagePasteMode::Template,
        triggers: &["Waiting for approval"],
        order: 5,
    },
    BuiltinDef {
        id: "shell",
        name: "Default Shell",
        short_label: "Shell",
        icon: CliIconId::CliShell,
        command: "",
        args: &[],
        resume_args: None,
        detect_bin: None,
        file_ref: "{{relPath}} ",
        line_ref: "{{relPath}}:{{startLine}}-{{endLine}} ",
        newline_seq: "\n",
        paste_mode: ImagePasteMode::Path,
        triggers: &[],
        order: 6,
    },
];

pub fn builtin_presets() -> Vec<CliPreset> {
    DEFS.iter().map(to_preset).collect()
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn builtin_presets_have_unique_ids_monotonic_order_and_valid_templates() {
        let presets = builtin_presets();
        assert_eq!(presets.len(), 6);
        let mut seen_ids = HashSet::new();
        let mut last_order = 0_u32;

        for preset in &presets {
            assert!(seen_ids.insert(preset.id.as_str()));
            assert!(preset.order > last_order);
            last_order = preset.order;
            assert_ne!(preset.name, "");
            assert_ne!(preset.short_label, "");
            assert_ne!(preset.file_ref_template, "");
            assert_ne!(preset.line_ref_template, "");
            assert_ne!(preset.newline_sequence, "");
            assert!(preset.builtin);
        }

        let shell = presets.iter().find(|p| p.id == "shell");
        assert!(shell.is_some_and(|p| p.command.is_empty() && p.detect_bin.is_none()));

        let codex = presets.iter().find(|p| p.id == "codex");
        assert!(codex.is_some_and(|p| {
            p.args == ["--disable", "tui_workspace"]
                && p.resume_args == Some(vec!["resume".to_string(), "--last".to_string()])
        }));

        let aider = presets.iter().find(|p| p.id == "aider");
        assert!(aider.is_some_and(|p| p.image_paste_mode == ImagePasteMode::Template));
    }
}
