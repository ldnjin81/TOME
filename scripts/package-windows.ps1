# Builds the Windows installer (NSIS, installs for the current user) and the portable zip.
# Run on Windows from anywhere, with cargo and node on PATH:
#   powershell -ExecutionPolicy Bypass -File scripts\package-windows.ps1
# Output: <target>\release\bundle\nsis\TOME_<version>_x64-setup.exe
#         <target>\release\bundle\portable\TOME_<version>_x64_portable.zip
# <target> is CARGO_TARGET_DIR when set (useful while a built tome.exe is running), else target.
# THIRD-PARTY-NOTICES.md must be current (python3 scripts/third_party_notices.py).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path THIRD-PARTY-NOTICES.md)) { throw 'THIRD-PARTY-NOTICES.md is missing: run scripts/third_party_notices.py' }
$config = Get-Content src-tauri\tauri.conf.json -Raw | ConvertFrom-Json
$version = $config.version
$target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $root 'target' }
$release = Join-Path $target 'release'

# The first run downloads the NSIS tools into Tauri's own cache.
& ui\node_modules\.bin\tauri build --bundles nsis
if ($LASTEXITCODE) { throw 'tauri build failed' }
# Tauri names the installer after the product name ("TOME for Lore", see src-tauri/windows/hooks.nsh);
# releases and the updater keep the file name TOME_<version>_x64-setup.exe.
$nsis = Join-Path $release 'bundle\nsis'
Copy-Item (Join-Path $nsis "$($config.productName)_${version}_x64-setup.exe") (Join-Path $nsis "TOME_${version}_x64-setup.exe") -Force

$stage = Join-Path $env:TEMP 'tome-portable'
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory $stage | Out-Null
Copy-Item (Join-Path $release 'tome.exe'), LICENSE, THIRD-PARTY-NOTICES.md, README.md, README.ko.md $stage
# Lore's C library and its notices go next to tome.exe (scripts/fetch-liblore.py fetched them).
$liblore = Join-Path $root 'third_party\liblore\x86_64-pc-windows-msvc'
Copy-Item (Join-Path $liblore 'lore.dll') $stage
Copy-Item (Join-Path $liblore 'THIRD-PARTY-NOTICES.txt') (Join-Path $stage 'lore.THIRD-PARTY-NOTICES.txt')
# 포터블 실행에서는 설치형 자동 업데이트를 사용하지 않는다.
Set-Content -Path (Join-Path $stage 'portable.txt') -Value 'TOME portable' -Encoding ascii
$out = Join-Path $release 'bundle\portable'
New-Item -ItemType Directory -Force $out | Out-Null
$zip = Join-Path $out "TOME_${version}_x64_portable.zip"
Compress-Archive -Path "$stage\*" -DestinationPath $zip -Force
Remove-Item -Recurse -Force $stage

Get-ChildItem (Join-Path $release "bundle\nsis\TOME_${version}_x64-setup.exe"), $zip | ForEach-Object {
  '{0}  {1:N1} MB  sha256 {2}' -f $_.FullName, ($_.Length / 1MB), (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower()
}
