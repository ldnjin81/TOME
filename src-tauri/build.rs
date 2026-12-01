fn main() {
    // Lore's C library goes next to the executable (lore-sys found it; see crates/lore-sys):
    // Windows loads lore.dll from there, and the macOS binary looks there through its rpath.
    if let Ok(dir) = std::env::var("DEP_LORE_LIB_DIR") {
        let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
        // OUT_DIR is target/<profile>/build/<crate>/out.
        let profile = out.ancestors().nth(3).unwrap().to_path_buf();
        for file in ["lore.dll", "liblore.dylib", "liblore.so"] {
            let from = std::path::Path::new(&dir).join(file);
            if from.exists() {
                std::fs::copy(&from, profile.join(file)).expect("copying Lore's library next to the executable");
            }
        }
    }
    let target = std::env::var("TARGET").unwrap();
    if target.contains("apple") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,@executable_path");
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,@executable_path/../Frameworks");
    }
    if target.contains("windows") && target.contains("msvc") {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("windows").join("test.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}", manifest.display());
    }
    if target.contains("linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,$ORIGIN");
    }
    tauri_build::build()
}
