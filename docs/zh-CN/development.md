# Aiter 本地开发与构建指南

> **简体中文** | **[English](../en/development.md)** · **[返回文档中心](../README.md)**

本文面向在本地阅读源码、二次定制开发或打包桌面安装包的开发者。

---

## 1. 开发环境准备

- **Node.js**：`>= 22`
- **包管理器**：固定使用 `pnpm 9`（请勿混用 `npm` 或 `yarn`）
- **Rust 工具链**：`stable`（含 `rustfmt` 与 `clippy` 组件）
- **系统依赖**：
  - **macOS**：macOS 12.0+ 及 Xcode Command Line Tools（`xcode-select --install`）
  - **Ubuntu / Debian**：
    ```sh
    sudo apt-get update
    sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev
    ```
  - **Windows**：Visual Studio C++ Build Tools 与 WebView2 Runtime

---

## 2. 常用开发命令

```sh
# 1. 安装依赖
pnpm install

# 2. 启动桌面开发模式（前端 Vite HMR + Rust 自动编译热重启）
pnpm tauri dev

# 3. 仅启动前端开发服（用于纯样式快速联调）
pnpm dev

# 4. 代码格式化与静态检查自动修复
pnpm lint:fix
```

---

## 3. 修改前后端 IPC 契约流程

当你在 `src-tauri/src/contracts/*.rs` 或 `src-tauri/src/error.rs` 中新增或修改了结构体/枚举后，**不要手动去改前端的生成文件**，直接运行：

```sh
pnpm types:gen
```

该命令会调用 `cargo test export_bindings` 通过 `ts-rs` 导出最新类型定义，并由 `scripts/gen-contracts.mjs` 自动整理生成 `src/core/contracts/generated/` 下的 TypeScript 类型与导出索引。

同样地，新增界面文案时需同步更新 `src/core/i18n/locales/zh-CN.ts` 与 `en-US.ts`，并运行 `pnpm i18n:verify` 确认双语键和占位符完全一致。

---

## 4. 十道自动化质量门禁 (`pnpm verify`)

提交代码或打包前，运行一条命令即可执行全仓 10 道检查（与 GitHub Actions CI 完全一致）：

```sh
pnpm verify
```

| 阶段 | 检查内容 | 对应脚本 / 工具 |
| :--- | :--- | :--- |
| `[1/10]` | 品牌标识与禁用集成项纯净度、版本号 SSOT、窗口 Capabilities 与 Sidecar 静态守卫 | `scripts/verify-all.mjs` |
| `[2/10]` | Rust `ts-rs` 导出契约与前端生成文件一致性比对 | `pnpm types:verify` |
| `[3/10]` | 中英文词典 Key 与 `{placeholder}` 100% 对齐校验 | `pnpm i18n:verify` |
| `[4/10]` | 架构分层边界、零硬编码颜色、零 Emoji / 外部图标库校验 | `pnpm arch:verify` |
| `[5/10]` | TypeScript 严格模式类型检查（`strict` + `exactOptionalPropertyTypes`） | `tsc --noEmit` |
| `[6/10]` | 前端代码规范与格式检查（零 `any`、零未使用变量） | `biome check .` |
| `[7/10]` | 前端单元测试与关键视图生命周期挂载测试 | `vitest run` |
| `[8/10]` | 前端生产构建与 Rollup 分包循环依赖检查 | `vite build` |
| `[9/10]` | Rust 格式检查、Clippy Pedantic 零警告与后端全量单测 | `cargo fmt` + `clippy` + `cargo test` |
| `[10/10]` | 真实视口 WebKit E2E 界面与全皮肤 CLI 兼容性测试（macOS） | `playwright test` |

---

## 5. 测试编写约定

- **前端测试（Vitest）**：执行 `pnpm test:fe`。默认运行在轻量高速的 `node` 环境，涉及组件 DOM 挂载生命周期验证的测试文件可声明 `@vitest-environment happy-dom`；macOS 下另含基于 Playwright WebKit 的端到端视觉与交互回归套件（`e2e/`）。
- **后端测试（Cargo Test）**：执行 `pnpm test:be`。覆盖 PTY 读写与清理、Git 暂存与储藏、环境变量探测、SQL 安全重写与只读拦截、SSH 配置解析及历史快照持久化。

---

## 6. 桌面端打包与签名

- **macOS 构建与签名 DMG**：
  ```sh
  pnpm build:app          # 编译 Aiter.app + aiter-mcp，自动探测本机证书完成签名并生成 DMG
  pnpm build:app --no-dmg # 仅构建并签名 Aiter.app（跳过 DMG 压制，适合本地快速真机验证）
  ```
- **跨平台标准构建**：
  可执行 `pnpm tauri build` 按当前宿主机生成对应平台的安装包（Windows NSIS `.exe`、Linux `.deb` / `.AppImage`）。
