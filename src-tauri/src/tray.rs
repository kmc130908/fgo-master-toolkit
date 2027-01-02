use crate::db::Database;
use crate::AppState;
#[cfg(desktop)]
use std::sync::atomic::Ordering;
#[cfg(desktop)]
use tauri::menu::{MenuBuilder, MenuItem, PredefinedMenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::AppHandle;
#[cfg(desktop)]
use tauri::{Emitter, Manager};

#[cfg(desktop)]
pub const TRAY_ID: &str = "main-tray";
pub const KV_WINDOW_CLOSE_BEHAVIOR: &str = "window_close_behavior";
pub const CLOSE_BEHAVIOR_EXIT: &str = "exit";
pub const CLOSE_BEHAVIOR_TRAY: &str = "tray";
pub const CLOSE_BEHAVIOR_LIGHTWEIGHT: &str = "lightweight";

#[cfg(desktop)]
const MENU_SHOW: &str = "show";
#[cfg(desktop)]
const MENU_LIGHTWEIGHT: &str = "lightweight";
#[cfg(desktop)]
const MENU_STOP_PROXY: &str = "stop_proxy";
#[cfg(desktop)]
const MENU_QUIT: &str = "quit";

pub fn normalize_close_behavior(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        CLOSE_BEHAVIOR_EXIT => Ok(CLOSE_BEHAVIOR_EXIT),
        CLOSE_BEHAVIOR_TRAY => Ok(CLOSE_BEHAVIOR_TRAY),
        CLOSE_BEHAVIOR_LIGHTWEIGHT => Ok(CLOSE_BEHAVIOR_LIGHTWEIGHT),
        _ => Err(format!(
            "无效的关闭窗口行为: {}（仅支持 exit / tray / lightweight）",
            raw
        )),
    }
}

pub fn load_close_behavior(db: &Database) -> String {
    db.load_kv(KV_WINDOW_CLOSE_BEHAVIOR)
        .ok()
        .flatten()
        .and_then(|v| normalize_close_behavior(&v).ok())
        .unwrap_or(CLOSE_BEHAVIOR_EXIT)
        .to_string()
}

pub fn save_close_behavior(db: &Database, raw: &str) -> Result<String, String> {
    let valid = normalize_close_behavior(raw)?;
    db.save_kv(KV_WINDOW_CLOSE_BEHAVIOR, valid)
        .map_err(|e| e.to_string())?;
    Ok(valid.to_string())
}

/// Atomically persist only window geometry fields so concurrent quest/theme saves are never overwritten (R10).
/// Skips minimized or already-hidden windows so bogus/zero dimensions never overwrite valid saved geometry.
#[cfg(desktop)]
pub fn save_main_window_geometry(window: &tauri::WebviewWindow, db: &Database) {
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(true) {
        return;
    }
    let is_max = window.is_maximized().unwrap_or(false);
    let dims = if !is_max {
        match (window.inner_size(), window.scale_factor()) {
            (Ok(phys), Ok(scale)) if scale > 0.0 => {
                let lw = (phys.width as f64 / scale).round();
                let lh = (phys.height as f64 / scale).round();
                if lw >= 860.0 && lh >= 560.0 && lw <= 3840.0 && lh <= 2160.0 {
                    Some((lw, lh))
                } else {
                    None
                }
            }
            _ => None,
        }
    } else {
        None
    };
    let _ = db.update_settings_atomic(|settings| {
        settings.window_maximized = is_max;
        if let Some((lw, lh)) = dims {
            settings.window_width = Some(lw);
            settings.window_height = Some(lh);
        }
    });
}

#[cfg(desktop)]
pub fn build_tray_tooltip(proxy_running: bool, in_lightweight: bool) -> &'static str {
    match (proxy_running, in_lightweight) {
        (false, false) => "FGO 御主工具箱",
        (true, false) => "FGO 御主工具箱（抓包代理运行中）",
        (false, true) => "FGO 御主工具箱（轻量模式）",
        (true, true) => "FGO 御主工具箱（轻量模式 · 抓包代理运行中）",
    }
}

