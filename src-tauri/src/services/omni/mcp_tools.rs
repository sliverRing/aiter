use serde_json::{json, Value};

pub const OMNI_MCP_INSTRUCTIONS: &str = "\
Call omni_whoami first. In Aiter use omni_ui_ask for necessary decisions, omni_ui_review for review, \
omni_ui_notify for milestones and omni_glass_control for delivery. Avoid duplicate prompts. \
Silence is not consent. Prefer waitUntil/commandId/waitForReplySec. Respect PROD_LOCKED, HUMAN_ACTIVE_IN_PANE and native L2 approvals.";

pub const OMNI_TOOL_NAMES: &[&str] = &[
    "omni_whoami",
    "omni_workspace_snapshot",
    "omni_pane_read",
    "omni_context_inspect",
    "omni_lsp_inspect",
    "omni_list_presets",
    "omni_window_control",
    "omni_tab_control",
    "omni_pane_spawn",
    "omni_pane_hydrate",
    "omni_pane_close",
    "omni_pane_send",
    "omni_pane_wait",
    "omni_worktree_manage",
    "omni_glass_control",
    "omni_ui_ask",
    "omni_ui_review",
    "omni_ui_notify",
    "omni_agent_register",
    "omni_agent_send",
    "omni_agent_inbox",
    "omni_board_task",
    "omni_file_lease",
    "omni_shared_context",
];

fn tool_annotations(read_only: bool, destructive: bool, idempotent: bool) -> Value {
    json!({
        "readOnlyHint": read_only,
        "destructiveHint": destructive,
        "idempotentHint": idempotent,
        "openWorldHint": false
    })
}

fn omni_observe_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_whoami",
            "description": "Identify the caller's own Aiter window, workspace kind, project root, tab, pane, PTY, preset, live cwd, worktree branch, and registered role.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false },
            "annotations": tool_annotations(true, false, true)
        }),
        json!({
            "name": "omni_workspace_snapshot",
            "description": "Inspect open Aiter windows, tabs, split layouts, panes, PIDs, live cwds, exit codes, listening ports, and right-hand Glass panel state. Defaults strictly to the caller's own window unless `includeAllWindows: true` or `windowLabel` is passed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "includeAllWindows": { "type": "boolean" }
                }
            },
            "annotations": tool_annotations(true, false, true)
        }),
        json!({
            "name": "omni_pane_read",
            "description": "Read ANSI-stripped or 2D TUI output lines from a pane via incremental `sinceCursor`, `grep` + `contextLines`, or exact OSC 133 `commandId` / `lastCommand` / `recentCommands` block extraction.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "tailLines": { "type": "integer", "minimum": 1, "maximum": 500 },
                    "sinceCursor": { "type": "integer", "minimum": 0 },
                    "grep": { "type": "string" },
                    "contextLines": { "type": "integer", "minimum": 0, "maximum": 20 },
                    "commandId": { "type": "string" },
                    "lastCommand": { "type": "boolean" },
                    "recentCommands": { "type": "integer", "minimum": 0, "maximum": 20 }
                },
                "required": ["paneId"]
            },
            "annotations": tool_annotations(true, false, true)
        }),
        json!({
            "name": "omni_context_inspect",
            "description": "Inspect active Glass file, editor selection, LSP diagnostics (including headless diagnostics for `paths`), and Git repository status (`gitIsRepo`, `gitStatusReason`, counts) for a workspace window.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" } },
                    "includeDiagnostics": { "type": "boolean" },
                    "includeGit": { "type": "boolean" },
                    "startIfStopped": { "type": "boolean" },
                    "timeoutSec": { "type": "integer", "minimum": 3, "maximum": 30 }
                }
            },
            "annotations": tool_annotations(true, false, true)
        }),
        json!({
            "name": "omni_lsp_inspect",
            "description": "Query headless LSP diagnostics across `paths` (or workspace git changes), go-to-definition, or references without opening Glass; idle temporary LSP sessions auto-shutdown after 3 minutes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["diagnostics", "definition", "references"] },
                    "windowLabel": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" } },
                    "path": { "type": "string" },
                    "line": { "type": "integer", "minimum": 1 },
                    "column": { "type": "integer", "minimum": 1 },
                    "startIfStopped": { "type": "boolean" },
                    "timeoutSec": { "type": "integer", "minimum": 3, "maximum": 30 }
                }
            },
            "annotations": tool_annotations(true, false, true)
        }),
        json!({
            "name": "omni_list_presets",
            "description": "List configured terminal and CLI presets (Claude, Codex, Antigravity, OpenCode, Shell, custom) along with installation status and resolved binary path.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "installedOnly": { "type": "boolean" },
                    "enabledOnly": { "type": "boolean" }
                }
            },
            "annotations": tool_annotations(true, false, true)
        }),
    ]
}

