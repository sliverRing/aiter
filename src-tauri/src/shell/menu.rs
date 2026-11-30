use std::sync::OnceLock;

#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri::Runtime;

use crate::contracts::LocalePreference;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeLocale {
    ZhCn,
    EnUs,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
pub struct NativeMenuStrings {
    pub about: &'static str,
    pub settings: &'static str,
    pub services: &'static str,
    pub hide: &'static str,
    pub hide_others: &'static str,
    pub show_all: &'static str,
    pub quit: &'static str,
    pub file_menu: &'static str,
    pub open_project: &'static str,
    pub new_general_terminal: &'static str,
    pub new_db_workbench: &'static str,
    pub new_ssh_workbench: &'static str,
    pub close_tab: &'static str,
    pub close_window: &'static str,
    pub edit_menu: &'static str,
    pub undo: &'static str,
    pub redo: &'static str,
    pub cut: &'static str,
    pub copy: &'static str,
    pub paste: &'static str,
    pub select_all: &'static str,
    pub view_menu: &'static str,
    pub fullscreen: &'static str,
    pub window_menu: &'static str,
    pub minimize: &'static str,
    pub zoom: &'static str,
    pub help_menu: &'static str,
    pub command_palette: &'static str,
    pub shortcuts_modal: &'static str,
    pub tray_quick_terminal: &'static str,
    pub tray_new_scratch: &'static str,
    pub tray_open_project: &'static str,
    pub tray_show_main: &'static str,
    pub tray_quit: &'static str,
}

const ZH_CN_STRINGS: NativeMenuStrings = NativeMenuStrings {
    about: "关于 Aiter",
    settings: "设置...",
    services: "服务",
    hide: "隐藏 Aiter",
    hide_others: "隐藏其他",
    show_all: "全部显示",
    quit: "退出 Aiter",
    file_menu: "文件",
    open_project: "打开项目...",
    new_general_terminal: "新建通用终端 (~)",
    new_db_workbench: "数据库工作台",
    new_ssh_workbench: "SSH 远程工作台",
    close_tab: "关闭标签页 / 分屏",
    close_window: "关闭窗口",
    edit_menu: "编辑",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "拷贝",
    paste: "粘贴",
    select_all: "全选",
    view_menu: "显示",
    fullscreen: "切换全屏幕",
    window_menu: "窗口",
    minimize: "最小化",
    zoom: "缩放",
    help_menu: "帮助",
    command_palette: "命令面板...",
    shortcuts_modal: "快捷键速查...",
    tray_quick_terminal: "切换快速终端",
    tray_new_scratch: "新建通用终端 (~)",
    tray_open_project: "打开项目...",
    tray_show_main: "显示 Aiter 窗口",
    tray_quit: "退出 Aiter",
};

const EN_US_STRINGS: NativeMenuStrings = NativeMenuStrings {
    about: "About Aiter",
    settings: "Settings...",
    services: "Services",
    hide: "Hide Aiter",
    hide_others: "Hide Others",
    show_all: "Show All",
    quit: "Quit Aiter",
    file_menu: "File",
    open_project: "Open Project...",
    new_general_terminal: "New General Terminal (~)",
    new_db_workbench: "Database Workbench",
    new_ssh_workbench: "SSH Workbench",
    close_tab: "Close Tab / Pane",
    close_window: "Close Window",
    edit_menu: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    select_all: "Select All",
    view_menu: "View",
    fullscreen: "Toggle Full Screen",
    window_menu: "Window",
    minimize: "Minimize",
    zoom: "Zoom",
    help_menu: "Help",
    command_palette: "Command Palette...",
    shortcuts_modal: "Keyboard Shortcuts...",
    tray_quick_terminal: "Toggle Quick Terminal",
    tray_new_scratch: "New General Terminal (~)",
    tray_open_project: "Open Project...",
    tray_show_main: "Show Aiter Window",
    tray_quit: "Quit Aiter",
};

pub const fn menu_strings(locale: NativeLocale) -> NativeMenuStrings {
    match locale {
        NativeLocale::ZhCn => ZH_CN_STRINGS,
        NativeLocale::EnUs => EN_US_STRINGS,
    }
}

pub fn parse_locale_is_zh(raw: &str) -> Option<bool> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() || lower == "c" || lower == "posix" || lower.starts_with("c.") {
        return None;
    }
    Some(lower.starts_with("zh"))
}

