# Aiter 架构设计

> **简体中文** | **[English](../en/architecture.md)** · **[返回文档中心](../README.md)**

本文说明 Aiter 的技术选型、前后端模块边界、类型同步机制以及进程与安全控制设计。

---

## 1. 核心架构边界

Aiter 采用 **Tauri v2 + Rust 原生后端 + React 19 前端** 架构，严格遵守两条底线：

1. **零内置 AI 与 100% 本地优先**：应用内部不包含任何大模型请求客户端、账号鉴权或遥测上报逻辑；网络通信仅发生在用户显式发起的 SSH/SFTP 连接或数据库直连会话中。
2. **终端容器与外部工具解耦**：无论是 Shell、各类编码 CLI 还是本机语言服务器（LSP），均作为标准子进程运行，通过 PTY、标准输入输出（stdio）或受令牌保护的本地控制通道通信。

<div align="center">
  <img src="../assets/architecture-overview.svg" alt="Aiter 分层架构图" width="100%" />
</div>

---

## 2. 目录与分层规则

### 前端 (`src/`)

```text
src/
├── core/            # 基础设施层：IPC 封装、自动生成契约、快捷键注册表、i18n、协议解析工具
├── design-system/   # 设计系统层：语义 CSS Token、基础 UI 原语、12 套语义 SVG 图标包
├── skins/           # 主题引擎层：13 套内置皮肤预设、终端调色板映射与背景渲染状态
└── features/        # 业务切片层：terminal / peek / sidebar / remote / database / history / settings ...
```

前端依赖方向由 `scripts/check-architecture.mjs` 在编译前强制检查：

- `@tauri-apps/*` **只允许**出现在 `src/core/ipc/` 内，业务组件只能调用类型化 IPC 封装函数，严禁直接接触底层桥接 API。
- `src/core/` 与 `src/design-system/` **严禁反向依赖** `src/features/`。
- `src/features/*` 之间跨模块调用**只允许通过对方根目录 `index.ts` 导出入口（Barrel）**引入，禁止深层路径耦合。

### Rust 后端 (`src-tauri/src/`)

```text
src-tauri/src/
├── contracts/       # 前后端共享 DTO 与枚举定义（标注 ts-rs 导出）
├── error.rs         # 统一结构化错误码 ErrorCode 与 AppError
├── commands/        # Tauri IPC 命令入口层（薄封装：参数解包、窗口路由、转调 services）
├── services/        # 纯领域服务层：PTY、FS、Git、LSP、SSH/SFTP、DB、历史快照、平台能力
└── bin/aiter_mcp.rs # 数据库只读与 Omni MCP stdio 入口
```

- `services/` 保持领域逻辑纯粹，不直接耦合前端视图细节；所有 IPC 命令统一返回 `Result<T, AppError>`，拒绝裸抛非结构化字符串错误。
- `Cargo.toml` 全局开启 `clippy::pedantic`，并将 `unsafe_code`、`unwrap_used`、`expect_used`、`panic` 设为 `deny`（仅 Unix 进程组信号回收保留最小范围的受控系统调用封装）。

---

## 3. 五大单一真源（SSOT）

为了防止多处手写同步带来的状态漂移，仓库内五类核心定义均只有一个真源：

1. **IPC 数据契约**：以 `src-tauri/src/contracts/*.rs` 与 `error.rs` 为唯一真源，通过 `ts-rs` 自动生成 `src/core/contracts/generated/*.ts`，禁止前端手写 DTO。
2. **视觉颜色与皮肤 Token**：所有颜色字面量仅允许出现在 `src/skins/presets/` 与 `src/design-system/tokens/` 中；业务组件内严禁硬编码 `#hex`、`rgb()` 或 Tailwind 原始色板类（如 `bg-slate-900`）。
3. **语义图标系统**：`SEMANTIC_ICON_IDS` 定义全应用语义图标枚举，12 套图标包在 TypeScript 编译期做穷举对齐校验；全仓禁用 Emoji 与第三方字体图标库。
4. **快捷键注册表**：`src/core/shortcuts/registry.ts` 集中管理所有 `ActionId`、焦点作用域（`FocusScope`）与 macOS / Windows 键帽映射，UI 提示直接从注册表读取。
5. **多语言词典（i18n）**：`zh-CN.ts` 与 `en-US.ts` 在 CI 中强制校验键集合与 `{placeholder}` 占位符 100% 对齐；后端 `ErrorCode` 在前端统一经本地化映射展示，不向界面裸露内部堆栈或 UUID。

---

## 4. 关键子系统设计

### PTY 生命周期与进程组清理

- 每个终端面板对应独立的 `portable-pty` 会话；在 Unix 平台为子进程建立独立进程组（PGID），面板关闭、窗口销毁或应用退出时按进程组清理整棵子进程树，避免编译器、测试守护进程或 CLI 子任务残留。
- 终端流内置轻量协议解析器，实时识别 OSC 7（当前工作目录同步）、OSC 133（Shell 命令起止边界与状态码）、OSC 777（桌面通知）以及开发服务器监听端口（如 `:3000`、`:5173`）。
- 窗口意外关闭或重启时，依托窗口注册表与 Hot Exit 快照机制恢复工作区窗口布局、目录与历史记录。

### 安全与权限控制

- **严格 CSP**：渲染进程禁用外部脚本加载与内嵌 `iframe`，收紧 `connect-src` 仅允许本地 IPC 通道。
- **凭据隔离**：SSH 密码、私钥口令与数据库连接密码交由操作系统凭据库（Keychain）托管，本地 JSON 配置仅存连接元数据。
- **数据库双重防呆**：UI 层对 `Prod` 连接默认启用写操作锁，需二次确认方可临时放行；独立的 `aiter-mcp` 进程在代码层硬性拒绝一切 `Prod` 连接请求，并对已授权的非生产连接强制只读语句校验、10 秒超时与 200 行返回上限。