fn omni_pane_lifecycle_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_pane_spawn",
            "description": "Split a visible terminal pane (optionally with an isolated git worktree) and wait for PTY readiness. Pass `command` with `waitUntil` (`command` tracks the spawned command by returned `commandId`, or `idle`/`waiting`/`pattern`/`exited`) to run and wait in one call.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "windowLabel": { "type": "string" },
                    "targetPaneId": { "type": "string" },
                    "direction": { "type": "string", "enum": ["horizontal", "vertical"] },
                    "presetId": { "type": "string" },
                    "cwd": { "type": "string" },
                    "worktreeBranch": { "type": "string" },
                    "role": { "type": "string" },
                    "initialPrompt": { "type": "string" },
                    "command": { "type": "string" },
                    "submit": { "type": "boolean" },
                    "waitUntil": { "type": "string", "enum": ["command", "idle", "waiting", "exited", "pattern"] },
                    "pattern": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 120 },
                    "waitReady": { "type": "boolean" }
                }
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_pane_hydrate",
            "description": "Wake and hydrate a single suspended `resume-skeleton` pane (restoring its PTY and prior AI CLI session) without disturbing other inactive tabs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "waitReady": { "type": "boolean" },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 60 }
                },
                "required": ["paneId"]
            },
            "annotations": tool_annotations(false, false, true)
        }),
        json!({
            "name": "omni_pane_close",
            "description": "Close a terminal pane (and reclaim its slot when its shell/process has exited, optionally removing an isolated git worktree via `removeWorktree`). Closing an active running pane or dirty worktree triggers interactive L2 confirmation; prod panes are blocked.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "removeWorktree": { "type": "boolean" }
                },
                "required": ["paneId"]
            },
            "annotations": tool_annotations(false, true, false)
        }),
        json!({
            "name": "omni_worktree_manage",
            "description": "List active git worktrees (with ahead/behind commits, dirty count, and attached pane IDs), run conflict-free `git merge-tree` dry-run checks (`check_merge`), or merge cleanly into the main branch after L2 human approval (`merge`).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "check_merge", "merge"] },
                    "windowLabel": { "type": "string" },
                    "branch": { "type": "string" },
                    "baseBranch": { "type": "string" },
                    "removeWorktree": { "type": "boolean" }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, true, false)
        }),
    ]
}

fn omni_pane_io_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_pane_send",
            "description": "Send input or a signal to an unlocked non-production pane. Submitted text returns a `commandId` for exact tracking; pass `waitUntil` (`command`, `idle`, `waiting`, `pattern`, `exited`) to send and wait in one call.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "text": { "type": "string" },
                    "submit": { "type": "boolean" },
                    "bracketedPaste": { "type": "boolean" },
                    "signal": { "type": "string", "enum": ["SIGINT", "EOF", "SIGQUIT", "SIGTSTP"] },
                    "waitUntil": { "type": "string", "enum": ["command", "idle", "waiting", "exited", "pattern"] },
                    "pattern": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 120 }
                },
                "required": ["paneId"]
            },
            "annotations": tool_annotations(false, true, false)
        }),
        json!({
            "name": "omni_pane_wait",
            "description": "Wait until a specific `commandId` finishes (when `commandId` is passed or `until: \"command\"`), or until the pane becomes idle, awaits input, exits, or matches `pattern`.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "commandId": { "type": "string" },
                    "until": { "type": "string", "enum": ["command", "idle", "waiting", "exited", "pattern"] },
                    "pattern": { "type": "string" },
                    "sinceCursor": { "type": "integer", "minimum": 0 },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 120 }
                },
                "required": ["paneId"]
            },
            "annotations": tool_annotations(true, false, true)
        }),
    ]
}

