use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use std::ffi::{c_char, CStr, CString};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
#[cfg(target_os = "macos")]
use tauri::Emitter;

#[derive(Serialize)]
struct DesktopMediaEnv {
    os: &'static str,
    arch: &'static str,
    bundle_id: &'static str,
    supports_native_screen_picker: bool,
    supports_system_audio_capture: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartScreenCaptureArgs {
    kind: String,
    target_id: u64,
    max_dimension: Option<i32>,
    fps: Option<i32>,
    quality: Option<i32>,
    share_audio: Option<bool>,
}

#[cfg(target_os = "macos")]
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DesktopScreenFrameEvent {
    data: String,
    width: i32,
    height: i32,
}

#[cfg(target_os = "macos")]
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DesktopScreenAudioEvent {
    data: String,
    sample_rate: i32,
    channels: i32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StartScreenCaptureResult {
    width: i32,
    height: i32,
    audio_active: bool,
}

#[cfg(target_os = "macos")]
static APP_HANDLE: OnceLock<tauri::AppHandle> = OnceLock::new();

#[cfg(target_os = "macos")]
extern "C" {
    fn nebulaloom_sc_check_permission() -> bool;
    fn nebulaloom_sc_request_permission() -> bool;
    fn nebulaloom_sc_supports_system_audio() -> bool;
    fn nebulaloom_sc_list_sources_json() -> *mut c_char;
    fn nebulaloom_sc_start_capture(
        kind: *const c_char,
        target_id: u64,
        max_dim: i32,
        fps: i32,
        quality: i32,
        share_audio: bool,
        video_cb: extern "C" fn(*const c_char, i32, i32),
        audio_cb: extern "C" fn(*const c_char, i32, i32),
        stop_cb: extern "C" fn(*const c_char),
        out_width: *mut i32,
        out_height: *mut i32,
        out_audio_active: *mut bool,
    ) -> *mut c_char;
    fn nebulaloom_sc_stop_capture();
    fn nebulaloom_sc_free_string(ptr: *mut c_char);
    fn nebulaloom_macos_request_notification_permission();
    fn nebulaloom_macos_show_notification(title: *const c_char, body: *const c_char) -> bool;
}

#[cfg(target_os = "macos")]
extern "C" fn on_macos_video_frame(b64_ptr: *const c_char, width: i32, height: i32) {
    if b64_ptr.is_null() {
        return;
    }
    if let Some(app) = APP_HANDLE.get() {
        let data = unsafe { CStr::from_ptr(b64_ptr) }
            .to_string_lossy()
            .into_owned();
        let _ = app.emit(
            "desktop-screen-frame",
            DesktopScreenFrameEvent {
                data,
                width,
                height,
            },
        );
    }
}

#[cfg(target_os = "macos")]
extern "C" fn on_macos_audio_frame(b64_ptr: *const c_char, sample_rate: i32, channels: i32) {
    if b64_ptr.is_null() {
        return;
    }
    if let Some(app) = APP_HANDLE.get() {
        let data = unsafe { CStr::from_ptr(b64_ptr) }
            .to_string_lossy()
            .into_owned();
        let _ = app.emit(
            "desktop-screen-audio",
            DesktopScreenAudioEvent {
                data,
                sample_rate,
                channels,
            },
        );
    }
}

#[cfg(target_os = "macos")]
extern "C" fn on_macos_stream_stopped(reason_ptr: *const c_char) {
    if let Some(app) = APP_HANDLE.get() {
        let reason = if reason_ptr.is_null() {
            "stopped".to_string()
        } else {
            unsafe { CStr::from_ptr(reason_ptr) }
                .to_string_lossy()
                .into_owned()
        };
        let _ = app.emit("desktop-screen-stopped", reason);
    }
}

#[tauri::command]
fn get_desktop_media_env() -> DesktopMediaEnv {
    #[cfg(target_os = "macos")]
    let supports_audio = unsafe { nebulaloom_sc_supports_system_audio() };
    #[cfg(not(target_os = "macos"))]
    let supports_audio = cfg!(target_os = "windows");

    DesktopMediaEnv {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        bundle_id: "com.nebulaloom.client",
        supports_native_screen_picker: cfg!(target_os = "macos"),
        supports_system_audio_capture: supports_audio,
    }
}

#[tauri::command]
async fn list_desktop_screen_sources() -> Result<serde_json::Value, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(|| {
            let raw_ptr = unsafe { nebulaloom_sc_list_sources_json() };
            if raw_ptr.is_null() {
                return Err("获取屏幕和窗口列表失败".to_string());
            }
            let json_str = unsafe { CStr::from_ptr(raw_ptr) }
                .to_string_lossy()
                .into_owned();
            unsafe { nebulaloom_sc_free_string(raw_ptr) };
            serde_json::from_str::<serde_json::Value>(&json_str)
                .map_err(|e| format!("解析屏幕列表 JSON 失败: {e}"))
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(serde_json::json!({
            "supported": false,
            "hasPermission": true,
            "supportsSystemAudio": cfg!(target_os = "windows"),
            "sources": []
        }))
    }
}

#[tauri::command]
fn request_desktop_screen_permission() -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let granted = unsafe {
            if nebulaloom_sc_check_permission() {
                true
            } else {
                nebulaloom_sc_request_permission()
            }
        };
        Ok(granted)
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(true)
    }
}

