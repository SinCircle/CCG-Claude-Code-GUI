#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod agents;
mod app_update;
mod bridge;
mod claude_prefs;
mod documents;
mod explorer_menu;
mod history;
mod https;
mod launch;
mod native;
mod notifications;
mod settings;
mod tray;
mod update_progress;
use std::{
    os::windows::process::CommandExt,
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{Manager, WindowEvent};

fn valid_id(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    let link = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(link.scheme(), "https" | "http") || link.host().is_none() {
        return Err("Only web links allowed".into());
    }
    let u: Vec<_> = link.as_str().encode_utf16().chain(Some(0)).collect();
    unsafe {
        let r = windows_sys::Win32::UI::Shell::ShellExecuteW(
            std::ptr::null_mut(),
            std::ptr::null(),
            u.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        );
        if (r as isize) <= 32 {
            return Err("Unable to open link".into());
        }
    }
    Ok(())
}
#[tauri::command]
fn image_data(path: String) -> Result<String, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::Read;
    let f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut b = Vec::new();
    f.take(5242881)
        .read_to_end(&mut b)
        .map_err(|e| e.to_string())?;
    if b.len() > 5242880 {
        return Err("Image > 5 MB".into());
    }
    let mime = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if b.starts_with(b"\xff\xd8\xff") {
        "jpeg"
    } else if b.starts_with(b"GIF8") {
        "gif"
    } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(&b"WEBP"[..]) {
        "webp"
    } else {
        return Err("Unsupported image".into());
    };
    Ok(format!("data:image/{mime};base64,{}", STANDARD.encode(&b)))
}
fn project_folder(path: &str) -> Result<(), &'static str> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("invalid_path");
    }
    path.metadata()
        .map_err(documents::io_error)?
        .is_dir()
        .then_some(())
        .ok_or("invalid_path")
}

#[tauri::command(async)]
fn is_project_folder(path: &str) -> bool {
    project_folder(path).is_ok()
}

#[tauri::command(async)]
fn missing_draft_paths(cwd: String, paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .enumerate()
        .filter_map(|(i, path)| {
            let full = std::path::Path::new(&cwd).join(&path);
            (i >= 128
                || !full.is_absolute()
                || crate::documents::resolve(&cwd, &path).is_err()
                || !full.exists())
            .then_some(path)
        })
        .collect()
}

#[test]
fn project_drop_requires_an_existing_absolute_directory() {
    let root = env!("CARGO_MANIFEST_DIR");
    assert!(is_project_folder(root));
    assert!(!is_project_folder(&format!(r"{root}\Cargo.toml")));
    assert!(!is_project_folder(&format!(r"{root}\Cargo.toml\missing")));
    assert!(!is_project_folder("."));
    assert_eq!(project_folder("."), Err("invalid_path"));
    assert_eq!(
        project_folder(&format!(r"{root}\Cargo.toml\missing")),
        Err("not_found")
    );
}

#[tauri::command]
fn explore(cwd: String) -> Result<(), &'static str> {
    project_folder(&cwd)?;
    Command::new(
        std::env::var_os("SystemRoot")
            .map(std::path::PathBuf::from)
            .ok_or("open_failed")?
            .join("explorer.exe"),
    )
    .arg(cwd)
    .creation_flags(0x08000000)
    .spawn()
    .map(|_| ())
    .map_err(|_| "open_failed")
}
fn shutdown(app: &tauri::AppHandle) {
    app.state::<bridge::Bridge>().stop();
    app.state::<native::Native>().stop();
}