#[cfg(desktop)]
pub fn refresh_tray_tooltip(app: &AppHandle) {
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let state = app.state::<AppState>();
        let proxy_running = state.proxy.status().running;
        let in_lightweight = state.in_lightweight_mode.load(Ordering::SeqCst);
        let _ = tray.set_tooltip(Some(build_tray_tooltip(proxy_running, in_lightweight)));
    }
}

#[cfg(not(desktop))]
pub fn refresh_tray_tooltip(_app: &AppHandle) {}

#[cfg(windows)]
fn windows_build_number() -> u32 {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    #[repr(C)]
    struct OsVersionInfoW {
        dw_os_version_info_size: u32,
        dw_major_version: u32,
        dw_minor_version: u32,
        dw_build_number: u32,
        dw_platform_id: u32,
        sz_csd_version: [u16; 128],
    }

    type RtlGetVersionFn = unsafe extern "system" fn(*mut OsVersionInfoW) -> i32;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const u8) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
    }

    static BUILD: OnceLock<u32> = OnceLock::new();
    *BUILD.get_or_init(|| unsafe {
        let h_ntdll = GetModuleHandleA(b"ntdll.dll\0".as_ptr());
        if h_ntdll.is_null() {
            return 0;
        }
        let p_ver = GetProcAddress(h_ntdll, b"RtlGetVersion\0".as_ptr());
        if p_ver.is_null() {
            return 0;
        }
        let rtl_get_version: RtlGetVersionFn = std::mem::transmute(p_ver);
        let mut info = OsVersionInfoW {
            dw_os_version_info_size: std::mem::size_of::<OsVersionInfoW>() as u32,
            dw_major_version: 0,
            dw_minor_version: 0,
            dw_build_number: 0,
            dw_platform_id: 0,
            sz_csd_version: [0; 128],
        };
        if rtl_get_version(&mut info) == 0 && info.dw_major_version >= 10 {
            info.dw_build_number
        } else {
            0
        }
    })
}

/// Force Windows 10/11 native titlebar (DWM caption bar) to repaint IMMEDIATELY on theme toggle,
/// eliminating the multi-second black-on-black / white-on-white DWM cache lag.
#[cfg(windows)]
fn sync_windows_titlebar_dwm(hwnd: *mut std::ffi::c_void, is_dark: bool) {
    use std::ffi::c_void;

    if hwnd.is_null() {
        return;
    }

    const DWMWA_USE_IMMERSIVE_DARK_MODE_OLD: u32 = 19;
    const DWMWA_USE_IMMERSIVE_DARK_MODE: u32 = 20;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    const WM_NCACTIVATE: u32 = 0x0086;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const RDW_INVALIDATE: u32 = 0x0001;
    const RDW_UPDATENOW: u32 = 0x0100;
    const RDW_FRAME: u32 = 0x0400;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn GetActiveWindow() -> *mut c_void;
        fn SendMessageW(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn RedrawWindow(
            hwnd: *mut c_void,
            lprc_update: *const c_void,
            hrgn_update: *mut c_void,
            flags: u32,
        ) -> i32;
    }

    let build = windows_build_number();
    let use_dark: i32 = if is_dark { 1 } else { 0 };

    unsafe {
        if build >= 18985 {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &use_dark as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        } else if build >= 17763 {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE_OLD,
                &use_dark as *const i32 as *const c_void,
                std::mem::size_of::<i32>() as u32,
            );
        }

        // Windows 11 (build >= 22000): set exact caption bg + text COLORREF (0x00BBGGRR) matching
        // Chaldea Dark (#0b1222 / #eef4fc) and Chaldea Light (#f6f9fe / #10203a).
        // DWM updates explicit caption colors on the very next compositor frame with zero lag.
        if build >= 22000 {
            let caption_color: u32 = if is_dark { 0x0022_120B } else { 0x00FE_F9F6 };
            let text_color: u32 = if is_dark { 0x00FC_F4EE } else { 0x003A_2010 };
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_CAPTION_COLOR,
                &caption_color as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_TEXT_COLOR,
                &text_color as *const u32 as *const c_void,
                std::mem::size_of::<u32>() as u32,
            );
        }

        // Flush non-client frame immediately when the window is visible (fixes Win10 & Win11 glyph lag)
        if IsWindowVisible(hwnd) != 0 {
            let _ = SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            if GetActiveWindow() == hwnd {
                let _ = SendMessageW(hwnd, WM_NCACTIVATE, 0, 0);
                let _ = SendMessageW(hwnd, WM_NCACTIVATE, 1, 0);
            } else {
                let _ = SendMessageW(hwnd, WM_NCACTIVATE, 0, 0);
            }
            let _ = RedrawWindow(
                hwnd,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_FRAME | RDW_INVALIDATE | RDW_UPDATENOW,
            );
        }
    }
}

