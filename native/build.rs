use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    println!("cargo:rerun-if-changed=packaging/player.rc");
    println!("cargo:rerun-if-changed=../src-tauri/icons/icon.ico");
    println!("cargo:rerun-if-env-changed=RC");
    let rc = env::var_os("RC")
        .map(PathBuf::from)
        .or_else(|| {
            let root = PathBuf::from(env::var_os("ProgramFiles(x86)")?).join("Windows Kits/10/bin");
            fs::read_dir(root)
                .ok()?
                .flatten()
                .map(|sdk| sdk.path().join("x64/rc.exe"))
                .filter(|p| p.is_file())
                .max()
        })
        .unwrap_or_else(|| "rc.exe".into());
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("player.res");
    let version = env!("CARGO_PKG_VERSION");
    let status = Command::new(rc)
        .args([
            "/nologo",
            "/d",
            &format!("VER={},0", version.replace('.', ",")),
        ])
        .args(["/d", &format!("VER_TEXT=\"{version}\""), "/fo"])
        .arg(&output)
        .arg("packaging/player.rc")
        .status()
        .expect("Windows SDK resource compiler required");
    assert!(status.success(), "Failed to compile GMusic resources");
    println!("cargo:rustc-link-arg-bin=gmusic-probe={}", output.display());
}
