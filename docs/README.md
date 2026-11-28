# Aiter Documentation / Aiter 文档中心

> **[Download Aiter / 官网下载 (aiter.3c3it.com)](https://aiter.3c3it.com/)** · **[English README](../README.md)** · **[中文 README](../README.zh-CN.md)**

All technical and user documentation in `docs/` is maintained in **English** and **简体中文**.
本目录下的所有使用、架构、视觉系统与本地开发文档均提供**中英双语**版本。

---

## Directory Layout / 目录结构

```text
docs/
├── README.md                  # Bilingual index / 中英双语文档导航
├── assets/
│   ├── hero-banner.svg        # Project hero illustration / 顶部主视觉矢量图
│   └── architecture-overview.svg  # Layered architecture diagram / 分层架构图
├── zh-CN/                     # 简体中文文档
│   ├── user-guide.md          # 使用指南（终端、代码速览、Git、SSH/SFTP、数据库、快捷键）
│   ├── architecture.md        # 架构设计（前后端分层、五大 SSOT、PTY 生命周期、安全边界）
│   ├── design-system.md       # 视觉与皮肤系统（12 套皮肤、11 套 SVG 图标包、毛玻璃与实底规范）
│   └── development.md         # 本地开发与构建（环境准备、契约生成、10 项门禁、打包签名）
└── en/                        # English Documentation
    ├── user-guide.md          # User Guide (Terminal, Peek, Git, SSH/SFTP, Database, Shortcuts)
    ├── architecture.md        # Architecture (Layering, 5 SSOTs, PTY Lifecycle, Security)
    ├── design-system.md       # Design & Skin System (12 Skins, 11 SVG Packs, Vibrancy & Tokens)
    └── development.md         # Development & Build (Setup, Contract Gen, 10 Gates, Packaging)
```

---

## Quick Navigation / 快速阅读入口

| Topic / 主题 | 简体中文 | English | Summary / 内容概要 |
| :--- | :--- | :--- | :--- |
| **User Guide / 使用指南** | [阅读中文](./zh-CN/user-guide.md) | [Read in English](./en/user-guide.md) | 安装与 `aiter` CLI、分屏与预设、代码速览与 Git 检查点、SSH 远程工作台与项目隔离、数据库工作台与 `aiter-mcp`。 |
| **Architecture / 架构设计** | [阅读中文](./zh-CN/architecture.md) | [Read in English](./en/architecture.md) | 零内置 AI 本地优先原则、React 19 与 Rust 服务分层、五大唯一真源（SSOT）、进程回收与安全模型。 |
| **Design System / 视觉与皮肤** | [阅读中文](./zh-CN/design-system.md) | [Read in English](./en/design-system.md) | 12 套内置主题皮肤、11 套编译期穷举 SVG 图标包、macOS 毛玻璃与实底降级、自定义多媒体背景。 |
| **Development / 开发与构建** | [阅读中文](./zh-CN/development.md) | [Read in English](./en/development.md) | 本地启动、Rust → TS 契约同步（`pnpm types:gen`）、`pnpm verify` 十道门禁、单元/E2E 测试与安装包签名。 |
