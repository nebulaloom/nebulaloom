fn main() {
    #[cfg(target_os = "macos")]
    compile_macos_screen_capture();

    tauri_build::build()
}

#[cfg(target_os = "macos")]
fn compile_macos_screen_capture() {
    use std::env;
    use std::path::PathBuf;
    use std::process::Command;

    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("macos") {
        return;
    }

    println!("cargo:rerun-if-changed=src/macos_screen_capture.m");

    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR not set"));
    let obj_path = out_dir.join("macos_screen_capture.o");
    let lib_path = out_dir.join("libnebulaloom_macos_sc.a");

    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let clang_arch = match arch.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x86_64",
        other => other,
    };
    let target_triple = format!("{clang_arch}-apple-macos12.0");

    let status = Command::new("clang")
        .args([
            "-ObjC",
            "-fobjc-arc",
            "-O2",
            "-Wall",
            "-c",
            "src/macos_screen_capture.m",
            "-o",
        ])
        .arg(&obj_path)
        .args(["-target", &target_triple])
        .status()
        .expect("failed to invoke clang for macos_screen_capture.m");
    assert!(
        status.success(),
        "clang failed compiling src/macos_screen_capture.m for {target_triple}"
    );

    let ar_status = Command::new("ar")
        .arg("rcs")
        .arg(&lib_path)
        .arg(&obj_path)
        .status()
        .expect("failed to invoke ar for libnebulaloom_macos_sc.a");
    assert!(ar_status.success(), "ar failed creating libnebulaloom_macos_sc.a");

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=nebulaloom_macos_sc");
    println!("cargo:rustc-link-arg=-Wl,-weak_framework,ScreenCaptureKit");
    for fw in [
        "Foundation",
        "AppKit",
        "CoreGraphics",
        "CoreMedia",
        "CoreVideo",
        "CoreImage",
        "AudioToolbox",
        "UserNotifications",
    ] {
        println!("cargo:rustc-link-lib=framework={fw}");
    }
}
