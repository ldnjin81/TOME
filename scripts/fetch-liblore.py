#!/usr/bin/env python3
"""Fetches Lore's prebuilt C library (liblore) for TOME's build.

Reads the version and checksums from third_party/liblore.toml, downloads
liblore-v<version>-<target>.(tar.gz|zip) from Lore's GitHub release, checks its SHA-256 and
unpacks it into third_party/liblore/<target>/ (lore.h, the library, its notices).

With --server it also fetches Lore's server (loreserver-v<version>-<target>) into
third_party/liblore/<target>/server/, for the integration tests (scripts/test-auth.py).

Usage: scripts/fetch-liblore.py [--server] [<target> ...]   (default: the host's target)
Standard library only.
"""
import hashlib
import io
import platform
import re
import sys
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PIN = ROOT / "third_party" / "liblore.toml"


def host_target():
    machine = platform.machine().lower()
    if sys.platform == "darwin":
        return "aarch64-apple-darwin" if machine in ("arm64", "aarch64") else "x86_64-apple-darwin"
    if sys.platform == "win32":
        return "x86_64-pc-windows-msvc"
    return ("aarch64" if machine in ("arm64", "aarch64") else "x86_64") + "-unknown-linux-gnu"


def fetch(name, url, out, sums):
    print(f"{name} -> {out}")
    data = urllib.request.urlopen(url, timeout=300).read()
    digest = hashlib.sha256(data).hexdigest()
    if name not in sums:
        raise SystemExit(f"no checksum for {name} in {PIN} (it is {digest})")
    if sums[name] != digest:
        raise SystemExit(f"checksum mismatch for {name}: {digest}")
    out.mkdir(parents=True, exist_ok=True)
    if name.endswith(".zip"):
        zipfile.ZipFile(io.BytesIO(data)).extractall(out)
    else:
        tarfile.open(fileobj=io.BytesIO(data), mode="r:gz").extractall(out, filter="data")


def main(args):
    server = "--server" in args
    targets = [a for a in args if a != "--server"]
    text = PIN.read_text()
    version = re.search(r'^version = "([^"]+)"', text, re.M).group(1)
    sums = dict(re.findall(r'^"([^"]+)" = "([0-9a-f]{64})"', text, re.M))
    for target in targets or [host_target()]:
        ext = "zip" if "windows" in target else "tar.gz"
        base = f"https://github.com/EpicGames/lore/releases/download/v{version}"
        out = ROOT / "third_party" / "liblore" / target
        fetch(f"liblore-v{version}-{target}.{ext}", f"{base}/liblore-v{version}-{target}.{ext}", out, sums)
        if server:
            fetch(f"loreserver-v{version}-{target}.{ext}", f"{base}/loreserver-v{version}-{target}.{ext}", out / "server", sums)
        (out / "VERSION").write_text(version + "\n")


if __name__ == "__main__":
    main(sys.argv[1:])
