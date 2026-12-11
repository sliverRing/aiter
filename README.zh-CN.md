<div align="center">

<img src="./docs/assets/hero-banner.svg" alt="Aiter — 多屏 CLI 终端工作台" width="100%" />

<br />

**[官网与安装包下载 (aiter.3c3it.com)](https://aiter.3c3it.com/)** · **[简体中文](./README.zh-CN.md)** · **[English](./README.md)** · **[完整文档目录](./docs/README.md)**

[![Download](https://img.shields.io/badge/Download-aiter.3c3it.com-38bdf8?style=flat-square)](https://aiter.3c3it.com/)
[![Stack](https://img.shields.io/badge/Core-Tauri_v2_%2B_Rust-f97316?style=flat-square)](./src-tauri)
[![UI](https://img.shields.io/badge/UI-React_19_%2B_xterm_WebGL-61dafb?style=flat-square)](./src)
[![Privacy](https://img.shields.io/badge/AI_SDK-Zero_Built--in-10b981?style=flat-square)](#核心取舍)
[![License](https://img.shields.io/badge/License-Source--Available-a855f7?style=flat-square)](./LICENSE)

</div>

---

## Aiter 是什么

当你同时开着 3 个命令行 AI 工具（比如 Claude Code、Codex CLI、OpenCode）、2 个本地服务进程、1 条远程 SSH 会话，外加顺手查几张开发库表时，传统终端只给你黑框，重型 IDE 又塞满你不需要的插件和内置账号体系。

**Aiter** 是一个用 **Rust + Tauri v2** 写的桌面多屏 CLI 工作台。它把**分屏终端、代码速览与 Git 暂存、SSH/SFTP、数据库面板**收进同一个轻量窗口里，专为重度命令行工作流打造。

### 核心取舍

- **不内置大模型、不绑账号、零遥测**：Aiter 不接任何云端 API Key，不卖 Token，也不做套壳聊天框。你在终端里装了什么 CLI 就跑什么 CLI，所有配置和历史 100% 留在你本机。
- **终端优先，看改代码不切窗**：点击文件树、报错路径或执行 `aiter ctl peek src/main.rs:42`，直接在玻璃速览面板（CodeMirror 6）打开代码或 Git Diff，选中行号一键按当前 CLI 格式塞回终端。
- **原生轻量与进程干净**：基于 `portable-pty` 与独立进程组（PGID）管理生命周期，关标签、关窗口不留僵尸子进程；WebGL 渲染终端输出，长日志不卡顿。

---

## 功能速览

| 模块 | 你能直接用它干什么 |
| :--- | :--- |
| **多屏 CLI 终端** | 自由横向/纵向分屏、面板单屏放大（`Cmd+Shift+Enter`）、多行草稿箱（`Cmd+E`，支持单面板或当前标签全部分屏广播投递）、剪贴板截图直接粘贴进 CLI、OSC 133 命令块跳转与任务等待提醒。 |
| **CLI 预设与会话续接** | 开箱支持 **Claude Code**、**Codex CLI**、**Antigravity CLI**、**OpenCode** 四大 CLI 预设与本机历史会话扫描（另含系统默认 Shell 与自定义 CLI 预设），支持文件/行号注入模板、一键精准续接、星标永久归档与跨 CLI 交接。 |
| **Glass 代码工作面 & Git** | 四栏侧边栏（文件树 / Git 变更 / 全仓搜索 / 数据库）、模糊搜文件（`Cmd+P`）、按需唤醒本机 LSP、外部绝对路径文件只读速览、音视频流式预览、文件/块级 Git Stage、分支与 Worktree 切换。 |
| **Omni 全域协同与 Agent 总线** | 为终端内 AI CLI 自动挂载受控 `aiter-mcp`（支持工作台快照、分屏与标签编排、无头 LSP 诊断跳转、Worktree 隔离合并）、多智能体任务看板/文件写租约/共享上下文，以及原生 L2 审批条与多文件评审栏。 |
| **SSH 工作台与 SFTP** | 独立 **SSH 远程工作台**窗口（左侧资产与跟随目录 SFTP 树 + 右侧多屏终端）与项目级按需关联（`Cmd+Shift+S`），支持四角色自动识别（`server` / `bastion` / `sftp-only` / `git-identity` 自动降噪）、系统钥匙串凭据隔离、`PROD` 远端文件默认只读锁、本地端口转发隧道与 Docker 容器直连。 |
| **数据库工作台** | 支持独立数据库工作台窗口与项目侧边栏面板（`Cmd+Opt+B`），原生直连 **PostgreSQL、MySQL、SQLite、Redis**（另支持按需扩展 DuckDB、ClickHouse、MongoDB、SQL Server），支持 `.env` / `docker-compose.yml` 自动发现、可视化表结构设计与 ER 图、SQL 变更预览、生产写锁保护及 `aiter-mcp` 数据库与 Omni 工作台工具集。 |
| **13 套皮肤 × 12 套图标包** | 内置 `Obsidian Pro`、`Obsidian Day`、`Ceramic Studio`、`Titanium Field`、`Nordic Frost`、`Botanical Moss`、`Rosé Dusk`、`Carta E-Ink`、`Warm Paper`、`Famicom Arcade`、`Retro Pixel`、`Cyber Neon`、`CRT Hacker`；支持 macOS 原生毛玻璃、实底降级与自定义图片/视频背景。 |
| **Peer Link 局域网互联（KVM 与 Beam）** | 基于 mTLS QUIC 自动发现同一局域网或 Tailscale/ZeroTier 虚拟组网中的 macOS、Windows、Linux 设备，鼠标滑出屏幕边缘即可跨机键鼠控制（KVM），并支持跨机剪贴板同步与文件直传（Beam）。 |
| **系统级随手呼出** | 全局热键下拉式 **Quick Terminal**、菜单栏托盘、Windows 10/11 开箱内置 **PortableGit / Git Bash** 运行时、Finder 右键“在 Aiter 中打开”以及命令行工具 `aiter`。 |

---

## 下载与安装

> [!WARNING]
> **0.x 预览版演进声明（Breaking Changes Notice）**：当前处于 `0.x` 公开预览阶段，后续每次预览版更新**均可能包含破坏性变更**（`1.0` 正式版发布前不编写历史版本数据迁移逻辑，不承诺旧版配置、快捷键或本地历史元数据的跨版本向后兼容）。

直接前往官网下载对应系统的最新安装包（支持 macOS Apple Silicon / Intel、Windows 10/11 x64（内置 PortableGit / Git Bash 运行时）、Linux AppImage/Deb）：

👉 **[https://aiter.3c3it.com/](https://aiter.3c3it.com/)**

装好后在「设置 → 通用」一键安装 `aiter` 命令行启动器，即可在任意终端调起并联动当前窗口：

```sh
aiter .                              # 在 Aiter 打开当前项目目录
aiter --scratch                      # 打开一个不绑定项目的临时终端窗口
aiter ssh prod-web                   # 直接打开并连接已保存的 SSH 主机
aiter ctl peek src/lib.rs:120        # 在当前窗口打开指定文件并跳到第 120 行
aiter ctl diff src/lib.rs            # 在当前窗口直接展开该文件的 Git Diff
aiter ctl split --preset claude      # 分屏并直接拉起指定 CLI 预设
aiter ctl notify "构建完成"           # 从耗时脚本向 Aiter 发送完成通知
```

---

## 高频快捷键

| 操作 | macOS | Windows / Linux |
| :--- | :--- | :--- |
| 命令面板 / 快速打开文件 | `Cmd + K` / `Cmd + P` | `Ctrl + Shift + P` / `Ctrl + Shift + Q` |
| 全项目内容搜索 | `Cmd + Shift + F` | `Ctrl + Alt + F` |
| 新建标签 / 恢复刚关的标签 | `Cmd + T` / `Cmd + Shift + T` | `Ctrl + Shift + T` / `Ctrl + Alt + Shift + T` |
| 向右分屏 / 向下分屏 | `Cmd + D` / `Cmd + Shift + D` | `Ctrl + Shift + D` / `Ctrl + Alt + D` |
| 当前分屏放大 / 还原 | `Cmd + Shift + Enter` | `Ctrl + Shift + Enter` |
| 打开多行草稿箱 / 发送草稿 | `Cmd + E` / `Cmd + Enter` | `Ctrl + Shift + E` / `Ctrl + Enter` |
| 代码选中行号引用发往终端 | `Cmd + L` | `Ctrl + L` |
| 代码选中片段发往终端 | `Cmd + Shift + L` | `Ctrl + Shift + L` |
| SSH 管理 / 数据库工作台 / 历史中心 | `Cmd + Shift + S` / `Cmd + Opt + B` / `Cmd + Shift + H` | `Ctrl + Shift + S` / `Ctrl + Alt + B` / `Ctrl + Shift + H` |
| 快捷键速查表 / 设置 | `Cmd + /` / `Cmd + ,` | `Ctrl + Shift + /` / `Ctrl + ,` |
| 切换皮肤 / 切换毛玻璃 / 切换中英文 | `Cmd + Opt + T` / `Cmd + Opt + G` / `Cmd + Opt + L` | `Ctrl + Alt + T` / `Ctrl + Alt + G` / `Ctrl + Alt + L` |

---

## 架构一图流

<div align="center">
  <img src="./docs/assets/architecture-overview.svg" alt="Aiter Architecture Overview" width="100%" />
</div>

---

## 从源码构建

环境要求：**Node.js >= 22**、**pnpm 9**、**Rust stable**（macOS >= 12.0；Linux 需安装 `webkit2gtk-4.1` 相关开发库）。

```sh
pnpm install            # 安装前端依赖
pnpm tauri dev          # 启动本地开发窗口（前端热更新 + Rust 自动重编）
pnpm verify             # 跑完 10 道全量质量门禁（契约对齐 / 架构边界 / 类型 / 单测 / Clippy / E2E）
pnpm build:app          # 构建并签名打包本机安装包
```

---

## 文档导航 (`docs/`)

所有文档均提供中英双语版本，详见 **[文档中心](./docs/README.md)**：

- **使用指南**：[简体中文](./docs/zh-CN/user-guide.md) · [English](./docs/en/user-guide.md) — 日常工作流、CLI 联动、SSH 远程工作台与项目隔离、数据库安全锁与 `aiter-mcp` 配置。
- **架构设计**：[简体中文](./docs/zh-CN/architecture.md) · [English](./docs/en/architecture.md) — 前后端分层边界、五大单一真源（SSOT）、PTY 进程回收与安全模型。
- **视觉与皮肤系统**：[简体中文](./docs/zh-CN/design-system.md) · [English](./docs/en/design-system.md) — 13 套皮肤与语义 Token 体系、12 套编译期校验 SVG 图标包、毛玻璃与实底规范。
- **本地开发与构建**：[简体中文](./docs/zh-CN/development.md) · [English](./docs/en/development.md) — 契约生成（`ts-rs`）、10 道自动化门禁（`pnpm verify`）、测试规范与打包流程。

---

## 开源许可协议（Source-Available）

本项目采用 **[Aiter Source-Available License](./LICENSE)** 发布：

- **免费使用与修改**：任何个人、开发团队或企业均可**免费下载、安装、日常使用及在内部修改源代码**。
- **禁止二次分发**：未经著作权人书面商业授权，**严禁向第三方二次分发**（包括但不限于重打包发布、改名换皮、预装售卖或作为对外托管服务提供）。如需二次分发或商业合作授权，请联系维护团队。
