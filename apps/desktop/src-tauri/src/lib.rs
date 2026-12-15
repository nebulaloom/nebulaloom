use serde::{Deserialize, Serialize};
#[cfg(target_os = "macos")]
use std::ffi::{c_char, CStr, CString};
#[cfg(target_os = "macos")]
use std::sync::OnceLock;
use tauri::{Emitter, Manager};
#[cfg(desktop)]
use tauri_plugin_updater::UpdaterExt;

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
    fn nebulaloom_macos_activate_app();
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateInfo {
    version: String,
    current_version: String,
    date: Option<String>,
    body: Option<String>,
    endpoint: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DesktopUpdateProgressEvent {
    event: &'static str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
}

#[derive(Default)]
struct PendingDesktopUpdate {
    #[cfg(desktop)]
    pending: std::sync::Mutex<Option<tauri_plugin_updater::Update>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StartDesktopOAuthLoopbackResult {
    listener_id: u64,
    port: u16,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DesktopOAuthCallbackEvent {
    listener_id: u64,
    handoff: String,
    code: Option<String>,
    error: Option<String>,
}

#[derive(Default)]
struct OAuthLoopbackInner {
    next_id: u64,
    active_listener_id: Option<u64>,
    active_cancel: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    expected_handoff: Option<String>,
    expected_origin: Option<String>,
    pending_callback: Option<DesktopOAuthCallbackEvent>,
}

#[derive(Default)]
struct ActiveOAuthLoopback {
    inner: std::sync::Arc<std::sync::Mutex<OAuthLoopbackInner>>,
}

fn is_base64url_token(input: &str, min_len: usize, max_len: usize) -> bool {
    let len = input.len();
    len >= min_len
        && len <= max_len
        && input
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn percent_decode_query_component_strict(input: &str) -> Result<String, ()> {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err(());
                }
                let hi = (bytes[i + 1] as char).to_digit(16).ok_or(())?;
                let lo = (bytes[i + 2] as char).to_digit(16).ok_or(())?;
                out.push(((hi << 4) | lo) as u8);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

fn parse_oauth_callback_query_strict(
    query: &str,
) -> Result<(String, Option<String>, Option<String>), ()> {
    let mut handoff: Option<String> = None;
    let mut code: Option<String> = None;
    let mut error: Option<String> = None;

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_k, raw_v) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        let k = percent_decode_query_component_strict(raw_k)?;
        let v = percent_decode_query_component_strict(raw_v)?;
        match k.as_str() {
            "handoff" => {
                if handoff.is_some() || !is_base64url_token(&v, 16, 64) {
                    return Err(());
                }
                handoff = Some(v);
            }
            "code" => {
                if code.is_some() || !is_base64url_token(&v, 32, 128) {
                    return Err(());
                }
                code = Some(v);
            }
            "error" => {
                if error.is_some() || v.is_empty() || v.len() > 512 {
                    return Err(());
                }
                error = Some(v);
            }
            _ => {}
        }
    }

    let handoff_val = handoff.ok_or(())?;
    // Strictly require mutually exclusive code OR error
    if code.is_some() == error.is_some() {
        return Err(());
    }
    Ok((handoff_val, code, error))
}

fn read_http_request_head(
    stream: &mut std::net::TcpStream,
    max_bytes: usize,
    timeout: std::time::Duration,
) -> Option<String> {
    use std::io::Read;
    use std::time::Instant;

    let deadline = Instant::now() + timeout;
    let mut data: Vec<u8> = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    while Instant::now() < deadline && data.len() < max_bytes {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let _ = stream.set_read_timeout(Some(remaining.min(std::time::Duration::from_millis(400))));
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(max_bytes - data.len());
                data.extend_from_slice(&chunk[..take]);
                if data.windows(4).any(|w| w == b"\r\n\r\n") {
                    break;
                }
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(_) => return None,
        }
    }

    if data.is_empty() {
        return None;
    }
    // Strictly require complete HTTP header terminator `\r\n\r\n`
    let head_end = data.windows(4).position(|w| w == b"\r\n\r\n")? + 4;
    String::from_utf8(data[..head_end].to_vec()).ok()
}

fn is_valid_loopback_host(host_header: Option<&str>, duplicate_host: bool, port: u16) -> bool {
    if duplicate_host {
        return false;
    }
    match host_header {
        None => false,
        Some(h) => {
            let clean = h.trim().to_ascii_lowercase();
            clean == format!("127.0.0.1:{port}") || clean == format!("localhost:{port}")
        }
    }
}

fn escape_html_text(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn focus_desktop_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if win.is_focused().ok() != Some(true) {
            let _ = win.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
    #[cfg(target_os = "macos")]
    unsafe {
        nebulaloom_macos_activate_app();
    }
}

#[tauri::command]
fn start_desktop_oauth_loopback(
    app: tauri::AppHandle,
    state: tauri::State<'_, ActiveOAuthLoopback>,
) -> Result<StartDesktopOAuthLoopbackResult, String> {
    use std::io::Write;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法启动本机登录回调监听: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法读取本机回调端口: {e}"))?
        .port();
    listener
        .set_nonblocking(true)
        .map_err(|e| format!("配置本机回调监听失败: {e}"))?;

    let cancel_flag = Arc::new(AtomicBool::new(false));
    let listener_id = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "本机登录回调状态锁异常".to_string())?;
        if let Some(prev) = guard.active_cancel.take() {
            prev.store(true, Ordering::Relaxed);
        }
        guard.next_id = guard.next_id.wrapping_add(1).max(1);
        let id = guard.next_id;
        guard.active_listener_id = Some(id);
        guard.active_cancel = Some(cancel_flag.clone());
        guard.expected_handoff = None;
        guard.expected_origin = None;
        guard.pending_callback = None;
        id
    };

    let shared_inner = state.inner.clone();
    std::thread::spawn(move || {
        // Keep listener alive slightly past server 600s + 120s exchange window (750s)
        let deadline = Instant::now() + Duration::from_secs(750);

        while !cancel_flag.load(Ordering::Relaxed) && Instant::now() < deadline {
            match listener.accept() {
                Ok((mut stream, _addr)) => {
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));

                    let Some(req_head) =
                        read_http_request_head(&mut stream, 16 * 1024, Duration::from_secs(3))
                    else {
                        let resp = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                        continue;
                    };

                    let mut lines = req_head.split("\r\n");
                    let first_line = lines.next().unwrap_or("");
                    let mut parts = first_line.split_whitespace();
                    let method = parts.next().unwrap_or("");
                    let target = parts.next().unwrap_or("/");
                    let version = parts.next().unwrap_or("");
                    if !version.starts_with("HTTP/1.") {
                        let resp = "HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                        continue;
                    }

                    let mut host_hdr: Option<&str> = None;
                    let mut duplicate_host = false;
                    let mut origin_hdr: Option<&str> = None;
                    let mut accept_hdr: Option<&str> = None;
                    let mut sec_fetch_mode: Option<&str> = None;
                    for line in lines {
                        if line.is_empty() {
                            break;
                        }
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("host") {
                                if host_hdr.is_some() {
                                    duplicate_host = true;
                                } else {
                                    host_hdr = Some(v.trim());
                                }
                            } else if k.eq_ignore_ascii_case("origin") {
                                origin_hdr = Some(v.trim());
                            } else if k.eq_ignore_ascii_case("accept") {
                                accept_hdr = Some(v.trim());
                            } else if k.eq_ignore_ascii_case("sec-fetch-mode") {
                                sec_fetch_mode = Some(v.trim());
                            }
                        }
                    }

                    if !is_valid_loopback_host(host_hdr, duplicate_host, port) {
                        let resp = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                        continue;
                    }

                    let (path, query) = match target.split_once('?') {
                        Some((p, q)) => (p, q),
                        None => (target, ""),
                    };

                    // Resolve trusted CORS Origin bound to this exact listener transaction
                    let bound_origin: Option<String> = shared_inner
                        .lock()
                        .ok()
                        .and_then(|g| {
                            if g.active_listener_id == Some(listener_id) {
                                g.expected_origin.clone()
                            } else {
                                None
                            }
                        });
                    let cors_allow_origin = match (origin_hdr, bound_origin.as_deref()) {
                        (Some(req_o), Some(exp_o)) if req_o.eq_ignore_ascii_case(exp_o) => {
                            Some(exp_o.to_string())
                        }
                        _ => None,
                    };

                    // Handle browser CORS / Private Network Access preflight cleanly for the bound Origin ONLY
                    if method == "OPTIONS" && path == "/oauth/callback" {
                        if let Some(ref allow_o) = cors_allow_origin {
                            let resp = format!(
                                "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {allow_o}\r\nAccess-Control-Allow-Private-Network: true\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: Accept\r\nAccess-Control-Max-Age: 600\r\nVary: Origin\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        } else {
                            let resp = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        }
                        continue;
                    }

                    if method == "GET" && path == "/oauth/callback" {
                        let cors_hdr_block = cors_allow_origin
                            .as_deref()
                            .map(|o| {
                                format!(
                                    "Access-Control-Allow-Origin: {o}\r\nAccess-Control-Allow-Private-Network: true\r\nVary: Origin\r\n"
                                )
                            })
                            .unwrap_or_default();

                        let parsed = match parse_oauth_callback_query_strict(query) {
                            Ok(v) => v,
                            Err(_) => {
                                let resp = format!(
                                    "HTTP/1.1 400 Bad Request\r\n{cors_hdr_block}Connection: close\r\nContent-Length: 0\r\n\r\n"
                                );
                                let _ = stream.write_all(resp.as_bytes());
                                let _ = stream.flush();
                                continue;
                            }
                        };
                        let (handoff, code, error) = parsed;

                        // Strictly enforce Unbound -> Bound -> Delivered: reject callbacks if handoff is unbound or mismatched
                        let accepted_payload = {
                            let Ok(mut guard) = shared_inner.lock() else {
                                break;
                            };
                            if cancel_flag.load(Ordering::Relaxed)
                                || guard.active_listener_id != Some(listener_id)
                            {
                                break;
                            }
                            match guard.expected_handoff.as_deref() {
                                Some(expected) if expected == handoff.as_str() => {
                                    let p = DesktopOAuthCallbackEvent {
                                        listener_id,
                                        handoff: handoff.clone(),
                                        code: code.clone(),
                                        error: error.clone(),
                                    };
                                    guard.pending_callback = Some(p.clone());
                                    Some(p)
                                }
                                _ => None,
                            }
                        };

                        let Some(payload) = accepted_payload else {
                            let resp = format!(
                                "HTTP/1.1 400 Bad Request\r\n{cors_hdr_block}Connection: close\r\nContent-Length: 0\r\n\r\n"
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                            continue;
                        };

                        let wants_json = accept_hdr
                            .map(|a| a.to_ascii_lowercase().contains("application/json"))
                            .unwrap_or(false)
                            || sec_fetch_mode
                                .map(|m| m.eq_ignore_ascii_case("cors"))
                                .unwrap_or(false);

                        if wants_json {
                            let body = "{\"ok\":true}";
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json; charset=utf-8\r\n{cors_hdr_block}Cache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                                body.len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        } else {
                            let is_ok = payload.code.is_some() && payload.error.is_none();
                            let title = if is_ok {
                                "已收到授权结果 — NebulaLoom 星织"
                            } else {
                                "授权未完成 — NebulaLoom 星织"
                            };
                            let heading = if is_ok {
                                "已收到授权结果，请返回星织桌面端完成登录"
                            } else {
                                "授权未完成，请返回星织桌面端"
                            };
                            let detail = if is_ok {
                                "星织桌面端正在安全验证登录凭证，您可以安全关闭此标签页。".to_string()
                            } else {
                                escape_html_text(
                                    payload
                                        .error
                                        .as_deref()
                                        .unwrap_or("授权已取消或失败，请在客户端重试。"),
                                )
                            };
                            let badge_bg = if is_ok {
                                "rgba(16,185,129,0.16)"
                            } else {
                                "rgba(244,63,94,0.16)"
                            };
                            let badge_fg = if is_ok { "#34d399" } else { "#fb7185" };
                            let badge_icon = if is_ok { "✓" } else { "!" };
                            let body = format!(
                                "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"/><meta name=\"referrer\" content=\"no-referrer\"/><title>{title}</title><style>body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#020617;color:#e2e8f0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif}}.card{{max-width:420px;width:100%;padding:28px 24px;border-radius:18px;background:#0f172a;border:1px solid rgba(148,163,184,0.2);text-align:center}}.b{{width:52px;height:52px;margin:0 auto 14px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:24px;font-weight:700;background:{badge_bg};color:{badge_fg}}}h1{{margin:0 0 8px;font-size:18px;color:#f8fafc}}p{{margin:0;font-size:13.5px;line-height:1.6;color:#94a3b8}}</style></head><body><div class=\"card\"><div class=\"b\">{badge_icon}</div><h1>{heading}</h1><p>{detail}</p></div></body></html>"
                            );
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{}",
                                body.len(),
                                body
                            );
                            let _ = stream.write_all(resp.as_bytes());
                            let _ = stream.flush();
                        }

                        // Re-verify listener ownership right before emitting event & focusing window
                        let still_active = shared_inner
                            .lock()
                            .ok()
                            .map(|g| g.active_listener_id == Some(listener_id))
                            .unwrap_or(false);
                        if still_active && !cancel_flag.load(Ordering::Relaxed) {
                            let _ = app.emit("desktop-oauth-callback", payload);
                            focus_desktop_main_window(&app);
                        }
                        break;
                    } else {
                        let resp = "HTTP/1.1 204 No Content\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(60));
                }
                Err(_) => break,
            }
        }

        // Clean up listener runtime handles on exit while keeping pending_callback intact for peek+ack
        if let Ok(mut guard) = shared_inner.lock() {
            if guard.active_listener_id == Some(listener_id) {
                guard.active_listener_id = None;
                guard.active_cancel = None;
                guard.expected_handoff = None;
                guard.expected_origin = None;
            }
        }
    });

    Ok(StartDesktopOAuthLoopbackResult { listener_id, port })
}

