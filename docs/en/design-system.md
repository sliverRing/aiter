# Aiter Design & Skin System

> **[简体中文](../zh-CN/design-system.md)** | **English** · **[Back to Docs Hub](../README.md)**

Rather than wrapping a generic UI component kit, Aiter uses a custom semantic token and icon architecture built for **long terminal sessions, distinct visual personalities, and instant switching between translucent glass and opaque solid surfaces**.

---

## 1. Thirteen Built-in Skins (12 Theme Families)

Press `Cmd+Opt+T` (`Ctrl+Alt+T`) to switch skins live without restarting the window. Terminal 16-color ANSI palettes and CodeMirror syntax highlighting update in lockstep:

| Skin ID | Name | Polarity | Visual Character & Best Use Case |
| :--- | :--- | :--- | :--- |
| `obsidian-pro` | **Obsidian Pro** | Dark | Default deep-obsidian workspace with crisp cyan accents, tuned for long coding and log-tailing sessions. |
| `obsidian-day` | **Obsidian Day** | Light | Low-glare daylight counterpart in the Obsidian family for bright rooms and daytime work. |
| `titanium-field` | **Titanium Field** | Warm Dark | Anodized tungsten-black smoked glass with Braun signal orange & warm brass amber for zero-blue-glare night sessions. |
| `ceramic-studio` | **Ceramic Studio** | Light | Matte white porcelain & brushed aluminum chassis with Braun cobalt and signal orange accents for bright daytime work. |
| `nordic-frost` | **Nordic Frost** | Dark | Low-glare Arctic slate-mist glass with glacier cyan accents for effortless side-by-side daytime work. |
| `botanical-moss` | **Botanical Moss** | Dark | Deep pine-ink specimen glass paired with sage chlorophyll & warm terracotta accents. |
| `rose-dusk` | **Rosé Dusk** | Dark | Velvet plum-dusk darkroom palette accented with withered rose & champagne gold. |
| `carta-eink` | **Carta E-Ink** | Light | Crisp monochrome electronic paper with carbon toner, vermilion stamp & Prussian blue ink. |
| `warm-paper` | **Warm Paper** | Light | Warm editorial paper palette paired with `Newsreader` serif headers for low-fatigue reading. |
| `famicom-arcade` | **Famicom Arcade** | Light / Warm | Tactile classic console aesthetic with bold borders and distinct keycap contrast. |
| `retro-pixel` | **Retro Pixel** | Dark | 8-bit pixel terminal look paired with the `Silkscreen` pixel font and crisp-edge rendering. |
| `cyber-neon` | **Cyber Neon** | Dark | High-contrast electric cyan and magenta accents paired with geometric `Oxanium` typography. |
| `crt-hacker` | **CRT Hacker** | Dark | Phosphor green/amber cathode-ray terminal vibe paired with `Share Tech Mono`. |

---

## 2. Semantic CSS Tokens & Zero Hardcoded Colors

To guarantee that every modal, data grid, diff hunk, and split divider stays legible across all 13 skins:

- **Semantic Token Layer Only**: Primitives and feature views consume semantic CSS custom properties from `src/design-system/tokens/` (surface elevation, border weight, foreground hierarchy, status accents), while skin-specific textures stay scoped inside `@layer skins`.
- **Perceptual Terminal Contrast Guard**: Terminal panes enforce `minimumContrastRatio` perceptual contrast floors and synchronize `COLORFGBG` / CLI polarity hints across dark and light skins so TUI output from Claude Code, Codex CLI, Aider, and OpenCode stays legible everywhere.
- **Enforced in CI**: `pnpm arch:verify` scans `src/` on every check and fails immediately if any feature or primitive introduces raw `#hex`, `rgb()`, `hsl()`, `oklch()`, or Tailwind color-scale classes like `bg-slate-900`.

---

## 3. Native Vibrancy, Solid Fallback & Custom Media Stage

- **Native Glass Vibrancy**: Combines OS-level `window-vibrancy` on macOS with layered translucent surfaces for subtle desktop depth.
- **One-Key Solid Fallback (`Cmd+Opt+G` / `Ctrl+Alt+G`)**: When a busy desktop wallpaper gets in the way—or when you simply prefer solid dark/light surfaces—toggling `data-glass="off"` switches every panel, sidebar, and terminal background to opaque high-contrast surfaces immediately.
- **Custom Image & Video Backgrounds**: Load a local image or looping video onto the background stage with independent controls for fit mode, opacity, blur radius, and panel coverage, backed by Rust-side media validation.

---

## 4. Twelve Compile-Time Verified SVG Icon Packs

A pixel skin or CRT skin looks wrong if it still renders generic rounded outline icons. Aiter ships **12 dedicated custom SVG icon packs** (`obsidian-pro`, `titanium-field`, `ceramic-studio`, `nordic-frost`, `botanical-moss`, `rose-dusk`, `carta-eink`, `famicom-arcade`, `retro-pixel`, `cyber-neon`, `crt-hacker`, `warm-paper`):

- **73 Semantic Icon IDs** cover workspace navigation, file types, Git actions, dock positions, CLI brand emblems, and remote/database status indicators.
- `IconPack` is typed as `Record<SemanticIconId, SvgIconComponent>`, so adding a new icon ID requires implementing it across all 12 packs before `tsc --noEmit` will compile.
- Pixel themes automatically switch SVG rendering to `shapeRendering="crispEdges"`, while smooth vector themes use `geometricPrecision`.
- System emojis and third-party icon libraries (`lucide-react`, `@heroicons`, etc.) are blocked across source files to keep visuals sharp and identical on macOS, Windows, and Linux.
