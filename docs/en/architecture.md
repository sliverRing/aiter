# Aiter Architecture

> **[简体中文](../zh-CN/architecture.md)** | **English** · **[Back to Docs Hub](../README.md)**

This document explains Aiter's technical stack, layering rules, Single Sources of Truth (SSOT), process management, and security boundaries.

---

## 1. Architectural Boundaries

Aiter is built on **Tauri v2 + Rust + React 19** around two strict invariants:

1. **Zero Built-in AI & 100% Local-First**: The binary embeds no LLM HTTP client, cloud login, or telemetry reporter. Network sockets are opened only when you explicitly connect to an SSH host or a database endpoint.
2. **Process-Clean Container Model**: Shells, coding CLIs, and local language servers run as standard OS child processes communicating via PTYs, `stdio`, or token-authenticated loopback control sockets.

<div align="center">
  <img src="../assets/architecture-overview.svg" alt="Aiter Architecture Overview" width="100%" />
</div>

---

## 2. Layering & Dependency Rules

### Frontend (`src/`)

```text
src/
├── core/            # Infrastructure: IPC gateway, generated contracts, shortcuts, i18n, protocol parsers
├── design-system/   # Design primitives: semantic CSS tokens, UI primitives, 12 semantic SVG icon packs
├── skins/           # Theme engine: 13 built-in skin definitions, terminal ANSI mapping, background stage
└── features/        # Domain slices: terminal / peek / sidebar / remote / database / history / settings ...
```

Import boundaries are enforced statically by `scripts/check-architecture.mjs` before every build:

- `@tauri-apps/*` imports are **confined exclusively** to `src/core/ipc/`. Feature code calls typed IPC wrappers only.
- `src/core/` and `src/design-system/` **never import** from `src/features/`.
- Cross-feature imports inside `src/features/*` **must go through the target feature's root `index.ts` barrel**—deep internal path imports across features are rejected.

### Rust Native Core (`src-tauri/src/`)

```text
src-tauri/src/
├── contracts/       # Shared DTOs & enums annotated with ts-rs
├── error.rs         # Structured ErrorCode & AppError returned across IPC
├── commands/        # Thin Tauri IPC handlers (deserialization, window routing, delegation)
├── services/        # Pure domain logic: PTY, FS, Git, LSP, SSH/SFTP, DB, History, Platform
└── bin/aiter_mcp.rs # Database read-only and Omni MCP stdio entry point
```

- `services/` contains pure domain logic decoupled from frontend view concerns; every IPC command returns `Result<T, AppError>` rather than raw error strings.
- `Cargo.toml` enforces `clippy::pedantic` alongside `unsafe_code = "deny"`, `unwrap_used = "deny"`, `expect_used = "deny"`, and `panic = "deny"` (with a single narrowly scoped exception for Unix process-group signal teardown).

---

## 3. Five Single Sources of Truth (SSOT)

To eliminate manual drift between Rust, TypeScript, CSS, and documentation, five core contracts each live in exactly one place:

1. **IPC Data Contracts**: `src-tauri/src/contracts/*.rs` and `error.rs` generate `src/core/contracts/generated/*.ts` via `ts-rs`. Hand-written DTO duplicates in TypeScript are prohibited.
2. **Colors & Skin Tokens**: Color literals exist only inside `src/skins/presets/` and `src/design-system/tokens/`. Raw `#hex`, `rgb()`, or Tailwind palette utilities (e.g., `bg-slate-900`) in feature components fail the architecture check.
3. **Semantic SVG Icons**: `SEMANTIC_ICON_IDS` enumerates every icon in the app; all 12 icon packs are checked for exhaustive parity at TypeScript compile time. Unicode emojis and third-party icon fonts are banned.
4. **Shortcut Registry**: `src/core/shortcuts/registry.ts` owns every `ActionId`, `FocusScope`, and macOS/Windows keycap binding rendered across menus, tooltips, and the command palette.
5. **Bilingual Dictionaries (i18n)**: `zh-CN.ts` and `en-US.ts` are verified in CI for 100% key and `{placeholder}` parity, and backend `ErrorCode` values are localized cleanly on the client.

---

## 4. Key Subsystems

### PTY Lifecycle & Process-Group Cleanup

- Each terminal pane spawns an isolated `portable-pty` session placed in its own Unix process group (`PGID`). Closing a pane, destroying a window, or quitting the app terminates the entire process group so child compilers, watchers, and CLI subprocesses never leak.
- A streaming terminal protocol parser extracts OSC 7 (working directory updates), OSC 133 (command boundaries & exit codes), OSC 777 (notifications), and live local listening ports (such as `:3000` or `:5173`).
- Window geometry, open workspaces, and unsaved drafts persist through the Window Registry and Hot Exit snapshots for clean crash/restart recovery.

### Security Model

- **Locked-Down CSP**: Disables external scripts and frames, restricting `connect-src` to local Tauri IPC.
- **OS Keychain Credentials**: SSH passwords, key passphrases, and database passwords live in the OS Keychain; JSON files on disk store non-secret connection metadata only.
- **Two-Layer Database Guardrails**: `Prod` connections default to a locked read-only state in the UI requiring explicit unlock before mutations; `aiter-mcp` hard-blocks all `Prod` connections unconditionally and enforces read-only SQL parsing, a 10-second timeout, and a 200-row cap on authorized non-prod connections.