/// Synchronize Windows native popup menu (system tray right-click menu) and window titlebar
/// with the app's chosen light/dark theme (zero extra WebView RAM, preserves true Lightweight Mode).
/// Guarded by Windows build >= 18362 (1903+), initialized once via OnceLock (no LoadLibrary leak),
/// and executed on the main UI thread (R15).
#[cfg(windows)]
fn apply_windows_uxtheme_menu_mode(is_dark: bool) {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    type SetPreferredAppModeFn = unsafe extern "system" fn(i32) -> i32;
    type FlushMenuThemesFn = unsafe extern "system" fn();

    #[link(name = "kernel32")]
    extern "system" {
        fn LoadLibraryA(lp_lib_file_name: *const u8) -> *mut c_void;
        fn GetProcAddress(h_module: *mut c_void, lp_proc_name: *const u8) -> *mut c_void;
    }

    struct UxThemeFns {
        set_preferred_app_mode: Option<SetPreferredAppModeFn>,
        flush_menu_themes: Option<FlushMenuThemesFn>,
    }
    // Function pointers into system DLLs live for the entire process lifetime.
    unsafe impl Send for UxThemeFns {}
    unsafe impl Sync for UxThemeFns {}

    static UXTHEME_FNS: OnceLock<UxThemeFns> = OnceLock::new();
    let fns = UXTHEME_FNS.get_or_init(|| unsafe {
        // Verify Windows 10 1903+ (build >= 18362) where ordinal 135 is SetPreferredAppMode(i32).
        // Earlier builds (17763..18361) use boolean AllowDarkModeForApp — skip and rely on Tauri fallback.
        if windows_build_number() < 18362 {
            return UxThemeFns {
                set_preferred_app_mode: None,
                flush_menu_themes: None,
            };
        }

        let hmod = LoadLibraryA(b"uxtheme.dll\0".as_ptr());
        if hmod.is_null() {
            return UxThemeFns {
                set_preferred_app_mode: None,
                flush_menu_themes: None,
            };
        }
        let p_set = GetProcAddress(hmod, 135usize as *const u8);
        let p_flush = GetProcAddress(hmod, 136usize as *const u8);
        UxThemeFns {
            set_preferred_app_mode: if p_set.is_null() {
                None
            } else {
                Some(std::mem::transmute(p_set))
            },
            flush_menu_themes: if p_flush.is_null() {
                None
            } else {
                Some(std::mem::transmute(p_flush))
            },
        }
    });

    unsafe {
        if let Some(set_mode) = fns.set_preferred_app_mode {
            // PreferredAppMode: ForceDark = 2, ForceLight = 3
            let _ = set_mode(if is_dark { 2 } else { 3 });
        }
        if let Some(flush) = fns.flush_menu_themes {
            flush();
        }
    }
}