#[tauri::command]
fn bind_desktop_oauth_handoff(
    state: tauri::State<'_, ActiveOAuthLoopback>,
    listener_id: u64,
    handoff_id: String,
    server_origin: Option<String>,
) -> Result<bool, String> {
    if !is_base64url_token(&handoff_id, 16, 64) {
        return Ok(false);
    }
    if let Ok(mut guard) = state.inner.lock() {
        if guard.active_listener_id == Some(listener_id) {
            guard.expected_handoff = Some(handoff_id);
            guard.expected_origin = server_origin
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| s.starts_with("https://") || s.starts_with("http://"));
            return Ok(true);
        }
    }
    Ok(false)
}

#[tauri::command]
fn stop_desktop_oauth_loopback(
    state: tauri::State<'_, ActiveOAuthLoopback>,
    listener_id: Option<u64>,
) -> Result<(), String> {
    if let Ok(mut guard) = state.inner.lock() {
        let should_stop = match listener_id {
            Some(id) => guard.active_listener_id == Some(id),
            None => true,
        };
        if should_stop {
            if let Some(flag) = guard.active_cancel.take() {
                flag.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            guard.active_listener_id = None;
            guard.expected_handoff = None;
            guard.expected_origin = None;
        }
        // Only clear pending_callback if scoped to this listener_id (or global reset)
        let should_clear_pending = match listener_id {
            Some(id) => guard
                .pending_callback
                .as_ref()
                .map(|cb| cb.listener_id == id)
                .unwrap_or(false),
            None => true,
        };
        if should_clear_pending {
            guard.pending_callback = None;
        }
    }
    Ok(())
}

#[tauri::command]
fn peek_pending_desktop_oauth_callback(
    state: tauri::State<'_, ActiveOAuthLoopback>,
    listener_id: Option<u64>,
) -> Result<Option<DesktopOAuthCallbackEvent>, String> {
    if let Ok(guard) = state.inner.lock() {
        if let Some(ref cb) = guard.pending_callback {
            if listener_id.is_none() || listener_id == Some(cb.listener_id) {
                return Ok(Some(cb.clone()));
            }
        }
    }
    Ok(None)
}

#[tauri::command]
fn ack_desktop_oauth_callback(
    state: tauri::State<'_, ActiveOAuthLoopback>,
    listener_id: u64,
    handoff: String,
) -> Result<(), String> {
    if let Ok(mut guard) = state.inner.lock() {
        let matches = guard
            .pending_callback
            .as_ref()
            .map(|cb| cb.listener_id == listener_id && cb.handoff == handoff)
            .unwrap_or(false);
        if matches {
            guard.pending_callback = None;
        }
    }
    Ok(())
}

#[tauri::command]
async fn check_desktop_update_with_endpoints(
    app: tauri::AppHandle,
    state: tauri::State<'_, PendingDesktopUpdate>,
    endpoints: Vec<String>,
    timeout_ms: Option<u64>,
) -> Result<Option<DesktopUpdateInfo>, String> {
    #[cfg(desktop)]
    {
        let timeout = std::time::Duration::from_millis(timeout_ms.unwrap_or(8_000).clamp(2_000, 30_000));
        let mut candidates: Vec<String> = endpoints
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
            .collect();
        let github_fallback =
            "https://github.com/nebulaloom/nebulaloom/releases/latest/download/latest.json"
                .to_string();
        if !candidates.iter().any(|u| u == &github_fallback) {
            candidates.push(github_fallback);
        }

        let mut last_err: Option<String> = None;

        for ep in candidates {
            let parsed_url = match tauri::Url::parse(&ep) {
                Ok(u) => u,
                Err(e) => {
                    last_err = Some(format!("invalid update endpoint: {e}"));
                    continue;
                }
            };
            let builder = match app.updater_builder().endpoints(vec![parsed_url]) {
                Ok(b) => b.timeout(timeout),
                Err(e) => {
                    last_err = Some(e.to_string());
                    continue;
                }
            };
            let updater = match builder.build() {
                Ok(u) => u,
                Err(e) => {
                    last_err = Some(e.to_string());
                    continue;
                }
            };

            match updater.check().await {
                Ok(Some(update)) => {
                    let info = DesktopUpdateInfo {
                        version: update.version.clone(),
                        current_version: update.current_version.clone(),
                        date: update.date.as_ref().map(|d| d.to_string()),
                        body: update.body.clone(),
                        endpoint: ep,
                    };
                    if let Ok(mut guard) = state.pending.lock() {
                        *guard = Some(update);
                    }
                    return Ok(Some(info));
                }
                Ok(None) => {
                    if let Ok(mut guard) = state.pending.lock() {
                        *guard = None;
                    }
                    return Ok(None);
                }
                Err(e) => {
                    last_err = Some(e.to_string());
                }
            }
        }

        Err(last_err.unwrap_or_else(|| "Unable to reach update endpoint".to_string()))
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, state, endpoints, timeout_ms);
        Err("Desktop updater is not available on this platform".to_string())
    }
}