pub fn parse_apple_languages_first(raw: &str) -> Option<&str> {
    for line in raw.lines() {
        let cleaned = line
            .trim()
            .trim_matches(|ch| matches!(ch, '(' | ')' | ',' | '"' | '\'' | ' '));
        if !cleaned.is_empty() {
            return Some(cleaned);
        }
    }
    None
}

pub fn parse_windows_reg_locale_first(raw: &str) -> Option<&str> {
    for line in raw.lines() {
        let trimmed = line.trim();
        let Some((_left, right)) = trimmed
            .split_once("REG_MULTI_SZ")
            .or_else(|| trimmed.split_once("REG_SZ"))
        else {
            continue;
        };
        if let Some(first) = right
            .trim()
            .split("\\0")
            .map(str::trim)
            .find(|s| !s.is_empty())
        {
            return Some(first);
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn query_windows_ui_locale() -> Option<String> {
    use std::process::Stdio;

    use crate::services::platform::background_command;
    let queries = [
        (r"HKCU\Control Panel\Desktop", "PreferredUILanguages"),
        (
            r"HKCU\Control Panel\Desktop\MuiCached",
            "MachinePreferredUILanguages",
        ),
        (r"HKCU\Control Panel\International", "LocaleName"),
    ];
    for (subkey, value_name) in queries {
        if let Ok(out) = background_command("reg")
            .args(["query", subkey, "/v", value_name])
            .stderr(Stdio::null())
            .output()
        {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                if let Some(tag) = parse_windows_reg_locale_first(&stdout) {
                    return Some(tag.to_string());
                }
            }
        }
    }
    None
}

fn detect_system_locale() -> NativeLocale {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            if let Some(is_zh) = parse_locale_is_zh(&val) {
                return if is_zh {
                    NativeLocale::ZhCn
                } else {
                    NativeLocale::EnUs
                };
            }
        }
    }

    #[cfg(target_os = "macos")]
    if let Ok(out) = std::process::Command::new("defaults")
        .args(["read", "-g", "AppleLanguages"])
        .output()
    {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            if let Some(first) = parse_apple_languages_first(&stdout) {
                if let Some(is_zh) = parse_locale_is_zh(first) {
                    return if is_zh {
                        NativeLocale::ZhCn
                    } else {
                        NativeLocale::EnUs
                    };
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    if let Some(tag) = query_windows_ui_locale() {
        if let Some(is_zh) = parse_locale_is_zh(&tag) {
            return if is_zh {
                NativeLocale::ZhCn
            } else {
                NativeLocale::EnUs
            };
        }
    }

    NativeLocale::EnUs
}

pub fn resolve_native_locale(pref: LocalePreference) -> NativeLocale {
    static CACHED_SYSTEM: OnceLock<NativeLocale> = OnceLock::new();
    match pref {
        LocalePreference::ZhCn => NativeLocale::ZhCn,
        LocalePreference::EnUs => NativeLocale::EnUs,
        LocalePreference::System => *CACHED_SYSTEM.get_or_init(detect_system_locale),
    }
}

#[cfg(target_os = "macos")]
fn build_file_submenu<R: Runtime>(
    app: &AppHandle<R>,
    s: &NativeMenuStrings,
) -> tauri::Result<Submenu<R>> {
    let open_item = MenuItem::with_id(
        app,
        "file.open-project",
        s.open_project,
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let new_scratch_item = MenuItem::with_id(
        app,
        "file.new-scratch-terminal",
        s.new_general_terminal,
        true,
        Some("CmdOrCtrl+Shift+N"),
    )?;
    let new_db_item = MenuItem::with_id(
        app,
        "file.new-db-workbench",
        s.new_db_workbench,
        true,
        None::<&str>,
    )?;
    let new_ssh_item = MenuItem::with_id(
        app,
        "file.new-ssh-workbench",
        s.new_ssh_workbench,
        true,
        None::<&str>,
    )?;
    let sep = PredefinedMenuItem::separator(app)?;
    let close_tab_item = MenuItem::with_id(
        app,
        "file.close-active",
        s.close_tab,
        true,
        Some("CmdOrCtrl+W"),
    )?;
    Submenu::with_items(
        app,
        s.file_menu,
        true,
        &[
            &open_item,
            &new_scratch_item,
            &new_db_item,
            &new_ssh_item,
            &sep,
            &close_tab_item,
        ],
    )
}

#[cfg(target_os = "macos")]
fn build_edit_submenu<R: Runtime>(
    app: &AppHandle<R>,
    s: &NativeMenuStrings,
) -> tauri::Result<Submenu<R>> {
    let undo = PredefinedMenuItem::undo(app, Some(s.undo))?;
    let redo = PredefinedMenuItem::redo(app, Some(s.redo))?;
    let sep = PredefinedMenuItem::separator(app)?;
    let cut = PredefinedMenuItem::cut(app, Some(s.cut))?;
    let copy = PredefinedMenuItem::copy(app, Some(s.copy))?;
    let paste = PredefinedMenuItem::paste(app, Some(s.paste))?;
    let select_all = PredefinedMenuItem::select_all(app, Some(s.select_all))?;
    Submenu::with_items(
        app,
        s.edit_menu,
        true,
        &[&undo, &redo, &sep, &cut, &copy, &paste, &select_all],
    )
}

#[cfg(target_os = "macos")]
fn build_window_submenu<R: Runtime>(
    app: &AppHandle<R>,
    s: &NativeMenuStrings,
) -> tauri::Result<Submenu<R>> {
    let minimize = PredefinedMenuItem::minimize(app, Some(s.minimize))?;
    let zoom = PredefinedMenuItem::maximize(app, Some(s.zoom))?;
    let sep = PredefinedMenuItem::separator(app)?;
    let close_window = MenuItem::with_id(
        app,
        "window.close-window",
        s.close_window,
        true,
        Some("CmdOrCtrl+Shift+W"),
    )?;
    let submenu = Submenu::with_items(
        app,
        s.window_menu,
        true,
        &[&minimize, &zoom, &sep, &close_window],
    )?;
    let _ = submenu.set_as_windows_menu_for_nsapp();
    Ok(submenu)
}

#[cfg(target_os = "macos")]
pub fn sync_app_menu(app: &AppHandle, pref: LocalePreference) -> tauri::Result<()> {
    let s = menu_strings(resolve_native_locale(pref));
    let file_submenu = build_file_submenu(app, &s)?;
    let edit_submenu = build_edit_submenu(app, &s)?;
    let window_submenu = build_window_submenu(app, &s)?;
    let cmd_palette_item = MenuItem::with_id(
        app,
        "help.command-palette",
        s.command_palette,
        true,
        Some("CmdOrCtrl+K"),
    )?;
    let shortcuts_item = MenuItem::with_id(
        app,
        "help.shortcuts",
        s.shortcuts_modal,
        true,
        Some("CmdOrCtrl+/"),
    )?;
    let help_submenu = Submenu::with_items(
        app,
        s.help_menu,
        true,
        &[&cmd_palette_item, &shortcuts_item],
    )?;

    let pkg_name = app.package_info().name.clone();
    let about = PredefinedMenuItem::about(app, Some(s.about), None)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let settings = MenuItem::with_id(app, "app.settings", s.settings, true, Some("CmdOrCtrl+,"))?;
    let sep_prefs = PredefinedMenuItem::separator(app)?;
    let services = PredefinedMenuItem::services(app, Some(s.services))?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let hide = PredefinedMenuItem::hide(app, Some(s.hide))?;
    let hide_others = PredefinedMenuItem::hide_others(app, Some(s.hide_others))?;
    let show_all = PredefinedMenuItem::show_all(app, Some(s.show_all))?;
    let sep3 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "app.quit", s.quit, true, Some("CmdOrCtrl+Q"))?;
    let app_submenu = Submenu::with_items(
        app,
        pkg_name,
        true,
        &[
            &about,
            &sep1,
            &settings,
            &sep_prefs,
            &services,
            &sep2,
            &hide,
            &hide_others,
            &show_all,
            &sep3,
            &quit,
        ],
    )?;
    let fullscreen = PredefinedMenuItem::fullscreen(app, Some(s.fullscreen))?;
    let view_submenu = Submenu::with_items(app, s.view_menu, true, &[&fullscreen])?;
    let _ = help_submenu.set_as_help_menu_for_nsapp();

    let menu = Menu::with_items(
        app,
        &[
            &app_submenu,
            &file_submenu,
            &edit_submenu,
            &view_submenu,
            &window_submenu,
            &help_submenu,
        ],
    )?;
    app.set_menu(menu)?;
    Ok(())
}

#[cfg(not(target_os = "macos"))]
#[allow(clippy::unnecessary_wraps)]
pub fn sync_app_menu(_app: &AppHandle, _pref: LocalePreference) -> tauri::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        menu_strings, parse_apple_languages_first, parse_locale_is_zh,
        parse_windows_reg_locale_first, resolve_native_locale, NativeLocale,
    };
    use crate::contracts::LocalePreference;

    #[test]
    fn parses_locale_tags_and_apple_and_windows_languages() {
        assert_eq!(parse_locale_is_zh("zh_CN.UTF-8"), Some(true));
        assert_eq!(parse_locale_is_zh("zh-Hans-CN"), Some(true));
        assert_eq!(parse_locale_is_zh("en_US.UTF-8"), Some(false));
        assert_eq!(parse_locale_is_zh("C.UTF-8"), None);
        assert_eq!(parse_locale_is_zh("POSIX"), None);

        let apple_out = "(\n    \"zh-Hans-CN\",\n    \"en-US\"\n)\n";
        assert_eq!(parse_apple_languages_first(apple_out), Some("zh-Hans-CN"));

        let win_multi = "\r\nHKEY_CURRENT_USER\\Control Panel\\Desktop\\MuiCached\r\n    MachinePreferredUILanguages    REG_MULTI_SZ    zh-CN\\0en-US\r\n\r\n";
        assert_eq!(parse_windows_reg_locale_first(win_multi), Some("zh-CN"));

        let win_sz = "\r\nHKEY_CURRENT_USER\\Control Panel\\International\r\n    LocaleName    REG_SZ    zh-CN\r\n";
        assert_eq!(parse_windows_reg_locale_first(win_sz), Some("zh-CN"));
    }

    #[test]
    fn explicit_locale_preferences_map_to_localized_menu_strings() {
        assert_eq!(
            resolve_native_locale(LocalePreference::ZhCn),
            NativeLocale::ZhCn
        );
        assert_eq!(
            resolve_native_locale(LocalePreference::EnUs),
            NativeLocale::EnUs
        );

        let zh = menu_strings(NativeLocale::ZhCn);
        let en = menu_strings(NativeLocale::EnUs);
        assert_eq!(zh.file_menu, "文件");
        assert_eq!(zh.open_project, "打开项目...");
        assert_eq!(zh.command_palette, "命令面板...");
        assert_eq!(en.file_menu, "File");
        assert_eq!(en.open_project, "Open Project...");
        assert_eq!(en.command_palette, "Command Palette...");
    }
}