#[cfg(desktop)]
pub fn apply_native_app_theme(app: &AppHandle, theme_str: &str) {
    let is_light = theme_str.trim().eq_ignore_ascii_case("light");
    let tauri_theme = if is_light {
        tauri::Theme::Light
    } else {
        tauri::Theme::Dark
    };
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(windows)]
        apply_windows_uxtheme_menu_mode(!is_light);
        app_handle.set_theme(Some(tauri_theme));
        if let Some(win) = app_handle.get_webview_window("main") {
            let _ = win.set_theme(Some(tauri_theme));
            #[cfg(windows)]
            if let Ok(hwnd) = win.hwnd() {
                sync_windows_titlebar_dwm(hwnd.0 as *mut std::ffi::c_void, !is_light);
            }
        }
    });
}

#[cfg(not(desktop))]
pub fn apply_native_app_theme(_app: &AppHandle, _theme_str: &str) {}

/// Release process Working Set pages back to the OS on Windows after large JSON parses or WebView2 teardown.
#[cfg(windows)]
pub fn trim_process_working_set() {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn SetProcessWorkingSetSize(
            h_process: *mut std::ffi::c_void,
            dw_minimum_working_set_size: usize,
            dw_maximum_working_set_size: usize,
        ) -> i32;
    }
    // SAFETY: GetCurrentProcess returns the valid pseudo-handle for the current process, and
    // passing (usize::MAX, usize::MAX) instructs Windows to trim unused pages from the working set.
    unsafe {
        let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX);
    }
}

#[cfg(not(windows))]
pub fn trim_process_working_set() {}

/// Drop cached MasterData from Rust heap (reloads cleanly from local disk cache on window reopen),
/// shrink SQLite's page cache, and trim the process Working Set.
pub fn release_background_memory(state: &AppState) {
    if let Ok(mut guard) = state.master_cache.lock() {
        *guard = None;
    }
    state.db.shrink_memory();
    trim_process_working_set();
}

/// Schedule a follow-up memory trim ~600ms after WebView2 window destruction so pages freed
/// asynchronously during COM/WebView2 teardown are also returned to the OS.
#[cfg(desktop)]
pub fn schedule_post_destroy_memory_trim(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let st = app.state::<AppState>();
        if st.in_lightweight_mode.load(Ordering::SeqCst) {
            release_background_memory(&st);
        }
    });
}

/// Enter true Lightweight Mode: persist window geometry, destroy the WebView2 `"main"` window to release
/// UI memory, and keep the Rust background process (proxy + folder watcher + SQLite) alive in the tray.
#[cfg(desktop)]
pub fn enter_lightweight_mode_inner(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let has_main = if let Some(win) = app.get_webview_window("main") {
        save_main_window_geometry(&win, &state.db);
        true
    } else {
        false
    };

    state.in_lightweight_mode.store(true, Ordering::SeqCst);
    refresh_tray_tooltip(app);
    release_background_memory(&state);

    if has_main {
        // Dispatch destruction from a Tokio worker onto the next main-thread event loop tick
        // so calling this from a WebView2 IPC command never re-enters WebMessageReceived on Windows.
        // Keep `window_shown` intact until right before `win.destroy()` so a tray click arriving
        // before destruction cancels Lightweight Mode without getting stuck behind `!window_shown`.
        let app_handle = app.clone();
        tauri::async_runtime::spawn(async move {
            let app_inner = app_handle.clone();
            let _ = app_handle.run_on_main_thread(move || {
                let st = app_inner.state::<AppState>();
                if !st.in_lightweight_mode.load(Ordering::SeqCst) {
                    return;
                }
                st.window_shown.store(false, Ordering::SeqCst);
                if let Some(win) = app_inner.get_webview_window("main") {
                    let _ = win.destroy();
                }
            });
            tokio::time::sleep(std::time::Duration::from_millis(600)).await;
            let st = app_handle.state::<AppState>();
            if st.in_lightweight_mode.load(Ordering::SeqCst) {
                release_background_memory(&st);
            }
        });
    } else {
        state.window_shown.store(false, Ordering::SeqCst);
    }

    Ok(())
}