#[tauri::command]
async fn start_desktop_screen_capture(
    args: StartScreenCaptureArgs,
) -> Result<StartScreenCaptureResult, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let kind_c = CString::new(args.kind).map_err(|_| "无效的共享类型".to_string())?;
            let mut out_w: i32 = 0;
            let mut out_h: i32 = 0;
            let mut out_audio = false;
            let err_ptr = unsafe {
                nebulaloom_sc_start_capture(
                    kind_c.as_ptr(),
                    args.target_id,
                    args.max_dimension.unwrap_or(1920),
                    args.fps.unwrap_or(15),
                    args.quality.unwrap_or(82),
                    args.share_audio.unwrap_or(false),
                    on_macos_video_frame,
                    on_macos_audio_frame,
                    on_macos_stream_stopped,
                    &mut out_w,
                    &mut out_h,
                    &mut out_audio,
                )
            };
            if !err_ptr.is_null() {
                let err_msg = unsafe { CStr::from_ptr(err_ptr) }
                    .to_string_lossy()
                    .into_owned();
                unsafe { nebulaloom_sc_free_string(err_ptr) };
                return Err(err_msg);
            }
            Ok(StartScreenCaptureResult {
                width: out_w,
                height: out_h,
                audio_active: out_audio,
            })
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = args;
        Err("当前系统请使用内置浏览器屏幕选择器".to_string())
    }
}

#[tauri::command]
fn stop_desktop_screen_capture() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    unsafe {
        nebulaloom_sc_stop_capture();
    }
    Ok(())
}

#[tauri::command]
fn show_desktop_notification(title: String, body: String) -> Result<bool, String> {
    #[cfg(target_os = "macos")]
    {
        let clean_title = title.replace('\0', "");
        let clean_body = body.replace('\0', "");
        if let (Ok(t_c), Ok(b_c)) = (CString::new(clean_title.as_str()), CString::new(clean_body.as_str())) {
            let handled = unsafe { nebulaloom_macos_show_notification(t_c.as_ptr(), b_c.as_ptr()) };
            if handled {
                return Ok(true);
            }
        }
        // Dev binary fallback without .app bundle identifier
        let _ = std::process::Command::new("/usr/bin/osascript")
            .args([
                "-e",
                "on run argv",
                "-e",
                "display notification (item 2 of argv) with title (item 1 of argv) sound name \"Glass\"",
                "-e",
                "end run",
                "--",
                clean_title.as_str(),
                clean_body.as_str(),
            ])
            .spawn();
        return Ok(true);
    }
    #[cfg(target_os = "linux")]
    {
        if std::process::Command::new("notify-send")
            .args(["-a", "NebulaLoom", title.as_str(), body.as_str()])
            .spawn()
            .is_ok()
        {
            return Ok(true);
        }
        return Ok(false);
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (title, body);
        Ok(false)
    }
}

#[tauri::command]
fn open_system_privacy_settings(kind: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let url = match kind.as_str() {
            "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
            "camera" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
            "screen" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy",
        };
        std::process::Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        let uri = match kind.as_str() {
            "microphone" => "ms-settings:privacy-microphone",
            "camera" => "ms-settings:privacy-webcam",
            _ => "ms-settings:privacy",
        };
        std::process::Command::new("cmd")
            .args(["/C", "start", "", uri])
            .status()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = kind;
        Ok(())
    }
}

/// Resets stale user-level macOS TCC entries for `com.nebulaloom.client` (e.g. after ad-hoc auto-update
/// changes the binary CDHash) so macOS cleanly prompts again on the next getUserMedia request.
#[tauri::command]
fn reset_macos_media_permissions() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let mut notes: Vec<String> = Vec::new();
        for service in ["Microphone", "Camera"] {
            let out = std::process::Command::new("/usr/bin/tccutil")
                .args(["reset", service, "com.nebulaloom.client"])
                .output()
                .map_err(|e| format!("tccutil failed for {service}: {e}"))?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                notes.push(format!("{service}: {err}"));
            }
        }
        if notes.is_empty() {
            return Ok("ok".to_string());
        }
        return Ok(notes.join("; "));
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok("not-macos".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            get_desktop_media_env,
            open_system_privacy_settings,
            reset_macos_media_permissions,
            show_desktop_notification,
            list_desktop_screen_sources,
            request_desktop_screen_permission,
            start_desktop_screen_capture,
            stop_desktop_screen_capture
        ])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            {
                let _ = APP_HANDLE.set(app.handle().clone());
                unsafe {
                    nebulaloom_macos_request_notification_permission();
                }
            }
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            Ok(())
        })
        .on_window_event(|_window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                #[cfg(target_os = "macos")]
                unsafe {
                    nebulaloom_sc_stop_capture();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running NebulaLoom desktop client");
}
