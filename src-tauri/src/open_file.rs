//! Opens a working-copy file in the program the system uses for it, or one the user picks.

use std::path::{Component, Path, PathBuf};

/// Extensions that run something when opened. A working copy holds what other people committed,
/// so TOME does not start these; "Show in Explorer" still leads to them.
const RUNS: &[&str] = &[
    // Windows
    "exe", "com", "scr", "pif", "cpl", "msc", "msi", "msp", "mst", "msix", "msixbundle", "appx", "appxbundle", "appinstaller",
    "application", "appref-ms", "gadget", "bat", "cmd", "ps1", "ps1xml", "psc1", "psd1", "psm1", "vb", "vbe", "vbs", "js", "jse",
    "ws", "wsc", "wsf", "wsh", "sct", "hta", "chm", "hlp", "reg", "inf", "lnk", "url", "website", "library-ms", "search-ms",
    "settingcontent-ms", "diagcab", "dll", "sys", "xll", "iso", "img", "vhd", "vhdx",
    // macOS and Linux
    "app", "command", "tool", "terminal", "workflow", "action", "scpt", "scptd", "applescript", "pkg", "mpkg", "dmg", "webloc",
    "inetloc", "fileloc", "mobileconfig", "prefpane", "desktop", "run", "appimage", "deb", "rpm", "sh", "bash", "zsh", "csh", "ksh", "fish",
    // Interpreters that register themselves for double-click
    "py", "pyw", "pyc", "pyz", "pyzw", "rb", "pl", "php", "lua", "jar", "jnlp", "ahk",
];

/// The file to open: an existing file inside the working copy, outside Lore's own folder, with
/// links followed.
fn resolve(root: &Path, file: &str) -> Result<PathBuf, String> {
    let relative = Path::new(file.trim_start_matches(['/', '\\']));
    // ':' would name a drive or a hidden stream on Windows.
    let plain = relative.components().all(|c| matches!(c, Component::Normal(_)));
    if file.is_empty() || !plain || (cfg!(windows) && file.contains(':')) {
        return Err("not a path inside the working copy".into());
    }
    let missing = |_| format!("No such file in the working copy: {file}");
    let root = root.canonicalize().map_err(missing)?;
    let target = root.join(relative).canonicalize().map_err(missing)?;
    let inside = target.strip_prefix(&root).map_err(|_| "not a path inside the working copy".to_string())?;
    if inside.components().any(|c| c.as_os_str().eq_ignore_ascii_case(".lore")) {
        return Err("not a path inside the working copy".into());
    }
    if !target.is_file() {
        return Err(format!("No such file in the working copy: {file}"));
    }
    Ok(target)
}

/// Whether opening `target` (links already followed) could run it.
fn runs(target: &Path) -> bool {
    match target.extension().and_then(|e| e.to_str()) {
        Some(extension) => RUNS.contains(&extension.to_ascii_lowercase().as_str()),
        // Without an extension the system goes by the execute permission.
        #[cfg(unix)]
        None => {
            use std::os::unix::fs::PermissionsExt;
            target.metadata().is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
        }
        #[cfg(not(unix))]
        None => false,
    }
}

/// Opens `file` in its default program. Refuses files that would run.
pub fn open(root: &Path, file: &str) -> Result<(), String> {
    let target = resolve(root, file)?;
    if runs(&target) {
        return Err(format!("Not opened, it could run a program: {file}"));
    }
    #[cfg(windows)]
    return shell_open(&target);
    #[cfg(target_os = "macos")]
    return start(std::process::Command::new("/usr/bin/open").arg(&target));
    #[cfg(not(any(windows, target_os = "macos")))]
    return start(std::process::Command::new("xdg-open").arg(&target));
}

/// Opens `file` in a program the user picks: Windows asks with its own window; on macOS `app`
/// is the application picked in TOME.
pub fn open_with(root: &Path, file: &str, app: &str) -> Result<(), String> {
    let target = resolve(root, file)?;
    #[cfg(windows)]
    {
        let _ = app;
        shell_open_with(&target)
    }
    #[cfg(target_os = "macos")]
    {
        let app = Path::new(app);
        if !app.is_absolute() || app.extension().is_none_or(|e| e != "app") || !app.is_dir() {
            return Err("Not an application".into());
        }
        start(std::process::Command::new("/usr/bin/open").arg("-a").arg(app).arg(&target))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let _ = (app, target);
        Err("Choosing a program is not supported on this system".into())
    }
}

/// Runs the system's opener and reports its own error (such as no program for the type).
#[cfg(not(windows))]
fn start(command: &mut std::process::Command) -> Result<(), String> {
    let output = command.output().map_err(|e| e.to_string())?;
    if output.status.success() {
        return Ok(());
    }
    let text = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(if text.is_empty() || text.contains("No application knows how to open") { "No program opens this kind of file".into() } else { text })
}

#[cfg(windows)]
fn shell_open(target: &Path) -> Result<(), String> {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(window: *mut std::ffi::c_void, verb: *const u16, file: *const u16, parameters: *const u16, directory: *const u16, show: i32) -> isize;
    }
    const SHOW_NORMAL: i32 = 1;
    const NO_ASSOCIATION: isize = 31;
    let verb: Vec<u16> = "open".encode_utf16().chain([0]).collect();
    let file = shell_file(target);
    // SAFETY: both strings end in NUL and outlive the call; the other pointers may be null.
    let result = unsafe { ShellExecuteW(std::ptr::null_mut(), verb.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SHOW_NORMAL) };
    match result {
        r if r > 32 => Ok(()),
        NO_ASSOCIATION => Err("No program opens this kind of file".into()),
        r => Err(format!("Windows could not open the file (code {r})")),
    }
}

