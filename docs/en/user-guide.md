# Aiter User Guide

> **[简体中文](../zh-CN/user-guide.md)** | **English** · **[Back to Docs Hub](../README.md)** · **[Official Downloads](https://aiter.3c3it.com/)**

A practical walkthrough of Aiter's daily features, shortcuts, and CLI commands.

---

## 1. Installation & OS Entry Points

1. Download the installer for your OS from **[https://aiter.3c3it.com/](https://aiter.3c3it.com/)** (macOS `.dmg`, Windows `.exe`, Linux `.AppImage` / `.deb`).
2. Open `Settings (Cmd+, / Ctrl+,) → General` to enable optional OS integrations:
   - **`aiter` CLI Launcher**: Installs the `aiter` shell wrapper into `/opt/homebrew/bin`, `/usr/local/bin`, or `~/.local/bin`.
   - **Quick Terminal**: Binds a global hotkey for a drop-down scratch terminal that can be summoned over any desktop space or promoted into a full workspace window.
   - **Finder Quick Action (macOS)**: Adds an `Open in Aiter` right-click action on folders in Finder.

### `aiter` CLI Quick Reference

```sh
aiter                                # Focus or launch Aiter
aiter ~/projects/my-app              # Open a directory in a project window
aiter --scratch                      # Open a project-free scratch terminal window
aiter ssh                            # Open the standalone SSH Workbench window
aiter ssh my-server                  # Open SSH Workbench and connect to a saved host
aiter ctl peek src/main.rs:88        # Open a file at line 88 in the active Glass Peek panel
aiter ctl diff src/main.rs           # Open the Git diff for a file in Glass Peek
aiter ctl split --direction vertical --preset claude --worktree feat/auth
                                     # Split into a new Git worktree and start Claude Code
aiter ctl status                     # Inspect active window/pane bridge status
aiter ctl notify --title "CI" "Pass" # Send a desktop/in-app notification from a script
```

---

## 2. Multi-Pane Terminal & CLI Presets

### Splits, Multi-Pane Dispatch & Draft Composer

- **Splits, Zoom & Cheat Sheet**: Press `Cmd+D` to split right, `Cmd+Shift+D` to split down, drag dividers to resize, press `Cmd+Shift+Enter` to zoom the focused pane full-window, and press `Cmd+/` (`Ctrl+Shift+/`) anytime for the context-aware Shortcuts Sheet.
- **Multi-Line Draft Box & Broadcast (`Cmd+E`)**: Compose multi-line prompts or shell commands without an accidental `Enter` firing prematurely. Target either the **focused pane** or **all running panes in the active tab**, press `Cmd+Enter` to dispatch, and retrieve past drafts in `History Center (Cmd+Shift+H)`.
- **Direct Screenshot Paste**: When an image is on your system clipboard, pasting into a terminal pane saves a temporary image file and inserts the path formatted for the active CLI preset.

### CLI Presets & Local Session Resume

Every new pane can launch **Claude Code**, **Codex CLI**, **Antigravity CLI**, **OpenCode**, **Default Shell**, or your own custom CLI preset:

- Each preset defines its own binary, launch arguments, file-reference template (e.g., `@{{relPath}}`), line-range template (e.g., `@{{relPath}}:{{startLine}}-{{endLine}}`), and newline escape sequence.
- Open `History Center (Cmd+Shift+H)` to scan local **Claude Code, Codex CLI, OpenCode, and Antigravity** conversation histories on disk, with one-click resume, read-only transcript view, pin-archiving, and cross-project window launch.

---

## 3. Glass Code Peek & Git

### Fast Code Inspection & Context Injection

- Toggle the left sidebar (`Cmd+B`) across its **4 views: File Tree, Git Changes, Project Search (`Cmd+Shift+F`), and Database (`Cmd+Opt+B`)**; press `Cmd+P` for fuzzy file jump.
- The Glass Peek editor (CodeMirror 6) can dock left, right, bottom, float, or detach into a secondary monitor window (`Opt+Z` / `Alt+Z` toggles word wrap). Clicking external absolute file paths opens a read-only preview outside the workspace root, and audio/video files stream with HTTP range support via `aiter-media://`. If language servers (`typescript-language-server`, `rust-analyzer`, `pyright`, `gopls`, `clangd`, etc.) are installed on your machine, Aiter attaches them on demand and stops idle servers automatically.
- Detaching moves the whole tab group. Close external previews, historical revisions and remote files first. The source keeps its tabs until the destination confirms receipt.
- Select lines in Glass Peek and send context directly to terminals:
  - `Cmd+L` (`Ctrl+L`): Inserts a formatted file + line-range reference (`@path/to/file:10-25`).
  - `Cmd+Shift+L` (`Ctrl+Shift+L`): Inserts the selected code snippet itself (or pick any specific pane / all CLI panes from the selection capsule).

### Git Staging and Worktrees

- Stage/unstage whole files or individual diff hunks, commit, sync, manage stashes, switch branches, and isolate panes in Git worktrees.

---

## 4. SSH Workbench, Scoped Remotes & Containers

Aiter separates full remote operations from project-scoped deployment access so global SSH entries never clutter unrelated codebases:

- **Standalone SSH Workbench**: Launch from the Welcome screen, app menu, or `aiter ssh [host]`. Combines a grouped host tree, live CWD-following SFTP browser, SSH port-forwarding tunnels, and local Docker container shells on the left with multi-tab split SSH terminals on the right.
- **Project-Scoped Host Binding (`Cmd+Shift+S`)**: Inside a local project window, `Cmd+Shift+S` (`Ctrl+Shift+S`) scopes down to hosts pinned to that repository and passively discovers candidate servers from `.git/config`, `.env.deploy` / `.env.production`, and `ansible/hosts`.
- **4-Role Auto-Classification**: Parses `~/.ssh/config` (including `Include` globs and multi-hop `ProxyJump`) into `server`, `bastion`, `sftp-only`, and `git-identity`, automatically keeping Git hosting aliases (`github.com`, `gitlab.com`, etc.) out of terminal launchers.
- **Keychain Storage & `PROD` Read-Only Lock**: Passwords and key passphrases live in the OS Keychain. Dual-channel SFTP supports chrooted `internal-sftp` hosts, and files opened from `PROD` hosts default to read-only in Glass Peek until explicitly unlocked.

---

## 5. Database Workbench & `aiter-mcp` Omni Server

Launch the **standalone Database Workbench window** directly from the Welcome screen, or press `Cmd+Opt+B` (`Ctrl+Alt+B`) inside any project window to open the Database sidebar:

- **Supported Engines**: Built-in native drivers for **PostgreSQL, MySQL, SQLite, and Redis**, plus optional sidecar support for **DuckDB, ClickHouse, MongoDB, and SQL Server**.
- **Zero-Setup Auto-Discovery**: Automatically detects database credentials and local DB files from project `.env` files, `docker-compose.yml`, and `.sqlite`/`.db` files; also supports URI parsing and SSH tunnel routing.
- **Safe Editing & Transfers**: Inspect table schemas, paginate and filter rows, preview generated `INSERT`/`UPDATE`/`DELETE` SQL statements before applying mutations, diff schemas, and import/export SQL, CSV, or JSONL.
- **Production Write Lock**: Connections tagged `Prod` block mutating queries by default until explicitly unlocked for the current session.
- **`aiter-mcp` Database & Omni Workbench Server**: Ships a standalone `aiter-mcp` stdio binary. Database tools hard-block `Prod` connections in code and restrict opted-in non-prod connections to schema inspection, `EXPLAIN`, and read-only queries capped at 200 rows and a 10-second timeout. Omni workbench tools (`omni_*`) let terminal AI CLIs inspect snapshots, orchestrate panes/tabs and Git worktrees, run headless LSP queries, coordinate via the multi-agent task board, file write leases, and shared KV context, and trigger native L2 approval cards and the multi-file review bar.
- **Answer CLI questions** with Shift+Enter for a new line and Enter to send. On a confirmation card, “Reply only” sends feedback without approving the action. Cancel discards the draft. Switching tabs or a temporary delivery failure preserves the draft while the request is active.
- **Attach references** on local cards by picking files, dropping project files or pasting screenshots. Click an image name to preview it. Project files support line ranges. The caller receives project-relative or absolute local paths. External files stay in place and temporary screenshots are eligible for cleanup after 24 hours. The card never uploads files automatically. Read access depends on the CLI environment.
- **Desktop interactions** — Aiter asks clients to use `omni_ui_ask` for decisions, `omni_ui_review` for review, `omni_ui_notify` for progress and `omni_glass_control` for deliverables. Tool choice depends on the CLI and model. Keep sign-in, secrets and system approvals in their original interfaces. Automatic mounting starts OpenCode with a private server per pane and leaves explicit server choices alone.
- Database configurations generated with `--workbench` or `--project-root <absolute-path>` expose only the four database tools. A terminal running `--omni` can also access database tools for its local project when the project root is provided. Launching without arguments or registering globally without a project root exposes only Omni tools and resources.

---

## 6. Peer Link & Built-in Windows Runtime

### LAN KVM & Clipboard Beam

On Windows, Aiter shares input within a signed-in desktop. Locking Windows or opening a secure UAC prompt releases control. Move the pointer across again after the interactive desktop returns. Pairing does not grant control at sign-in, on the lock screen, on the secure desktop, or in higher-integrity windows.

- **Zero-Config Discovery & mTLS Pairing**: Open Peer Link from the titlebar on each device. Aiter discovers peers across local subnets and Tailscale / ZeroTier virtual interfaces, authenticating with certificate pinning plus 6-digit PIN and SAS confirmation.
- **Screen-Edge KVM & Control Settings**: Arrange peer displays in the topology editor and glide your cursor off the configured edge to control macOS or Windows peers seamlessly (with dual-side modifier mapping and smooth scrolling). Press `Ctrl+Opt+Cmd+Esc` (macOS) or `Ctrl+Alt+Shift+Esc` (Windows) anytime to release KVM capture back to the local cursor. The **Control Settings** tab lets you configure protected screen corners (preventing accidental crossing at corners), edge dwell delay, high-latency mesh tolerance, scroll direction and speed, automatic clipboard and screenshot sync, cursor locking, and macOS Accessibility / Input Monitoring permissions.
- **Automatic sync** requires both devices to enable clipboard sync and a successful screen crossing. Screenshots also require both devices to allow images.
- **Manual transfers** remain available when automatic sync is off. Send clipboard items or drop files onto a paired device. Large transfers support resume, and the receiver checks file integrity before saving.
- **Windows Firewall** — If setup could not add a rule, Peer Link shows a notice while disconnected. Check inbound UDP for Aiter on the current network. Discovery uses port 47500. Connections use 47501 by default or the port shown if it is busy.

### Built-in PortableGit / Git Bash on Windows 10/11

- The Windows NSIS installer bundles a SHA-256 verified **PortableGit / Git Bash** runtime and extracts it silently into `%LOCALAPPDATA%\Aiter\runtime` on install or first launch, powering interactive terminals, Git operations, and `CLAUDE_CODE_GIT_BASH_PATH` out of the box.
- User-installed Git for Windows and explicit `AITER_WINDOWS_SHELL` overrides always take precedence when present.