/// Show existing `"main"` window (unminimizing if needed) or recreate it cleanly from config when waking
/// from true Lightweight Mode, applying saved window size/maximize state without startup flash.
#[cfg(desktop)]
pub fn show_or_recreate_main_window(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();

    if let Some(win) = app.get_webview_window("main") {
        state.in_lightweight_mode.store(false, Ordering::SeqCst);
        refresh_tray_tooltip(app);

        // If the window was just recreated and is waiting for React first-paint / 1.5s fallback reveal,
        // skip premature show() (prevents blank flash on double-click while waking from Lightweight Mode).
        if !state.window_shown.load(Ordering::SeqCst) {
            return Ok(());
        }

        let win_clone = win.clone();
        let _ = win.run_on_main_thread(move || {
            if win_clone.is_minimized().unwrap_or(false) {
                let _ = win_clone.unminimize();
            }
            let _ = win_clone.show();
            let _ = win_clone.set_focus();
        });
        return Ok(());
    }

    let settings = state.db.load_settings().unwrap_or_default();
    state.in_lightweight_mode.store(false, Ordering::SeqCst);
    state.window_shown.store(false, Ordering::SeqCst);
    state
        .should_maximize_on_show
        .store(settings.window_maximized, Ordering::SeqCst);

    let cfg = app
        .config()
        .app
        .windows
        .first()
        .ok_or_else(|| "缺少主窗口配置".to_string())?;

    let main_win = tauri::WebviewWindowBuilder::from_config(app, cfg)
        .map_err(|e| format!("初始化主窗口配置失败: {}", e))?
        .build()
        .map_err(|e| format!("重建主窗口失败: {}", e))?;

    if let (Some(w), Some(h)) = (settings.window_width, settings.window_height) {
        if w >= 860.0 && h >= 560.0 && w <= 3840.0 && h <= 2160.0 {
            let _ = main_win.set_size(tauri::LogicalSize::new(w, h));
            let _ = main_win.center();
        }
    }

    apply_native_app_theme(app, &settings.theme);
    refresh_tray_tooltip(app);

    // Safety fallback: ensure recreated window always becomes visible within 1.5s even if frontend fails to notify (R01)
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        if let Some(win) = app_handle.get_webview_window("main") {
            crate::reveal_main_window(&win);
        }
    });

    Ok(())
}

