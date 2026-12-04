# Releasing a version

How the owner publishes a new version of ABA Workbench, and how the installed apps find it (owner's decisions, 2026-12-03). Only the owner tags and publishes; no worker pushes a tag or edits a release. What the release workflow checks, job by job: [windows.md](windows.md#publishing-a-release) and [macos.md](macos.md#what-the-release-workflow-checks).

## How the apps update

- **Windows** updates itself with [electron-updater](https://www.electron.build/auto-update) (pinned in `package.json`; `src/main/updates.ts`). When the packaged app opens, it asks this repository's GitHub Releases for the release marked **Latest** (never a pre-release or a draft), reads its `latest.yml` and, when the version is newer, downloads the installer in the background (only the changed blocks when the `.blockmap` allows it). The download's SHA-512 must match `latest.yml` before anything runs; the installer is unsigned, so no signature is checked. When the download is ready she sees "Hay una versión nueva… lista" with **Actualizar ahora** and **Más tarde**. **Más tarde** installs it silently when she closes the app, after the app's usual close (pending saves first, "Volver / Cerrar de todos modos" if a save failed). **Actualizar ahora** waits while an AI request runs or a change is not saved yet, says so, and she tries again; otherwise the app closes the same way and starts again on the new version.
- **Mac** never installs anything itself (that needs an Apple Developer ID signature). When the packaged app opens it asks GitHub for the latest stable release (`api.github.com/repos/JulioCesar97DB/aba-workbench/releases/latest`) and, when it is newer, shows a notice whose button opens the release page in her browser; she downloads the new `.dmg` and drags the app onto Applications, as the first time.
- Either check runs in the main process, once per launch; an offline or failed check is logged in one line and never shown. It sends GitHub nothing about her cases: only the requests any download makes (the app's address on the internet, its version in the user agent). Development builds and the tests never check (`--no-update-check`).
- Her data is never touched: the cases folder (`~/ABA Workbench` or the one chosen in Settings) is outside the install folder, and `settings.json` and `credentials.json` are in the app's data folder, which neither the installer nor its uninstaller clears (`deleteAppDataOnUninstall: false`). The release workflow installs a newer build over an installed one exactly as electron-updater does (`/S --updated`) and checks every file byte for byte, then opens her case in the updated app.

**The first version with the updater (the first release after 0.3.0) must be installed by hand once**, on Windows and on the Mac: 0.3.0 and earlier have no updater and never look for a new version. From then on Windows updates itself and the Mac shows the notice.

## Steps

1. **Raise the version on `dev`.** In a pull request to `dev`, set `version` in `package.json` to the new `X.Y.Z` (a plain version: no suffix for a version the apps should update to), change the README's [Download](../README.md#download) links to the new file names, and add the version's release notes as `docs/release-notes/X.Y.Z.md` (for her, in Spanish; see [0.4.0.md](release-notes/0.4.0.md)). The release body starts with that file, followed by the files' names, how to install them and their SHA-256; without the file the release workflow fails before it creates the release, and on every pull request it assembles the notes and prints them in its log, so a missing file shows before the tag. Merge it once its checks pass.
2. **`dev` → `main`.** Open a pull request from `dev` to `main` and merge it once `ci.yml` and `release.yml` have passed on it.
3. **Tag `main`.**

   ```sh
   git switch main && git pull
   git tag vX.Y.Z          # the same as package.json's version
   git push origin vX.Y.Z
   ```

4. **The release workflow publishes it** (`.github/workflows/release.yml`): it builds and checks both installers again, assembles the release notes from `docs/release-notes/X.Y.Z.md`, then creates the release for the tag, never a draft, a normal release marked **Latest** for a plain `vX.Y.Z`, with:
   - `ABA-Workbench-Setup-X.Y.Z-windows-x64.exe` and its `.sha256`;
   - `latest.yml`, the update feed: it names that same `.exe` with its size and SHA-512;
   - `ABA-Workbench-Setup-X.Y.Z-windows-x64.exe.blockmap`, for downloading only what changed;
   - `ABA-Workbench-X.Y.Z-macos-universal.dmg` and its `.sha256`.

   Its last step checks the release is not a draft, not a pre-release, is GitHub's latest, and has `latest.yml` and the `.blockmap`.
5. **Check the release.** On the release page (`https://github.com/JulioCesar97DB/aba-workbench/releases/tag/vX.Y.Z`), under Assets: `latest.yml` and the `.blockmap` are there beside the installer, and the release is marked **Latest**, not **Pre-release**. Or: `gh release view vX.Y.Z --json isDraft,isPrerelease,assets`. Opening `latest.yml` shows `version: X.Y.Z` and `path: ABA-Workbench-Setup-X.Y.Z-windows-x64.exe`.

## Never

- **Never mark a release the apps should update to as a pre-release**, and never leave it a draft: the apps only look at the release GitHub marks Latest, so they would not see it (and an older release would stay Latest). A tag with a suffix (`vX.Y.Z-beta.1`) is published as a pre-release on purpose: installed apps never update to it.
- Never edit, replace or re-upload `latest.yml` or the installer of a published release by hand: `latest.yml`'s SHA-512 must match the installer's bytes, or every Windows app refuses the update.
- Never change `appId` (`io.github.juliocesar97db.aba-workbench`) or the installer's file name pattern: the update would install beside the old app, or not be found.
- Never publish a version lower than the current Latest: the apps never move back.

If publishing fails halfway, see [windows.md](windows.md#publishing-a-release): delete the partial release (the tag stays) and re-run the failed jobs.
