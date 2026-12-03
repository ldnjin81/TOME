# Code signing policy

TOME for Lore's Windows installer (`TOME_<version>_x64-setup.exe`) and the `tome.exe` in the portable zip are built from this repository by GitHub Actions ([`.github/workflows/release.yml`](../.github/workflows/release.yml)). Only files built that way are signed: nothing built on a personal machine is.

<!-- After SignPath Foundation accepts the project, add:
Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).
-->

## Team

TOME is maintained by one person, who holds every role. Their GitHub account uses multi-factor authentication.

| Role | Members | What they do |
| --- | --- | --- |
| Committers and reviewers | [ldnjin81](https://github.com/ldnjin81) | Change the source. Review every pull request from anyone else before it is merged. |
| Approvers | [ldnjin81](https://github.com/ldnjin81) | Approve each signing request, one release at a time. |

No one else has write access to the repository.

## What is signed

- `tome.exe` and the NSIS installer, built by the `Release` workflow from a `vX.Y.Z` tag.
- `lore.dll` is Lore's C library, released by Epic Games under the MIT License ([EpicGames/lore releases](https://github.com/EpicGames/lore/releases)). TOME ships it unchanged next to `tome.exe` and does not sign it: it is upstream code. `scripts/fetch-liblore.py` checks its SHA-256 against [`third_party/liblore.toml`](../third_party/liblore.toml).

## Privacy

Apart from the update check, which you can turn off, TOME connects to other systems only when you ask it to:

- **Lore servers.** TOME connects only to the Lore servers of the repositories you open, clone or log in to, the same way the `lore` command line does.
- **Update check.** At startup TOME asks GitHub (`github.com/ldnjin81/TOME/releases/latest/download/latest.json`) whether a newer version exists. It sends no data about you or your repositories. Turn it off in the setup dialog: *TOME updates* → *Check for updates at startup*.
- **Custom tools** that you configure run the programs you choose, with the arguments you choose.

TOME collects no telemetry. Lore's own library is covered by [Lore's notices](https://github.com/EpicGames/lore).

## Uninstall

The installer adds TOME to *Settings → Apps → Installed apps* in Windows; uninstall it there. The portable zip installs nothing: delete its folder. Settings are kept in `%APPDATA%\dev.ldnjin.tome`.
