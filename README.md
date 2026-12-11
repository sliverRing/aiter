<div align="center">

<img src="./docs/assets/hero-banner.svg" alt="Aiter — Multi-Pane CLI Terminal Workbench" width="100%" />

<br />

**[Official Downloads (aiter.3c3it.com)](https://aiter.3c3it.com/)** · **[English](./README.md)** · **[简体中文](./README.zh-CN.md)** · **[Documentation Hub](./docs/README.md)**

[![Download](https://img.shields.io/badge/Download-aiter.3c3it.com-38bdf8?style=flat-square)](https://aiter.3c3it.com/)
[![Stack](https://img.shields.io/badge/Core-Tauri_v2_%2B_Rust-f97316?style=flat-square)](./src-tauri)
[![UI](https://img.shields.io/badge/UI-React_19_%2B_xterm_WebGL-61dafb?style=flat-square)](./src)
[![Privacy](https://img.shields.io/badge/AI_SDK-Zero_Built--in-10b981?style=flat-square)](#core-principles)
[![License](https://img.shields.io/badge/License-Source--Available-a855f7?style=flat-square)](./LICENSE)

</div>

---

## What is Aiter

When you run three CLI coding agents side by side (Claude Code, Codex CLI, OpenCode), two local dev servers, an SSH session, and a couple of database queries, plain terminal emulators leave you juggling blind windows while full IDEs bury you in heavy plugins and forced cloud accounts.

**Aiter** is a native desktop multi-pane CLI workbench built with **Rust + Tauri v2**. It puts **split terminals, quick code inspection & Git staging, SSH/SFTP, and a database client** inside one fast window designed around command-line workflows.

### Core Principles

- **Zero Built-in AI, No Accounts, Zero Telemetry**: Aiter ships no LLM SDK, asks for no API keys, sells no tokens, and makes zero background telemetry calls. Run whatever CLI tools you already use in your shell; your configs, credentials, and session history stay 100% on your machine.
- **Terminal-First, Inspect Code Without Switching Windows**: Click a file in the sidebar, click a stack-trace path, or run `aiter ctl peek src/main.rs:42` to open code or Git diffs right in the Glass Peek panel (CodeMirror 6), then send selected line references straight into the active terminal formatted for that CLI.
- **Native Footprint & Clean Process Lifecycle**: Built on `portable-pty` with process-group (`PGID`) isolation so closing a pane or window never leaves orphan child processes behind. WebGL-backed `xterm.js` keeps heavy log output responsive.

---

## What's Inside

| Module | What You Can Do Out of the Box |
| :--- | :--- |
| **Multi-Pane Terminal** | Free horizontal/vertical splits, single-pane zoom (`Cmd+Shift+Enter`), multi-line draft composer (`Cmd+E`) with single-pane or active-tab broadcast dispatch, direct clipboard screenshot paste into CLIs, OSC 133 command-block jumps, and idle/approval attention alerts. |
| **CLI Presets & Session Resume** | First-class presets and local session history scanning for **Claude Code**, **Codex CLI**, **Antigravity CLI**, and **OpenCode** (plus default shell and custom CLI presets with per-tool file/line injection templates), with one-click session resume, pin-archiving, and cross-CLI handoff. |
| **Glass Code Peek & Git** | 4-tab sidebar (File Tree, Git Changes, Project Search, Database), fuzzy file open (`Cmd+P`), workspace search & replace (`Cmd+Shift+F`), on-demand local LSP attach, read-only preview for external absolute paths, range-capable audio/video media streaming, file/hunk Git staging, and branch & worktree switching. |
| **Omni Workbench & Agent Bus** | Auto-mounts the local `aiter-mcp` server for terminal AI CLIs with workspace snapshots, pane/tab orchestration, headless LSP inspection, Git worktree isolation & merge, multi-agent task boards, file write leases, shared KV context, native L2 approval cards, and a multi-file review bar. |
| **SSH Workbench & SFTP** | Standalone **SSH Workbench** window (asset tree + live CWD-following SFTP + multi-pane SSH terminals) and project-scoped host binding (`Cmd+Shift+S`), 4-role auto-classification (`server` / `bastion` / `sftp-only` / `git-identity`), OS Keychain secret storage, `PROD` remote read-only locks, SSH port tunnels, and one-click local Docker container shells. |
| **Database Workbench** | Standalone Database Workbench window or project sidebar panel (`Cmd+Opt+B`) with native drivers for **PostgreSQL, MySQL, SQLite, and Redis** (plus optional sidecar drivers for DuckDB, ClickHouse, MongoDB, and SQL Server), `.env` / `docker-compose.yml` discovery, visual table designer & ER diagrams, SQL mutation preview, production write locks, and `aiter-mcp` database + Omni workbench tools. |
| **13 Skins × 12 Icon Packs** | Built-in `Obsidian Pro`, `Obsidian Day`, `Ceramic Studio`, `Titanium Field`, `Nordic Frost`, `Botanical Moss`, `Rosé Dusk`, `Carta E-Ink`, `Warm Paper`, `Famicom Arcade`, `Retro Pixel`, `Cyber Neon`, and `CRT Hacker` themes, with native macOS vibrancy, solid opaque fallback, and custom image/video backgrounds. |
| **Peer Link (LAN KVM & Beam)** | Connect your macOS, Windows, and Linux machines over mTLS QUIC with zero-config LAN discovery or Tailscale/ZeroTier routes, slide your cursor across screen edges for keyboard/mouse KVM control, and drag-and-drop or copy-sync screenshots and files with Clipboard Beam. |
| **OS-Level Entry Points** | Global hotkey drop-down **Quick Terminal**, system tray menu, built-in **PortableGit / Git Bash** runtime on Windows 10/11, macOS Finder "Open in Aiter" Quick Action, and the `aiter` command-line launcher. |

---

## Download & Install

> [!WARNING]
> **0.x Public Preview — Breaking Changes Notice**: Aiter is currently in `0.x` Public Preview. Subsequent preview updates **will introduce breaking changes by design** — no legacy config, shortcut, or local metadata migrations are maintained prior to `1.0`.

Grab the latest installer for **macOS (Apple Silicon & Intel)**, **Windows 10/11 (x64, built-in PortableGit & Git Bash runtime)**, or **Linux (AppImage / Deb)** from the official download page:

👉 **[https://aiter.3c3it.com/](https://aiter.3c3it.com/)**

Once installed, enable the `aiter` CLI launcher in **Settings → General** to drive Aiter from any shell:

```sh
aiter .                              # Open the current directory in Aiter
aiter --scratch                      # Open a project-free scratch terminal window
aiter ssh prod-web                   # Open and connect to a saved SSH host
aiter ctl peek src/lib.rs:120        # Open file at line 120 in the active Aiter window
aiter ctl diff src/lib.rs            # Open the Git diff for a file in Glass Peek
aiter ctl split --preset claude      # Split the current pane and launch a CLI preset
aiter ctl notify "Build finished"    # Trigger an Aiter notification from a long script
```

---

## Essential Shortcuts

| Action | macOS | Windows / Linux |
| :--- | :--- | :--- |
| Command Palette / Quick Open File | `Cmd + K` / `Cmd + P` | `Ctrl + Shift + P` / `Ctrl + Shift + Q` |
| Project-Wide Content Search | `Cmd + Shift + F` | `Ctrl + Alt + F` |
| New Tab / Reopen Closed Tab | `Cmd + T` / `Cmd + Shift + T` | `Ctrl + Shift + T` / `Ctrl + Alt + Shift + T` |
| Split Right / Split Down | `Cmd + D` / `Cmd + Shift + D` | `Ctrl + Shift + D` / `Ctrl + Alt + D` |
| Zoom / Unzoom Active Pane | `Cmd + Shift + Enter` | `Ctrl + Shift + Enter` |
| Open Multi-Line Draft Box / Send | `Cmd + E` / `Cmd + Enter` | `Ctrl + Shift + E` / `Ctrl + Enter` |
| Send Line Reference to Terminal | `Cmd + L` | `Ctrl + L` |
| Send Code Snippet to Terminal | `Cmd + Shift + L` | `Ctrl + Shift + L` |
| SSH Manager / Database / History | `Cmd + Shift + S` / `Cmd + Opt + B` / `Cmd + Shift + H` | `Ctrl + Shift + S` / `Ctrl + Alt + B` / `Ctrl + Shift + H` |
| Shortcuts Sheet / Settings | `Cmd + /` / `Cmd + ,` | `Ctrl + Shift + /` / `Ctrl + ,` |
| Switch Skin / Glass / Language | `Cmd + Opt + T` / `Cmd + Opt + G` / `Cmd + Opt + L` | `Ctrl + Alt + T` / `Ctrl + Alt + G` / `Ctrl + Alt + L` |

---

## Architecture at a Glance

<div align="center">
  <img src="./docs/assets/architecture-overview.svg" alt="Aiter Architecture Overview" width="100%" />
</div>

---

## Build from Source

Prerequisites: **Node.js >= 22**, **pnpm 9**, and **Rust stable** (macOS >= 12.0; Linux requires `webkit2gtk-4.1` dev packages).

```sh
pnpm install            # Install frontend dependencies
pnpm tauri dev          # Launch dev workbench (Vite HMR + Rust live rebuild)
pnpm verify             # Run all 10 quality gates (contracts, arch, types, tests, clippy, E2E)
pnpm build:app          # Build and sign the native desktop bundle
```

---

## Documentation (`docs/`)

Every guide is maintained in both English and Simplified Chinese. Start at the **[Documentation Hub](./docs/README.md)**:

- **User Guide**: [English](./docs/en/user-guide.md) · [简体中文](./docs/zh-CN/user-guide.md) — Daily workflows, `aiter ctl` automation, SSH Workbench & scoped remotes, database write guards, and `aiter-mcp`.
- **Architecture**: [English](./docs/en/architecture.md) · [简体中文](./docs/zh-CN/architecture.md) — Frontend/Rust layering, the 5 Single Sources of Truth (SSOT), PTY process-group cleanup, and security model.
- **Design & Skin System**: [English](./docs/en/design-system.md) · [简体中文](./docs/zh-CN/design-system.md) — 13 built-in skins, semantic CSS tokens, 12 compile-time verified SVG icon packs, and glass/opaque modes.
- **Development & Build**: [English](./docs/en/development.md) · [简体中文](./docs/zh-CN/development.md) — `ts-rs` contract codegen, the 10-stage `pnpm verify` pipeline, testing notes, and packaging.

---

## License (Source-Available)

Aiter is released under the **[Aiter Source-Available License](./LICENSE)**:

- **Free to Use & Modify**: Any individual, team, or organization may **download, use, inspect, and modify** the source code free of charge for personal or internal team/company use.
- **No Redistribution Without Commercial License**: **Redistributing** Aiter or modified/rebranded builds to third parties (in source, binary, pre-installed bundle, or hosted SaaS form) is strictly prohibited without a written commercial license from the copyright holder.