#[tauri::command]
async fn download_and_install_desktop_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, PendingDesktopUpdate>,
) -> Result<(), String> {
    #[cfg(desktop)]
    {
        let update = {
            let mut guard = state
                .pending
                .lock()
                .map_err(|_| "更新状态锁异常，请重试".to_string())?;
            guard.take()
        }
        .ok_or_else(|| "没有待安装的更新，请先检查更新".to_string())?;

        let downloaded = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let total_seen = std::sync::Arc::new(std::sync::atomic::AtomicU64::new(0));
        let started = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));

        let app_progress = app.clone();
        let dl_progress = downloaded.clone();
        let tot_progress = total_seen.clone();
        let started_progress = started.clone();

        let app_finish = app.clone();
        let dl_finish = downloaded.clone();
        let tot_finish = total_seen.clone();

        let res = update
            .download_and_install(
                move |chunk_length, content_length| {
                    if let Some(t) = content_length {
                        tot_progress.store(t, std::sync::atomic::Ordering::Relaxed);
                    }
                    if !started_progress.swap(true, std::sync::atomic::Ordering::Relaxed) {
                        let _ = app_progress.emit(
                            "desktop-updater-progress",
                            DesktopUpdateProgressEvent {
                                event: "started",
                                downloaded_bytes: 0,
                                total_bytes: content_length,
                            },
                        );
                    }
                    let next_dl = dl_progress
                        .fetch_add(chunk_length as u64, std::sync::atomic::Ordering::Relaxed)
                        + chunk_length as u64;
                    let tot = content_length.or_else(|| {
                        let v = tot_progress.load(std::sync::atomic::Ordering::Relaxed);
                        if v > 0 { Some(v) } else { None }
                    });
                    let _ = app_progress.emit(
                        "desktop-updater-progress",
                        DesktopUpdateProgressEvent {
                            event: "progress",
                            downloaded_bytes: next_dl,
                            total_bytes: tot,
                        },
                    );
                },
                move || {
                    let dl = dl_finish.load(std::sync::atomic::Ordering::Relaxed);
                    let tot = tot_finish.load(std::sync::atomic::Ordering::Relaxed);
                    let _ = app_finish.emit(
                        "desktop-updater-progress",
                        DesktopUpdateProgressEvent {
                            event: "finished",
                            downloaded_bytes: dl,
                            total_bytes: if tot > 0 { Some(tot) } else { Some(dl) },
                        },
                    );
                },
            )
            .await;

        if let Err(err) = res {
            // Put the update handle back so the user can retry without re-checking
            if let Ok(mut guard) = state.pending.lock() {
                *guard = Some(update);
            }
            return Err(err.to_string());
        }

        Ok(())
    }
    #[cfg(not(desktop))]
    {
        let _ = (app, state);
        Err("Desktop updater is not available on this platform".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(PendingDesktopUpdate::default())
        .manage(ActiveOAuthLoopback::default())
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
            stop_desktop_screen_capture,
            check_desktop_update_with_endpoints,
            download_and_install_desktop_update,
            start_desktop_oauth_loopback,
            bind_desktop_oauth_handoff,
            stop_desktop_oauth_loopback,
            peek_pending_desktop_oauth_callback,
            ack_desktop_oauth_callback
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