fn omni_act_tool_definitions() -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "omni_window_control",
            "description": "Focus a workspace window, switch the left sidebar view (tree, changes, search, database), or open a project/scratch window.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["focus", "sidebar", "open"] },
                    "windowLabel": { "type": "string" },
                    "sidebarTab": { "type": "string", "enum": ["tree", "git", "changes", "search", "db", "database"] },
                    "path": { "type": "string" },
                    "cwd": { "type": "string" }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_tab_control",
            "description": "Create, switch, rename, close, or toggle pane zoom on a workspace tab inside the caller's window. When `action` is `create`, waits briefly for readiness and returns `tabId`, `paneId`, `ptyId`, and `ready`.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["create", "switch", "rename", "close", "zoom"] },
                    "windowLabel": { "type": "string" },
                    "tabId": { "type": "string" },
                    "paneId": { "type": "string" },
                    "title": { "type": "string" },
                    "presetId": { "type": "string" },
                    "waitReady": { "type": "boolean" }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, true, false)
        }),
        json!({
            "name": "omni_glass_control",
            "description": "Dispatch a request (not proof of rendering) to control the right-hand Glass panel to open files/lines, inspect diffs, preview Markdown/Mermaid documents, or switch presentation mode.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["open", "diff", "preview", "mode"] },
                    "windowLabel": { "type": "string" },
                    "path": { "type": "string" },
                    "startLine": { "type": "integer", "minimum": 1 },
                    "endLine": { "type": "integer", "minimum": 1 },
                    "baseRef": { "type": "string" },
                    "title": { "type": "string" },
                    "markdown": { "type": "string" },
                    "presentation": { "type": "string", "enum": ["overlay", "pinned", "expanded", "close"] }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, false, true)
        }),
    ];
    tools.extend(omni_pane_lifecycle_tool_definitions());
    tools.extend(omni_pane_io_tool_definitions());
    tools
}

fn omni_ui_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_ui_ask",
            "description": "Prefer this over terminal questions for required decisions. Confirm only approves explicit consent. A comment alone has approved=false and no selection. Check cancelled and timedOut. Attachments contain scope, path and optional startLine/endLine. Project paths are workspace-relative, local and temporary paths are absolute on this host. No upload. Ask the user an interactive confirm, choice, multi-select, or text-input question in a bottom floating prompt card inside a terminal pane (optionally opening `contextFile` in Glass) and block until answered or timed out (up to 600s).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "kind": { "type": "string", "enum": ["confirm", "choice", "multi", "text_input"] },
                    "options": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "label": { "type": "string" },
                                "description": { "type": "string" },
                                "destructive": { "type": "boolean" }
                            },
                            "required": ["id", "label"]
                        }
                    },
                    "defaultOptionId": { "type": "string" },
                    "allowFreeText": { "type": "boolean" },
                    "contextFile": { "type": "string" },
                    "paneId": { "type": "string" },
                    "windowLabel": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 5, "maximum": 600 }
                },
                "required": ["title"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_ui_review",
            "description": "Open a single file, multi-file list (`paths`), uncommitted workspace diff (`scope: \"uncommitted\"`), or `worktreeBranch` changeset in the right-hand Glass panel for structured human review and block until submitted.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" } },
                    "scope": { "type": "string", "enum": ["files", "uncommitted", "worktree"] },
                    "worktreeBranch": { "type": "string" },
                    "baseRef": { "type": "string" },
                    "summary": { "type": "string" },
                    "diffMode": { "type": "boolean" },
                    "windowLabel": { "type": "string" },
                    "timeoutSec": { "type": "integer", "minimum": 5, "maximum": 600 }
                }
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_ui_notify",
            "description": "Show a non-blocking Toast notification, update a pane header step-progress badge (`level: \"progress\"` with `stepCurrent`/`stepTotal`), or send an OS notification.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "title": { "type": "string" },
                    "body": { "type": "string" },
                    "level": { "type": "string", "enum": ["info", "success", "warning", "error", "progress"] },
                    "paneId": { "type": "string" },
                    "windowLabel": { "type": "string" },
                    "osNotify": { "type": "boolean" },
                    "stepCurrent": { "type": "integer", "minimum": 0 },
                    "stepTotal": { "type": "integer", "minimum": 0 }
                },
                "required": ["title"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
    ]
}