#[cfg(desktop)]
pub fn setup_tray(app: &tauri::App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, MENU_SHOW, "打开主界面", true, None::<&str>)?;
    let lightweight_item = MenuItem::with_id(
        app,
        MENU_LIGHTWEIGHT,
        "进入轻量模式（销毁界面，仅留后台）",
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let stop_proxy_item = MenuItem::with_id(
        app,
        MENU_STOP_PROXY,
        "停止抓包代理并恢复直连",
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "完全退出", true, None::<&str>)?;

    let menu = MenuBuilder::new(app)
        .items(&[
            &show_item,
            &lightweight_item,
            &sep1,
            &stop_proxy_item,
            &sep2,
            &quit_item,
        ])
        .build()?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("FGO 御主工具箱")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW => {
                let _ = show_or_recreate_main_window(app);
            }
            MENU_LIGHTWEIGHT => {
                let _ = enter_lightweight_mode_inner(app);
            }
            MENU_STOP_PROXY => {
                let app_handle = app.clone();
                {
                    let state = app.state::<AppState>();
                    state.proxy.stop();
                }
                std::thread::spawn(move || {
                    let state = app_handle.state::<AppState>();
                    let warnings = crate::cleanup_all_adb_proxies(&state);
                    let mut st = state.proxy.status();
                    st.restore_warnings = warnings;
                    st.managed_devices = state.adb_tracker.managed_serials();
                    let _ = app_handle.emit("proxy-status-changed", &st);
                    refresh_tray_tooltip(&app_handle);
                });
            }
            MENU_QUIT => {
                let state = app.state::<AppState>();
                if let Some(win) = app.get_webview_window("main") {
                    save_main_window_geometry(&win, &state.db);
                }
                state.is_exiting.store(true, Ordering::SeqCst);
                crate::shutdown_on_exit(&state);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                let _ = show_or_recreate_main_window(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

#[cfg(not(desktop))]
pub fn enter_lightweight_mode_inner(_app: &AppHandle) -> Result<(), String> {
    Err("移动端不支持轻量托盘模式".to_string())
}

#[cfg(not(desktop))]
pub fn setup_tray(_app: &tauri::App) -> tauri::Result<()> {
    Ok(())
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn temp_db(name: &str) -> (Database, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "fgo_bond_tray_test_{}_{}",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db_path = dir.join("test.db");
        let db = Database::open(&db_path).expect("open temp db");
        (db, dir)
    }

    #[test]
    fn normalize_close_behavior_validates_inputs() {
        assert_eq!(normalize_close_behavior("exit").unwrap(), "exit");
        assert_eq!(normalize_close_behavior(" tray ").unwrap(), "tray");
        assert_eq!(
            normalize_close_behavior("LIGHTWEIGHT").unwrap(),
            "lightweight"
        );
        assert!(normalize_close_behavior("").is_err());
        assert!(normalize_close_behavior("minimize").is_err());
    }

    #[test]
    fn close_behavior_persists_and_defaults_safely() {
        let (db, dir) = temp_db("close_behavior");
        assert_eq!(load_close_behavior(&db), CLOSE_BEHAVIOR_EXIT);

        assert_eq!(save_close_behavior(&db, "tray").unwrap(), "tray");
        assert_eq!(load_close_behavior(&db), CLOSE_BEHAVIOR_TRAY);

        assert_eq!(
            save_close_behavior(&db, "lightweight").unwrap(),
            "lightweight"
        );
        assert_eq!(load_close_behavior(&db), CLOSE_BEHAVIOR_LIGHTWEIGHT);

        // Invalid value must return error and keep existing persisted setting intact
        assert!(save_close_behavior(&db, "bogus").is_err());
        assert_eq!(load_close_behavior(&db), CLOSE_BEHAVIOR_LIGHTWEIGHT);

        // Corrupt KV entry falls back cleanly to "exit"
        db.save_kv(KV_WINDOW_CLOSE_BEHAVIOR, "corrupt").unwrap();
        assert_eq!(load_close_behavior(&db), CLOSE_BEHAVIOR_EXIT);

        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tray_tooltip_reflects_proxy_and_lightweight_state() {
        assert_eq!(build_tray_tooltip(false, false), "FGO 御主工具箱");
        assert_eq!(
            build_tray_tooltip(true, false),
            "FGO 御主工具箱（抓包代理运行中）"
        );
        assert_eq!(
            build_tray_tooltip(false, true),
            "FGO 御主工具箱（轻量模式）"
        );
        assert_eq!(
            build_tray_tooltip(true, true),
            "FGO 御主工具箱（轻量模式 · 抓包代理运行中）"
        );
    }

    #[test]
    fn default_window_icon_is_embedded_for_tray() {
        let ctx: tauri::Context<tauri::Wry> = tauri::generate_context!();
        let icon = ctx.default_window_icon();
        assert!(
            icon.is_some(),
            "tauri::generate_context!().default_window_icon() must be Some for Windows system tray"
        );
        let img = icon.unwrap();
        assert!(img.width() > 0 && img.height() > 0);
    }

    #[test]
    fn memory_shrink_and_working_set_trim_succeed() {
        let (db, dir) = temp_db("shrink_mem");
        db.save_kv("k", "v").unwrap();
        db.shrink_memory();
        trim_process_working_set();
        assert_eq!(db.load_kv("k").unwrap().as_deref(), Some("v"));
        drop(db);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
