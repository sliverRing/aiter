# Aiter 使用指南

> **简体中文** | **[English](../en/user-guide.md)** · **[返回文档中心](../README.md)** · **[官网下载](https://aiter.3c3it.com/)**

本文整理 Aiter 日常高频功能的上手用法，不讲概念，直接给操作路径与命令。

---

## 1. 安装与系统入口

1. 前往 **[https://aiter.3c3it.com/](https://aiter.3c3it.com/)** 下载对应系统安装包（macOS `.dmg`、Windows `.exe`、Linux `.AppImage` / `.deb`）。
2. 打开 `设置 (Cmd+, / Ctrl+,) → 通用`，可按需开启三个系统入口：
   - **安装 `aiter` 命令行工具**：自动注册到 `/opt/homebrew/bin`、`/usr/local/bin` 或 `~/.local/bin`。
   - **全局下拉终端（Quick Terminal）**：绑定全局热键，在任意桌面空间一键滑出临时终端，也可一键升级为独立工作窗口。
   - **Finder 快速操作（macOS）**：右键任意文件夹直接选择 `Open in Aiter`。

### `aiter` 命令行速查

```sh
aiter                                # 唤起 Aiter 主窗口
aiter ~/projects/my-app              # 在项目窗口中打开指定目录
aiter --scratch                      # 打开不绑定目录的临时终端窗口
aiter ssh                            # 打开独立 SSH 远程工作台窗口
aiter ssh my-server                  # 在 SSH 远程工作台中直连指定主机
aiter ctl peek src/main.rs:88        # 在当前窗口右侧速览面板打开文件并定位到 88 行
aiter ctl diff src/main.rs           # 在速览面板直接查看该文件的 Git Diff
aiter ctl split --direction vertical --preset claude --worktree feat/auth
                                     # 基于新 Git Worktree 纵向分屏并启动 Claude Code
aiter ctl status                     # 查看当前窗口与面板连接状态
aiter ctl notify --title "CI" "通过"  # 向 Aiter 发送任务完成通知
```

---

## 2. 多屏终端与 CLI 预设

### 分屏、标签与多面板投递

- **分屏与速查**：`Cmd+D` 向右分屏，`Cmd+Shift+D` 向下分屏，拖拽分割线调整比例，`Cmd+Shift+Enter` 将当前面板临时放大占满工作区（再按一次还原），按 `Cmd+/`（`Ctrl+Shift+/`）随时呼出场景感知快捷键速查表。
- **多行草稿箱与广播投递（`Cmd+E`）**：写长 Prompt 或复杂多行 Shell 命令时不怕误按回车直接发出；可选择投递到**当前焦点分屏**或**当前标签内所有运行中的分屏**，写完按 `Cmd+Enter` 一次性发出，历史草稿可在 `历史中心 (Cmd+Shift+H)` 找回。
- **截图直贴**：系统剪贴板里有截图时，直接在终端粘贴即可自动落盘临时图片并按当前 CLI 支持的引用格式填入路径。

### CLI 预设与历史会话续接

新建面板时可直接选择内置预设：**Claude Code**、**Codex CLI**、**Antigravity CLI**、**OpenCode** 或 **Default Shell**，也可以在设置中添加自定义 CLI：

- 每个预设可单独配置启动参数、文件引用模板（如 `@{{relPath}}`）、行号区间模板（如 `@{{relPath}}:{{startLine}}-{{endLine}}`）以及换行转义序列。
- 打开 `历史中心 (Cmd+Shift+H)`，Aiter 会只读扫描本机 **Claude Code、Codex CLI、OpenCode 与 Antigravity** 的历史对话记录，支持一键续接、只读回看、星标归档或跨项目新窗口恢复。

---

## 3. Glass 代码工作面与 Git

### 看代码与发引用

- 左侧边栏（`Cmd+B`）提供 **文件树、Git 变更、全仓搜索（`Cmd+Shift+F`）与数据库（`Cmd+Opt+B`）** 四大视图；`Cmd+P` 按文件名模糊跳转。
- 打开文件后，Glass 面板支持停靠在左侧、右侧、底部、悬浮，或拆出为独立副屏窗口（按 `Opt+Z` / `Alt+Z` 切换自动换行）。也支持在终端中点击外部绝对路径只读速览本机代码或日志，以及使用内置 `aiter-media://` 流式播放器预览常见音视频文件。若本机已安装对应语言服务器（`typescript-language-server`、`rust-analyzer`、`pyright`、`gopls`、`clangd` 等），会按需挂载诊断与跳转能力，空闲超时自动回收。
- 分离窗口会一起移动整组标签。若其中有只读外部文件、历史版本或远程文件，请先关闭这些标签。目标窗口确认接收后，原窗口才移除标签。
- 在编辑器中选中几行代码：
  - 按 `Cmd+L`（`Ctrl+L`）：把 `@path/to/file:10-25` 发进当前焦点终端。
  - 按 `Cmd+Shift+L`（`Ctrl+Shift+L`）：把选中的代码片段内容发进当前终端（也可通过悬浮胶囊定向发往任意分屏或全部 CLI 分屏）。

### Git 日常操作

- 支持文件级 Stage / Unstage、Diff 视图内单块（Hunk）暂存或丢弃、提交、同步、Stash 管理、分支切换及分屏级 Git Worktree 隔离。

---

## 4. SSH 远程工作台、项目隔离与容器

Aiter 将集中式运维工作台与本地项目远程连接拆分为互不干扰的双工作模式：

- **独立 SSH 远程工作台**：从欢迎页、菜单栏或 `aiter ssh [host]` 打开独立工作台窗口。左侧集成分环境资产树、随终端 `cd`（OSC 7）自动跟随的同窗 SFTP 目录树、本地端口转发隧道与本机 Docker 容器；右侧支持多 Tab 与分屏终端协同。
- **本地项目按需关联（`Cmd+Shift+S`）**：在项目窗口内按 `Cmd+Shift+S`（`Ctrl+Shift+S`）仅展示当前项目已关联的部署主机，并自动从 `.git/config`、`.env.deploy` / `.env.production` 与 `ansible/hosts` 发现候选服务器，一键关联后才出现在本项目的终端启动器与 `Cmd+P`（`ssh:`）中。
- **四角色自动识别与降噪**：解析 `~/.ssh/config`（含 `Include` 与多跳 `ProxyJump`）时自动区分 `server`（业务机）、`bastion`（跳板机）、`sftp-only`（纯文件传输）与 `git-identity`（GitHub / GitLab 等代码托管别名），彻底屏蔽 Git 身份别名混入终端列表。
- **钥匙串凭据与 `PROD` 默认只读锁**：SSH 密码与私钥口令存入系统原生钥匙串；双通道 SFTP 兼容受限 `internal-sftp` 主机，且标记为 `PROD` 的远端文件在 Glass 面板打开时默认锁定只读，需显式解锁才允许写回。

---

## 5. 数据库工作台与 `aiter-mcp` 全域协同

可从欢迎页直接进入**独立数据库工作台窗口**，或在项目窗口按 `Cmd+Opt+B`（`Ctrl+Alt+B`）切换到数据库侧栏：

- **支持引擎**：内置直连 **PostgreSQL、MySQL、SQLite、Redis**；另支持通过本地驱动扩展 **DuckDB、ClickHouse、MongoDB、SQL Server**。
- **自动发现连接**：打开项目后自动扫描 `.env`、`docker-compose.yml` 及项目内 `.sqlite` / `.db` 文件，省去手填连接串；也支持直接粘贴数据库 URI 解析或经由 SSH 隧道连接。
- **数据浏览与改写预览**：表结构查看、分页筛选、单元格编辑前先生成待执行 SQL 预览（`Preview Mutations`），确认无误后再提交；支持 SQL / CSV / JSONL 导入导出与库表结构对比（Schema Diff）。
- **生产库写锁保护**：标记为 `Prod`（生产）的连接默认锁定写操作，执行变更语句前必须显式临时解锁，防止手滑误删改线上数据。
- **只读 `aiter-mcp` 数据库与 Omni 全域工作台工具集**：内置独立的 `aiter-mcp`（stdio 协议），数据库方面仅对**显式勾选允许且非 `Prod` 环境**的连接开放表结构查询、`EXPLAIN` 与最多 200 行 / 10 秒超时的只读查询（生产库在协议层硬拦截）。Omni 工作台工具集（`omni_*`）同时为终端内的 AI CLI 提供工作区快照、分屏与标签编排、无头 LSP 检查、Git Worktree 隔离合并、多智能体任务看板/文件写租约/共享上下文，以及内置 L2 人工审批条与底部多文件评审栏。
- **桌面协作**　Aiter 通过 MCP 引导 CLI 在需要你决定时用 `omni_ui_ask`，审阅改动用 `omni_ui_review`，报告进度用 `omni_ui_notify`，交付文件用 `omni_glass_control`。是否主动调用取决于 CLI 和模型。登录、密钥和系统授权仍在原界面完成。OpenCode 自动挂载时使用独立服务以隔离各窗格，显式指定服务器时保留原配置。
- **回答 CLI 提问**　用 Shift+Enter 换行，Enter 提交。确认卡里的“仅回复”只发意见，明确同意才批准。取消不会发送草稿。切换标签或暂时发送失败时，草稿在本次请求有效期内保留。
- **添加材料**　在本地提问卡中选择文件、拖入项目文件或粘贴截图。点图片名预览，项目文件可指定行号。提交时只向调用方返回项目相对路径或本机绝对路径。外部文件保留原位置，截图保存在临时目录，超过 24 小时后可被清理。卡片不会自动上传文件，读取权限取决于 CLI 的运行环境。
- 数据库面板生成的 `--workbench` 或 `--project-root <项目绝对路径>` 配置仅提供 4 个数据库工具。终端以 `--omni` 启动时，只有同时传入本地项目根才会列出该项目的数据库工具。无参数启动与不含项目根的全局注册仅提供 Omni 工具和资源。

---

## 6. Peer Link 局域网互联与 Windows 开箱运行时

### 跨机键鼠 KVM 与剪贴板 Beam

- **零配置发现与 mTLS 配对**：在两台机器打开 Peer Link（标题栏入口）并启用互联，支持同一局域网多播与 Tailscale / ZeroTier 虚拟组网，提供 PIN 码与 SAS 指纹双向校验。
- **边缘穿越与控制设置**：在设备拓扑中拖拽摆放相邻屏幕边缘，鼠标滑过边界即可控制另一台 macOS 或 Windows 设备的键盘与鼠标（支持双指平滑滚轮与左右独立修饰键）。紧急归还光标可使用 `Ctrl+Opt+Cmd+Esc`（macOS）或 `Ctrl+Alt+Shift+Esc`（Windows）。在新增的「控制设置」标签页可配置防误触角落（防止角落误触切出本机）、边缘停顿时间、高延迟兼容、滚轮方向与灵敏度、自动剪贴板与无损截图同步、本屏光标锁定，以及 macOS 辅助功能与输入监控权限检查。
- **自动同步**：两台设备都开启剪贴板同步后，跨屏成功才会传送内容。同步截图还需两端都允许图片。
- **手动发送**：关闭自动同步后，仍可在设备列表中发送剪贴板内容或拖放文件。大文件支持断点续传，接收端在保存前校验文件内容。
- **Windows 锁屏与授权**　当前版本在已登录的交互桌面运行。锁屏或切入 UAC 安全桌面时，Aiter 会暂停跨屏输入并交还控制权。回到普通桌面后可重新移入，无需重新配对。首次登录、解锁、在安全桌面确认授权及操作更高权限的窗口均不在当前控制范围内。
- **Windows 防火墙**　安装器未能添加规则时，设备互联页会在未连接时提示。请核对当前网络下 Aiter 的入站 UDP 规则，发现端口为 47500，连接默认使用 47501，端口占用时以界面显示为准。

### Windows 10/11 内置 PortableGit / Git Bash

- Windows NSIS 安装包内置经过 SHA-256 校验的 **PortableGit / Git Bash** 运行时。首次安装或启动时后台静默解压至本机 `%LOCALAPPDATA%\Aiter\runtime`，即使未提前安装 Git 也可直接使用终端交互 Shell、Git 状态探测与 `CLAUDE_CODE_GIT_BASH_PATH` 自动注入。
- 若本机此前已自行安装 Git for Windows 或配置了自定义的 `AITER_WINDOWS_SHELL`，Aiter 会优先尊重用户本机环境，不覆盖个人 Git 与环境变量配置。