fn main() {
    let restore = app_update::WindowState::take();
    let sync_after_restore =
        AtomicBool::new(restore.as_ref().is_some_and(|s| s.starts_minimized()));
    // Only the launching process can distinguish a terminal from an Explorer
    // double-click. Give single-instance forwarding an explicit directory intent.
    if std::env::args_os().len() == 1 && launch::from_shell() {
        if let Ok(exe) = std::env::current_exe() {
            if std::process::Command::new(exe).arg("--new").spawn().is_ok() {
                return;
            }
        }
    }
    notifications::identify();
    let mut context = tauri::generate_context!();
    if restore.is_some() {
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|w| w.label == "main")
        {
            // Keep WebView2's initial focus. Without it Wry can register drag
            // targets before the renderer exists (wry#1639). WindowState
            // controls when and how to show the still-hidden native window.
            window.visible = false;
            window.center = false;
        }
    }
    launch::scope_profile(
        &mut context.config_mut().identifier,
        std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").as_deref(),
    );
    tauri::Builder::default()
        .manage(documents::media::Streams::default())
        .register_asynchronous_uri_scheme_protocol("ccgmedia", documents::media::serve)
        .manage(launch::Launches::default())
        .plugin(tauri_plugin_single_instance::init(launch::second_instance))
        .plugin(tauri_plugin_dialog::init())
        .manage(bridge::Bridge::default())
        .manage(native::Native::default())
        .setup(move |app| {
            // Wry disables both browser zoom controls and pinch gestures via
            // zoomHotkeysEnabled. Reset any previous page zoom without changing DPI.
            if let Some(window) = app.get_webview_window("main") {
                window.set_zoom(1.0)?;
            }
            tray::install(app);
            app.manage(app_update::UpdateLaunch::new(restore.as_ref()));
            if let (Some(state), Some(window)) = (restore, app.get_webview_window("main")) {
                state.restore(&window);
            }
            Ok(())
        })
        .on_window_event(move |window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Focused(true) | WindowEvent::Resized(_)
                    if sync_after_restore.load(Ordering::Relaxed)
                        && window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(true)
                        && sync_after_restore.swap(false, Ordering::Relaxed) =>
                {
                    let _ = window.show();
                }
                WindowEvent::CloseRequested { api, .. }
                    if tray::available(window.app_handle()) && window.hide().is_ok() =>
                {
                    api.prevent_close();
                }
                WindowEvent::Destroyed => shutdown(window.app_handle()),
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            history::launch_args,
            launch::take_launches,
            history::list_sessions,
            history::usage::claude_usage,
            history::assigned_title,
            history::read_session,
            history::search::search_messages,
            history::review::review_changes,
            history::review::undo_change,
            history::session_reference,
            history::recycle_session,
            history::recycle_project,
            agents::list_agents,
            agents::read_agent,
            agents::workflow_actions,
            claude_prefs::claude_preferences,
            claude_prefs::set_claude_preference,
            claude_prefs::hooks::hook_settings,
            claude_prefs::hooks::change_hook,
            claude_prefs::options::claude_options,
            claude_prefs::options::set_claude_option,
            claude_prefs::provider::claude_configured,
            claude_prefs::provider::provider_models,
            claude_prefs::provider::configure_claude,
            launch::default_workspace,
            settings::list_claude_files,
            settings::prepare_instruction_directory,
            settings::read_claude_file,
            settings::save_claude_file,
            settings::import_prompt_file,
            settings::export_style,
            settings::export_chat,
            settings::delete_prompt_file,
            history::project_files,
            bridge::start_cli,
            bridge::start_landing_cli,
            bridge::send_cli,
            bridge::stop_cli,
            bridge::cli_info,
            bridge::plugins::plugin_request,
            bridge::update::install_cli,
            bridge::update::check_cli_update,
            bridge::update::update_cli,
            app_update::previous_ccg_version,
            app_update::take_update_recovery_key,
            app_update::check_ccg_update,
            app_update::download_ccg_update,
            app_update::install_ccg_update,
            app_update::restart_ccg,
            tray::tray_status,
            tray::set_persona_icon,
            tray::window_in_foreground,
            notifications::notify_session,
            notifications::clear_notification,
            open_link,
            documents::preview_document,
            documents::document_directories,
            documents::inline_image,
            documents::media::prepare_media,
            documents::media::release_media,
            documents::open_document,
            documents::open_directory,
            documents::reveal_document,
            documents::transfer::copy_file,
            documents::transfer::copy_reply_jpeg,
            documents::transfer::clipboard_files,
            documents::transfer::drag_file,
            explorer_menu::set_explorer_menu,
            is_project_folder,
            missing_draft_paths,
            explore,
            image_data,
            native::native_start,
            native::native_write,
            native::native_resize,
            native::native_stop
        ])
        .build(context)
        .expect("Unable to start CCG")
        .run(|_, event| {
            // WinRT objects belong to the event loop thread, including on an updater exit.
            if matches!(event, tauri::RunEvent::Exit) {
                notifications::shutdown();
            }
        });
}
