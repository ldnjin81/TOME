//! Links Lore's prebuilt C library. The release archives (liblore-v<version>-<target>) are
//! fetched by scripts/fetch-liblore.py into third_party/liblore/<target>/; LORE_LIB_DIR
//! overrides the folder.
use std::path::PathBuf;

fn main() {
    let target = std::env::var("TARGET").unwrap();
    let dir = match std::env::var("LORE_LIB_DIR") {
        Ok(dir) => PathBuf::from(dir),
        Err(_) => PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../third_party/liblore").join(&target),
    };
    println!("cargo:rerun-if-env-changed=LORE_LIB_DIR");
    println!("cargo:rerun-if-changed={}", dir.display());
    if !dir.is_dir() {
        panic!("liblore for {target} not found in {}: run scripts/fetch-liblore.py", dir.display());
    }
    // Link from a copy in OUT_DIR: cargo puts link-search folders inside the target folder on
    // the library path when it runs tests and binaries, so they find the library there.
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let files: &[&str] = if target.contains("windows") {
        &["lore.dll", "lore.dll.lib"]
    } else if target.contains("apple") {
        &["liblore.dylib"]
    } else {
        &["liblore.so"]
    };
    for file in files {
        std::fs::copy(dir.join(file), out.join(file)).unwrap_or_else(|e| panic!("copying {file}: {e}"));
    }
    // Windows links the import library; the linker looks for <name>.lib.
    if target.contains("windows") {
        std::fs::copy(out.join("lore.dll.lib"), out.join("lore.lib")).expect("copying lore.dll.lib to lore.lib");
    }
    println!("cargo:rustc-link-search=native={}", out.display());
    // Dependents (the app) copy the library next to their executable from here.
    println!("cargo:lib_dir={}", out.display());
}
