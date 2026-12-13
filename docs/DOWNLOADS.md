# Downloads

Scout can download direct links itself, hand torrents to a torrent client, and optionally apply the Goldberg Steam Emulator fork (gbe_fork) to "Clean Steam files" builds. Code lives in `src/main/downloads/`, with pure helpers in `src/shared/downloads.ts`.

## Download menu

Each link in a build's Download menu gets one action:

| Link | Action |
| --- | --- |
| Direct file (`kind: 'direct'`, cs.rin.ru attachments, `.zip`/`.7z`/`.rar`/`.001` paths) | **Download** with Scout. A multi-part mirror shows **Download N parts**. |
| `.torrent` or magnet | **Open in <client>**, or a client picker when Settings says Ask each time |
| File-host page | **Open in browser** |

Every row also has Copy link. The main button uses the preferred upload's first unwarned mirror.

The link kind is only a hint. If a download answers with an HTML page (by `Content-Type`, unless `Content-Disposition` names a file), Scout stops, writes nothing, and opens the page in the browser. cs.rin.ru URLs use the signed-in `persist:csrin` session. If the forum's security check answers, Scout passes it with a normal forum page and retries once. Every other host uses the default session. Redirects are followed by hand, and each hop is checked again.

## Downloader

- Streams to `<name>.download` in the download folder, then renames it. Nothing is held in memory, so large files are fine. A stall of 90 seconds counts as a network error.
- File names come from `Content-Disposition` or the URL, are made Windows-safe, and never replace an existing file (`name (2).ext`). Paths with `..`, drive letters, reserved names or alternate streams are refused.
- Multi-part sets (`.part1.rar`, `.7z.001` or a "Part 1/3" note) download every part before extraction, into their own `<game> <version> parts` folder so the volume names always match. A gap or a warned mirror in the set stops the download before it starts.
- Archives extract into `<download folder>\<game> <version>`. Scout prefers an installed 7-Zip and falls back to the bundled `7zip-bin` (7z and zip only). A RAR without 7-Zip is left in place with a note. Scout lists the archive first and refuses links, special files and paths outside the folder.
- Passwords: a password named in the post (for example "password: s3cret") is tried first, then `cs.rin.ru`, which is always tried. For an encrypted archive, the entry details show which one worked.
- **Delete archives after extracting** (Settings, on by default) deletes the archive files Scout downloaded for that entry, every part included, but only after every volume extracted successfully. Nothing is deleted when extraction fails, is skipped (a RAR without 7-Zip) or is blocked by antivirus. The entry details then show the file names with "Deleted after extracting", and Show in folder reveals the extracted folder.
- Scout never runs or opens downloaded files. Show in folder only reveals them in Explorer.
- The list is saved to `downloads.json` beside `settings.json`.
- If a file disappears, is locked, or cannot be read right after it was written, the message says antivirus probably took it, instead of a generic error.

## Resume

Pure logic lives in `src/main/downloads/resume.ts` (`tests/resume.test.mjs`).

- The first response's `ETag` and `Last-Modified` are stored with the entry, with the file name and size, per part.
- To continue, Scout sends `Range: bytes=<size of the .download file>-` and `If-Range` with the strong ETag, or Last-Modified when the ETag is weak or missing. Without either validator it starts the part over, because it cannot tell whether the file changed.
- A `206` whose `Content-Range` starts at that offset (and whose total and ETag still match) is appended. A `200` means the server ignored the range or the file changed: Scout truncates the partial file and saves that response from the start. A `416` at the known full size completes the part. The entry notes why a part started over.
- **Pause** keeps the partial file. **Resume** continues it. Resume also works on a failed download.
- Downloads running when Scout closes come back **Paused** on the next start, including ones closed during extraction (the half-extracted folder is replaced) or while applying the emulator.
- Network errors (connection lost or refused, timeouts, stalls, HTTP 408, 429 and 5xx) retry automatically after 2, 5, 10 and 20 seconds, resuming each time. The Downloads page shows "Retrying N of 4" with a countdown. After the fourth retry the download fails and can still be resumed by hand.
- Split sets resume per part. Finished parts are kept.
- **Cancel** deletes the partial file and any parts already downloaded. **Remove from list** on a paused or failed entry deletes only the partial file.

## Torrent clients

Scout looks for qBittorrent, Transmission, Deluge, BitTorrent and µTorrent in their usual folders, App Paths, uninstall entries, and the program registered for `magnet:` links. Settings offers the detected clients, System default and Ask each time. Magnets are passed to the client with `execFile` and no shell. System default uses `shell.openExternal`. A `.torrent` link is downloaded to `%TEMP%\Scout\torrents` (with forum cookies for cs.rin.ru), checked to look like a torrent file, and passed to the client.

## gbe_fork

The setting **Apply Goldberg emulator to Clean Steam files** is off by default. Turning it on shows a confirmation inside the settings row with the release version, size and date from the GitHub API, the install folder, the antivirus warning, what applying changes, and the DRM limit. Nothing downloads until the user clicks Install. The switch turns on only after the install succeeds.

Install checks:

- The release comes from `Detanup01/gbe_fork` and the asset URL is under that repository's release downloads. It must be uploaded by `github-actions[bot]`.
- The archive must match the SHA-256 digest GitHub publishes for the asset.
- Scout extracts only `release/regular/x64/steam_api64.dll` and `release/regular/x86/steam_api.dll` (layout checked on `release-2026_09_27`, asset `emu-win-release-vs26.7z`), checks their PE architecture, and stores them with a `scout.json` manifest of their hashes in `%APPDATA%\Scout\tools\gbe_fork\<version>`.

Check for updates never installs anything until the user clicks Update. Remove deletes the tools folder and turns the setting off. Backups in game folders stay, so Restore still works.

Applying, after a Clean Steam files download extracts (or with **Apply emulator** on a finished download):

1. Find every `steam_api.dll` and `steam_api64.dll`. The PE header decides the architecture, falling back to the name.
2. Copy each original to `<dll>.scout-original`. An existing backup is never overwritten, so a new one gets a `-2` suffix.
3. Copy in the matching gbe_fork DLL and check its hash afterwards.
4. Write `steam_settings/steam_appid.txt` next to it with the Steam app ID, unless one exists. This is the minimal setup from gbe_fork's `README.release.md`.
5. Write `steam_settings/steam_interfaces.txt` from the original DLL, unless one exists or nothing was found. Scout scans the original's bytes with the same pattern list as gbe_fork's `tools/generate_interfaces/generate_interfaces.cpp` (SteamClient###, SteamUser###, STEAMAPPS_INTERFACE_VERSION### and the rest, in its order). As in that tool, newer SDKs that name SteamClient017 keep only that SteamClient entry. Scout does not run gbe_fork's tool.

The entry records each change, so Downloads shows **Emulator applied** and **Restore original files**. Restore puts the originals back and removes only the files Scout added (`steam_appid.txt`, `steam_interfaces.txt`) and folders it created, when empty. If antivirus removes a copied DLL, Scout puts the originals back and says so.

Limits: games with SteamStub, Denuvo or other DRM need more than the emulator.

The planning is pure and tested over lists of paths in `src/main/downloads/emulatorPlan.ts` (`tests/emulator.test.mjs`).

## Antivirus

Windows Defender reports gbe_fork's archive as `Trojan:Win32/Suschil!rfn`, a heuristic false positive common for emulator DLLs, and quarantines it as it is written. Scout then shows that antivirus probably blocked the install, with a link to the gbe_fork repository, and suggests allowing the install folder. Scout never changes antivirus settings.