fn omni_bus_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "omni_agent_register",
            "description": "Register a readable role name (displayed as a header badge) and capabilities for the caller or target pane so peer AI CLIs can address it by role.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "role": { "type": "string" },
                    "capabilities": { "type": "array", "items": { "type": "string" } },
                    "summary": { "type": "string" },
                    "paneId": { "type": "string" }
                },
                "required": ["role"]
            },
            "annotations": tool_annotations(false, false, true)
        }),
        json!({
            "name": "omni_agent_send",
            "description": "Send a structured collaboration message to a peer paneId, registered role, or `broadcast`. Direct `task`/`handoff`/`review_req` (and untyped direct pings or `waitForReplySec` calls) auto-wake idle peers or queue a deferred wake (`wakePendingPanes`) if momentarily `Running`; `broadcast`/`info`/`reply` stay silent unless `wakeIfIdle: true`, and `wakeIfIdle: false` disables waking.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": { "type": "string" },
                    "body": { "type": "string" },
                    "kind": { "type": "string", "enum": ["task", "handoff", "review_req", "reply", "info"] },
                    "paths": { "type": "array", "items": { "type": "string" } },
                    "inReplyTo": { "type": "string" },
                    "wakeIfIdle": { "type": "boolean" },
                    "waitForReplySec": { "type": "integer", "minimum": 1, "maximum": 120 }
                },
                "required": ["to", "body"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_agent_inbox",
            "description": "Read or long-poll incoming messages in the caller pane's mailbox, optionally acknowledging specific message IDs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "paneId": { "type": "string" },
                    "unreadOnly": { "type": "boolean" },
                    "ackIds": { "type": "array", "items": { "type": "string" } },
                    "waitTimeoutSec": { "type": "integer", "minimum": 0, "maximum": 120 }
                }
            },
            "annotations": tool_annotations(true, false, false)
        }),
        json!({
            "name": "omni_board_task",
            "description": "Operate the window-level shared multi-agent task board (`list`, `post`, atomic CAS `claim`, or version-checked `update`). update requires expectedVersion. Only claim assigns ownership. Update to todo to release.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "post", "claim", "update"] },
                    "windowLabel": { "type": "string" },
                    "taskId": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "status": { "type": "string", "enum": ["todo", "claimed", "review", "done", "cancelled"] },
                    "resultSummary": { "type": "string" },
                    "changedFiles": { "type": "array", "items": { "type": "string" } },
                    "expectedVersion": { "type": "integer", "minimum": 1 }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
        json!({
            "name": "omni_file_lease",
            "description": "Acquire, release, or list exclusive directory/glob write leases before concurrent same-workspace edits across multiple AI panes.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["acquire", "release", "list"] },
                    "windowLabel": { "type": "string" },
                    "paneId": { "type": "string" },
                    "globs": { "type": "array", "items": { "type": "string" } },
                    "leaseId": { "type": "string" },
                    "ttlSec": { "type": "integer", "minimum": 15, "maximum": 3600 }
                },
                "required": ["action"]
            },
            "annotations": tool_annotations(false, false, false)
        }),
    ]
}

fn omni_shared_context_tool_definition() -> Value {
    json!({
        "name": "omni_shared_context",
        "description": "Read or write window-scoped key-value shared context (API contracts, test ports, addresses, shared credentials) across panes without mailbox copy-paste.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": { "type": "string", "enum": ["list", "get", "set", "delete"] },
                "windowLabel": { "type": "string" },
                "key": { "type": "string" },
                "value": { "type": "string" },
                "prefix": { "type": "string" },
                "ttlSec": { "type": "integer", "minimum": 1, "maximum": 86400 }
            },
            "required": ["action"]
        },
        "annotations": tool_annotations(false, false, false)
    })
}

#[must_use]
pub fn omni_tool_definitions() -> Vec<Value> {
    let mut tools = omni_observe_tool_definitions();
    tools.extend(omni_act_tool_definitions());
    tools.extend(omni_ui_tool_definitions());
    tools.extend(omni_bus_tool_definitions());
    tools.push(omni_shared_context_tool_definition());
    tools
}