/// Shows the system's "How do you want to open this file?" window and waits until it closes.
#[cfg(windows)]
fn shell_open_with(target: &Path) -> Result<(), String> {
    #[repr(C)]
    struct OpenAsInfo {
        file: *const u16,
        class: *const u16,
        flags: i32,
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHOpenWithDialog(window: *mut std::ffi::c_void, info: *const OpenAsInfo) -> i32;
    }
    // Offer "always use this app", and open the file with the choice.
    const ALLOW_REGISTRATION: i32 = 1;
    const EXEC: i32 = 4;
    const CANCELLED: i32 = 0x8007_04C7_u32 as i32;
    let file = shell_file(target);
    let info = OpenAsInfo { file: file.as_ptr(), class: std::ptr::null(), flags: ALLOW_REGISTRATION | EXEC };
    // SAFETY: `info` and the NUL-terminated path outlive the call, which waits for the window.
    match unsafe { SHOpenWithDialog(std::ptr::null_mut(), &info) } {
        r if r >= 0 || r == CANCELLED => Ok(()),
        r => Err(format!("Windows could not open the file (code {r:#x})")),
    }
}

/// `target` as the shell takes it, ending in NUL: canonicalize() gives `\\?\C:\...`
/// (`\\?\UNC\server\...`), which many programs cannot open.
#[cfg(windows)]
fn shell_file(target: &Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = target.as_os_str().encode_wide().collect();
    shell_path(&wide).into_iter().chain([0]).collect()
}

/// A verbatim Windows path without its `\\?\` prefix.
#[cfg(any(windows, test))]
fn shell_path(wide: &[u16]) -> Vec<u16> {
    let prefix = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    if let Some(rest) = wide.strip_prefix(prefix(r"\\?\UNC\").as_slice()) {
        return [prefix(r"\\").as_slice(), rest].concat();
    }
    wide.strip_prefix(prefix(r"\\?\").as_slice()).unwrap_or(wide).to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tome-open-{name}-{}", std::process::id()));
        std::fs::remove_dir_all(&dir).ok();
        std::fs::create_dir_all(dir.join("wc/Art")).unwrap();
        std::fs::create_dir_all(dir.join("wc/.lore")).unwrap();
        std::fs::write(dir.join("wc/Art/Hero 1.png"), "x").unwrap();
        std::fs::write(dir.join("wc/.lore/config.toml"), "x").unwrap();
        std::fs::write(dir.join("secret.txt"), "x").unwrap();
        dir
    }

    #[test]
    fn only_files_inside_the_working_copy() {
        let dir = folder("inside");
        let root = dir.join("wc");
        assert!(resolve(&root, "Art/Hero 1.png").unwrap().ends_with("Hero 1.png"));
        assert!(resolve(&root, "/Art/Hero 1.png").is_ok());
        for bad in ["", "../secret.txt", "Art/../../secret.txt", ".lore/config.toml", "Art", "Art/None.png"] {
            assert!(resolve(&root, bad).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("secret.txt"), root.join("link.txt")).unwrap();
            std::os::unix::fs::symlink(root.join(".lore/config.toml"), root.join("config.txt")).unwrap();
            assert!(resolve(&root, "link.txt").is_err());
            assert!(resolve(&root, "config.txt").is_err());
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn files_that_run_are_refused() {
        for name in ["Setup.EXE", "build.bat", "go.command", "tool.py", "a.txt.lnk"] {
            assert!(runs(Path::new(name)), "{name}");
        }
        for name in ["Hero.uasset", "Map.umap", "a.png", "Game.cpp", "Game.uproject", "notes.md", "exe"] {
            assert!(!runs(Path::new(name)), "{name}");
        }
        let dir = folder("runs");
        std::fs::write(dir.join("wc/run.bat"), "x").unwrap();
        assert!(open(&dir.join("wc"), "run.bat").unwrap_err().starts_with("Not opened"));
        #[cfg(unix)]
        {
            // A harmless name that leads to a script, and a program without an extension.
            use std::os::unix::fs::PermissionsExt;
            std::os::unix::fs::symlink("run.bat", dir.join("wc/readme.txt")).unwrap();
            assert!(open(&dir.join("wc"), "readme.txt").unwrap_err().starts_with("Not opened"));
            let program = dir.join("wc/program");
            std::fs::write(&program, "x").unwrap();
            assert!(!runs(&program));
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(runs(&program));
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn verbatim_prefix_is_dropped() {
        let plain = |text: &str| String::from_utf16(&shell_path(&text.encode_utf16().collect::<Vec<_>>())).unwrap();
        assert_eq!(plain(r"\\?\C:\Game\a.png"), r"C:\Game\a.png");
        assert_eq!(plain(r"\\?\UNC\nas\Game\a.png"), r"\\nas\Game\a.png");
        assert_eq!(plain(r"C:\Game\a.png"), r"C:\Game\a.png");
    }
}
