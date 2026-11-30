# Aiter Development & Build Guide

> **[简体中文](../zh-CN/development.md)** | **English** · **[Back to Docs Hub](../README.md)**

Everything you need to run Aiter locally, modify Rust/TypeScript code, run the verification suite, and package native installers.

---

## 1. Prerequisites

- **Node.js**: `>= 22`
- **Package Manager**: `pnpm 9` (do not mix `npm` or `yarn` lockfiles)
- **Rust Toolchain**: `stable` (with `rustfmt` and `clippy` components installed)
- **Platform Libraries**:
  - **macOS**: macOS 12.0+ with Xcode Command Line Tools (`xcode-select --install`)
  - **Ubuntu / Debian**:
    ```sh
    sudo apt-get update
    sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev
    ```
  - **Windows**: Visual Studio C++ Build Tools and WebView2 Runtime

---

## 2. Daily Commands

```sh
# 1. Install frontend dependencies
pnpm install

# 2. Start full desktop dev mode (Vite HMR + Rust live rebuild)
pnpm tauri dev

# 3. Start Vite frontend server only (fast UI styling iteration)
pnpm dev

# 4. Auto-format and fix lint issues via Biome
pnpm lint:fix
```

---

## 3. Updating Rust → TypeScript IPC Contracts

Whenever you add or change structs or enums in `src-tauri/src/contracts/*.rs` or `src-tauri/src/error.rs`, **never edit generated TypeScript files by hand**. Run:

```sh
pnpm types:gen
```

This runs `cargo test export_bindings` (`ts-rs`) and post-processes clean TypeScript definitions and barrel exports under `src/core/contracts/generated/`.

Similarly, when adding UI copy, update both `src/core/i18n/locales/zh-CN.ts` and `en-US.ts`, then run `pnpm i18n:verify` to confirm 100% key and `{placeholder}` parity.

---

## 4. Ten-Stage Verification Pipeline (`pnpm verify`)

Before opening a pull request or packaging a build, run the single gate command used by CI:

```sh
pnpm verify
```

| Stage | What It Verifies | Script / Tool |
| :--- | :--- | :--- |
| `[1/10]` | Brand/forbidden-CLI hygiene, version SSOT, window capability ACLs & sidecar packaging | `scripts/verify-all.mjs` |
| `[2/10]` | Rust `ts-rs` contract parity against `src/core/contracts/generated/` | `pnpm types:verify` |
| `[3/10]` | `zh-CN` / `en-US` dictionary key and `{placeholder}` parity | `pnpm i18n:verify` |
| `[4/10]` | Layering boundaries, zero hardcoded colors, zero emojis/icon libraries | `pnpm arch:verify` |
| `[5/10]` | Strict TypeScript check (`strict` + `exactOptionalPropertyTypes`) | `tsc --noEmit` |
| `[6/10]` | Formatting & lint rules (zero `any`, zero unused bindings) | `biome check .` |
| `[7/10]` | Frontend unit tests & component DOM mount lifecycle tests | `vitest run` |
| `[8/10]` | Production bundle & Rollup chunk-cycle verification | `vite build` |
| `[9/10]` | Rust formatting, `clippy::pedantic` (`-D warnings`), and Cargo tests | `cargo fmt` + `clippy` + `cargo test` |
| `[10/10]` | Real-viewport WebKit E2E UI & CLI theme compatibility suite (macOS) | `playwright test` |

---

## 5. Testing Conventions

- **Frontend (`pnpm test:fe`)**: Runs on Vitest (`node` environment by default for speed; DOM lifecycle mount suites opt into `@vitest-environment happy-dom`), complemented on macOS by Playwright WebKit end-to-end tests (`e2e/`).
- **Backend (`pnpm test:be`)**: Covers PTY spawning and process-group teardown, Git staging and stashing, shell environment probing, SQL read-only/mutation guards, SSH config parsing, and session persistence.

---

## 6. Packaging & Code Signing

- **macOS App Bundle & Signed DMG**:
  ```sh
  pnpm build:app          # Builds Aiter.app + aiter-mcp, signs with local identity, and packs DMG
  pnpm build:app --no-dmg # Builds and signs Aiter.app only (skip DMG compression for local testing)
  ```
- **Cross-Platform Bundles**:
  Run `pnpm tauri build` on the target host OS to produce Windows NSIS `.exe` or Linux `.deb` / `.AppImage` bundles.
