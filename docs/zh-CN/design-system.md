# Aiter 视觉与皮肤系统

> **简体中文** | **[English](../en/design-system.md)** · **[返回文档中心](../README.md)**

Aiter 的界面没有使用通用组件库套壳，而是围绕**长时间盯屏不刺眼、不同审美风格彻底换骨、毛玻璃与纯实底自由切换**构建了独立的 Token 与图标体系。

---

## 1. 十三套内置皮肤（12 大主题家族）

按 `Cmd+Opt+T`（`Ctrl+Alt+T`）可随时实时切换皮肤，无需重启窗口，终端 ANSI 16 色与 CodeMirror 编辑器语法高亮会同步跟随切换：

| 皮肤 ID | 名称 | 色调模式 | 风格定位与适用场景 |
| :--- | :--- | :--- | :--- |
| `obsidian-pro` | **Obsidian Pro** | 暗色 | 默认主力深空黑曜石主题，高对比冷青点缀，适合长时间编码与分屏盯日志。 |
| `obsidian-day` | **Obsidian Day** | 亮色 | Obsidian 家族日间变体，低眩光冷灰白底，适合强光环境与白天办公。 |
| `titanium-field` | **Titanium Field** | 暖暗色 | 阳极氧化钨钢暖黑与茶色烟熏玻璃，搭配工业信号橙与暖黄铜琥珀，零蓝光深夜主力深色。 |
| `ceramic-studio` | **Ceramic Studio** | 亮色 | 哑光白瓷与拉丝铝质感基底，搭配博朗钴蓝与工业信号橙点缀，明亮通透的日间主力浅色。 |
| `nordic-frost` | **Nordic Frost** | 暗色 | 极地页岩雾蓝灰中低对比基底，搭配极光冰青折射边，适合与亮色网页并排长时工作。 |
| `botanical-moss` | **Botanical Moss** | 暗色 | 深林松针墨绿与鼠尾草嫩绿、赤陶暖杏点缀，低饱和自然护眼深色。 |
| `rose-dusk` | **Rosé Dusk** | 暗色 | 暗房天鹅绒烟紫灰与枯玫瑰粉金，柔和微醺高辨识度夜色。 |
| `carta-eink` | **Carta E-Ink** | 亮色 | 零频闪高锐度电子墨水灰白与碳素浓墨、朱砂印泥红，适合窗边强光与雾面外接屏。 |
| `warm-paper` | **Warm Paper** | 亮色 | 暖色纸张阅读质感，搭配衬线体 `Newsreader`，长时间看文档与代码不累眼。 |
| `famicom-arcade` | **Famicom Arcade** | 亮/暖调 | 经典红白机与街机塑料质感，硬朗边框与高辨识度按键层次。 |
| `retro-pixel` | **Retro Pixel** | 暗色 | 8-bit 像素终端风格，搭配 `Silkscreen` 像素字体与锐利边缘渲染。 |
| `cyber-neon` | **Cyber Neon** | 暗色 | 赛博霓虹高饱和电光青/品红对比，搭配几何科技感字体 `Oxanium`。 |
| `crt-hacker` | **CRT Hacker** | 暗色 | 复古荧光绿/琥珀色显像管质感，搭配 `Share Tech Mono` 等宽字体。 |

---

## 2. 语义 Token 与零硬编码色值约束

为了保证 13 套皮肤在所有弹窗、表格、Diff 视图与终端分屏中不出现“漏色”或看不清字的死角：

- **统一走 CSS 语义变量**：所有业务组件与基础原语只消费 `src/design-system/tokens/` 暴露的语义变量（背景层级、边框强弱、正文主次对比度、状态语义色等），皮肤特有的质感细节统一收敛在 `@layer skins` 中。
- **全皮肤 CLI 感知对比度守卫**：终端画布内置 `minimumContrastRatio` 感知对比度护栏，并按亮/暗色极性向 PTY 注入 `COLORFGBG` 与对应 CLI 主题环境变量，确保 Claude Code、Codex、Aider、OpenCode 等工具在日间纸感与深空暗色皮肤下均清晰可读。
- **构建门禁强校验**：`pnpm arch:verify` 会在每次提交和 CI 时扫描整个 `src/`，一旦业务组件中出现 `#hex`、`rgb()`、`hsl()`、`oklch()` 或 `bg-slate-900` 这类绕过主题层的硬编码颜色，直接阻断构建。

---

## 3. 毛玻璃（Vibrancy）、实底降级与自定义背景

- **原生毛玻璃模式**：在 macOS 上结合系统级 `window-vibrancy` 与半透明分层面板，呈现通透的桌面景深效果。
- **一键实底模式（`Cmd+Opt+G` / `Ctrl+Alt+G`）**：当底层桌面壁纸过于花哨影响阅读，或你偏好纯粹利落的实色背景时，一键切到 `data-glass="off"`，所有悬浮层、侧边栏和终端底色立即切换为不透明高可读实底。
- **自定义图片 / 视频背景**：支持导入本地图片或循环视频作为工作台背景舞台，提供填充模式、不透明度、模糊度与覆盖范围调节，媒体文件大小与格式由后端安全校验后加载。

---

## 4. 十二套语义 SVG 图标包

不同皮肤如果共用同一套圆角线性图标会显得违和。Aiter 内置了 **12 套与皮肤气质一一对应的手绘级 SVG 图标包**（`obsidian-pro`、`titanium-field`、`ceramic-studio`、`nordic-frost`、`botanical-moss`、`rose-dusk`、`carta-eink`、`famicom-arcade`、`retro-pixel`、`cyber-neon`、`crt-hacker`、`warm-paper`）：

- 全应用共定义 **73 个语义图标 ID**（覆盖工作区导航、文件类型、Git 动作、分屏停靠、CLI 品牌徽章、数据库与远程状态）。
- `IconPack` 类型采用 `Record<SemanticIconId, SvgIconComponent>` 约束，新增任何一个图标 ID 时，12 套图标包必须全部补齐对应画风实现，否则 `tsc --noEmit` 编译直接报错。
- 像素风皮肤自动启用 `shapeRendering="crispEdges"` 保持边缘锐利，现代皮肤使用 `geometricPrecision` 保持抗锯齿顺滑。
- 源码中全面禁止使用系统 Emoji 或 `lucide-react` 等第三方图标库，确保在 macOS、Windows、Linux 上的视觉一致性。
