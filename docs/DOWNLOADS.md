# Downloads

Scout can download direct links and links on supported file hosts itself, hand torrents to a torrent client, and optionally apply the Goldberg Steam Emulator fork (gbe_fork) to "Clean Steam files" builds. Code lives in `src/main/downloads/`, with pure helpers in `src/shared/downloads.ts` and `src/shared/hosts.ts`.

## Download menu

Each link in a build's Download menu gets one action:

| Link | Action |
| --- | --- |
| Direct file (`kind: 'direct'`, cs.rin.ru attachments, `.zip`/`.7z`/`.rar`/`.001` paths) | **Download** with Scout. A multi-part mirror shows **Download N parts**. |
| Supported file host (see [File hosts](#file-hosts)) | **Download** with Scout, after resolving the host's page to the real file |
| `.torrent` or magnet | **Open in <client>**, or a client picker when Settings says Ask each time |
| Other file-host page | **Open in Scout** (contained in-app browser that captures downloads) |

Every row also has Copy link. The main button uses the preferred upload's first unwarned mirror that Scout can download or send to a torrent client, else its first unwarned mirror.

The link kind is only a hint. If a download answers with an HTML page (by `Content-Type`, unless `Content-Disposition` names a file), Scout stops, writes nothing, and opens the page in Scout's in-app browser. cs.rin.ru URLs use the signed-in `persist:csrin` session. If the forum's security check answers, Scout passes it with a normal forum page and retries once. Every other host uses the default session. Redirects are followed by hand, and each hop is checked again.

## Downloader

- Streams to `<name>.download` in the download folder, then renames it. Nothing is held in memory, so large files are fine. A stall of 90 seconds counts as a network error.
- File names come from `Content-Disposition` or the URL, are made Windows-safe, and never replace an existing file (`name (2).ext`). Paths with `..`, drive letters, reserved names or alternate streams are refused.
- Multi-part sets (`.part1.rar`, `.7z.001` or a "Part 1/3" note) download every part before extraction, into their own `<game> <version> parts` folder so the volume names always match. A gap or a warned mirror in the set stops the download before it starts.
- Archives extract into `<download folder>\<game> <version>`. Scout prefers an installed 7-Zip, uses an installed WinRAR (`UnRAR.exe`/`Rar.exe`) for RAR archives, and falls back to the bundled `7zip-bin` (7z and zip only). A RAR without 7-Zip or WinRAR is left in place with a note. Scout lists the archive first and refuses links, special files and paths outside the folder.
- Passwords: a password named in the post (for example "password: s3cret") is tried first, then `cs.rin.ru`, which is always tried. For an encrypted archive, the entry details show which one worked.
- **Delete archives after extracting** (Settings, on by default) deletes the archive files Scout downloaded for that entry, every part included, but only after every volume extracted successfully. Nothing is deleted when extraction fails, is skipped (a RAR without 7-Zip or WinRAR) or is blocked by antivirus. The entry details then show the file names with "Deleted after extracting", and Show in folder reveals the extracted folder.
- The downloader never runs or opens downloaded files. Show in folder only reveals them in Explorer. A finished, extracted download is added to the [library](LIBRARY.md), where Play starts the game only when you click it.
- The list is saved to `downloads.json` beside `settings.json`.
- If a file disappears, is locked, or cannot be read right after it was written, the message says antivirus probably took it, instead of a generic error.

## File hosts

Forum posts mostly link to file hosts that show a page before the file. For the hosts below, Scout resolves the link to the real file before downloading. URL matching is in `src/shared/hosts.ts` (used by the menu and the main process). Each host has a resolver module in `src/main/downloads/hosts/`, all with the same interface (`matches(url)`, `resolve(url, ctx)` returning files with a URL, file name, exact size and checksums when known). The context carries the abort signal, a stage reporter and the passwords to try (the post's, then `cs.rin.ru`). Page and API parsing is pure, in `hosts/parse.ts`, and tested in `tests/hosts.test.mjs` with small hand-written fixtures.

| Host | How Scout gets the file | Checked after download |
| --- | --- | --- |
| pixeldrain (`/u/<id>`, `/l/<id>` lists) | Name, size and SHA-256 from pixeldrain's API (`/api/file/<id>/info`). The bytes always come from the mirror `cdn.pixeldrain.eu.cc`, never from pixeldrain itself, with no setting. Scout asks the mirror's `/u/<id>` which node to use (it redirects to `cdnNN.pixeldrain.eu.cc`) and downloads `/api/file/<id>?download` from that node. The mirror's own redirect target, `/api/filesystem/u/<id>`, answered 404 on every node in December 2026. | Size and SHA-256. A mismatch deletes the file and fails with "does not match what pixeldrain publishes". |
| gofile (`/d/<code>`) | A hidden window opens the folder page, which creates a guest account. Scout then calls `api.gofile.io/contents/<code>` from inside the page with the page's own `generateWT()` for the `X-Website-Token` header. gofile rotates that secret and bans IPs that send stale tokens, so Scout never computes it itself. Folder passwords are sent as SHA-256. Files download with the guest token cookie. | MD5, when gofile lists it |
| multiup (`/<hash>`, `/download/<hash>/...`, `/project/<hash>`) | Plain requests. A file's mirror list is a POST to `/en/mirror/<hash>` with the page's CSRF token. Scout keeps the mirrors it supports, ordered by multiup's validity flag (valid, unknown, then invalid, since the flag is often stale) and then by host preference: pixeldrain, origrid, gofile, vikingfile, mocha. It tries them in that order. A project asks for a password (post password, then `cs.rin.ru`), and each of its files becomes one part of a multi-part set. | Whatever the chosen mirror publishes |
| filecrypt (`/Container/<id>.html`) | A hidden window passes Cloudflare on its own. filecrypt then shows its own captcha, so Scout shows the window with one line in the title bar ("Close any ad, then solve the check in this window") and waits up to six minutes while the check is on screen. A solve just before that makes the page reload, so any other state gets one more minute to show the container. Scout never tries to solve a captcha. Container passwords are tried the same way. Each mirror row's `/Link/<id>.html` page redirects to the host, which Scout captures and resolves with the other resolvers, up to three supported mirrors per file. DLC and Click'n'Load are not used. | Whatever the chosen mirror publishes |
| privatebin (`/?<16-hex>#<key>`, e.g. `privatebin.rinuploads.org`) | Opens the paste in a hidden window so PrivateBin decrypts the `#<key>` client-side (showing the window if Cloudflare asks for a check, and trying known passwords if the paste asks for one). Extracts supported mirror links (preferring direct hosts like pixeldrain over container hosts like multiup) and any password named in the paste, then resolves the chosen mirror with fallback alternatives. | Whatever the chosen mirror publishes |
| vikingfile (`/f/<id>`) | A hidden window lets the page's Cloudflare Turnstile check run (it passes on its own), and the page then fills `#download-link` with `vikingfile.com/d/...`, which redirects to a presigned S3 URL. If the check asks for a click, Scout shows the window. | Nothing published |
| mocha (`/share/<token>`) | Name and exact size from `api.mocha.my/api/shares/<token>`. A hidden window clicks Download file. The page says the first two clicks open ads, which Scout refuses as popups. The next click runs Turnstile and the page navigates to a signed storage URL (valid for a day, for example `stor9.zeppla.online/<id>/<name>?token=...&expires=...`), which Scout captures. Only an https URL whose last path segment is the share's file name and that carries a `token` counts, so an ad the page navigates to is ignored. If the check asks for a click, Scout shows the window. | Size |
| origrid (`/d/<id>`) | Plain request. The page's download button links to `/dl/<token>` (valid for about five minutes), which redirects to a presigned R2 URL. Any `waitSeconds` the page states is waited out with a countdown. | Size |

Hidden windows use the persistent `persist:hosts` session and keep Electron's own user agent. Removing even the Electron token made vikingfile's Turnstile fail in testing. The windows are sandboxed with context isolation and no preload. The session refuses every permission request (notifications, camera, opening apps through custom protocols and the rest), and pages and frames cannot navigate to anything but web pages. Popups are refused and downloads a page starts are captured and cancelled, so Scout downloads them itself.

How it fits the downloader:

- A part is a `DownloadSource`: a link, alternatives (multiup mirrors, filecrypt rows), and once resolved, the file URL. A link that holds several files (a multiup project, a filecrypt container, a gofile folder, a pixeldrain list) is replaced by one part per file, in a `<game> <version> parts` folder.
- The Downloads page shows the stage below the row, for example "Resolving multiup mirrors", "Waiting for vikingfile" or "Waiting for you to solve the filecrypt check".
- The resolved URL is kept with the entry. Resume reuses it with a Range request. If it answers 401, 403, 404 or 410, a page, or its server name no longer resolves, Scout resolves the link again once and continues the partial file with the new URL.
- If a link cannot be resolved (deleted file, no supported mirror, wrong password, check window closed), Scout opens it in the in-app browser and the row says why, for example "None of the multiup mirrors Scout supports worked. gofile says this file or folder does not exist." Network errors while resolving are retried like download errors instead.
- A finished file is checked against every size and checksum the host published. Entry details show the source and what was checked.
- `SCOUT_NO_BROWSER=1` makes the downloader log the links it would open in the browser instead, for automated checks.

## In-app browser

Links that need manual interaction (unsupported hosts such as 1fichier, MEGA, Google Drive or DataNodes, or resolver fallbacks) open inside Scout's **Browser** page (`src/main/downloads/inAppBrowser.ts`, `src/main/downloads/browserPolicy.ts`) instead of the system browser:

- Uses a sandboxed Electron `WebContentsView` attached to the main window in the `persist:hosts` session, with audio muted, all browser permissions refused, and non-HTTP(S) navigations blocked.
- Intercepts any download started on the page via `will-download`, saves directly to `<download folder>\<name>.download` without an OS Save As dialog, and hands it to the download manager. Once the browser finishes transferring the file, Scout runs the regular pipeline: extraction (with the post's archive passwords and `cs.rin.ru`), optional archive clean-up, optional `gbe_fork` emulator, and adding to the library.
- Active browser downloads support Pause, Resume and Cancel from the Downloads page, and continue running hidden if you switch away from or close the Browser view.
- Shows copyable archive password chips from the forum post, a **Download with Scout** shortcut whenever you navigate onto a supported host, and an **Open in system browser** escape hatch.
- Includes a built-in popup blocker (ignores background popunders, navigates same-site and known file-host popups inside the view, and blocks third-party popups with an **Open anyway** override) and a built-in ad/tracker blocker enabled by default with an **Adblock on / Adblock off** toggle in the toolbar that reloads the page. Main-frame navigations, same-site requests, and captcha providers (Cloudflare Turnstile, hCaptcha, reCAPTCHA, CutCaptcha) are never blocked.

### Verified live

Checked in the built app on December 13, 2026, with the user's test links for one small game:

| Host | Result |
| --- | --- |
| pixeldrain | Full download from `cdn48.pixeldrain.eu.cc`, size and SHA-256 matched pixeldrain's API, the 7z extracted. A second download paused at 256 KB on `cdn41` and resumed to a verified file. |
| filecrypt | The container's own captcha appeared and Scout showed the window. After the user solved it, the container led to a pixeldrain row and Scout downloaded the 198 MB RAR through the mirror with size and SHA-256 matching. |
| origrid, vikingfile, mocha | Each resolved, paused after the first bytes, resumed with a Range request and finished. All three files have the same SHA-256. origrid and mocha sizes were checked. |
| gofile | Resolved and downloaded a small test upload (not from cs.rin.ru) with size and MD5 matching. Resume was not tested. |
| multiup | A file link and a password-protected project (opened with `cs.rin.ru`, 96 parts) both resolved. Their only supported mirrors, gofile and vikingfile, are deleted on those hosts, so Scout opened the links in the browser. Their working mirrors (1fichier, free.fr, megaup, mixdrop, rapidgator) are not supported. |

### The pixeldrain mirror on this network

`cdn.pixeldrain.eu.cc` works in Firefox but failed in Chrome, Electron's `net.fetch`, curl, OpenSSL and Node's `https` and `fetch` alike, with TLS alert 49 "access denied" during the handshake. It is not the server or user-agent sniffing:

- The alert comes back within 1 to 2 ms whatever the destination. Sending that name as SNI to GitHub's or Google's servers gets the same alert, while other names to the same addresses work. Something on the local network path (this PC or the router) matches the name in the TLS handshake and in plain DNS and answers for the server.
- After it sees the name, it also blocks the mirror's IP address for every name, from a few minutes to about half an hour in testing.
- Firefox gets through because it uses DNS over HTTPS and Encrypted Client Hello (the mirror publishes an ECH key in its HTTPS DNS record, with `cloudflare-ech.com` as the outer name), so the name never appears in the clear.

Scout does the same through Chromium's stack, so the transfer keeps streaming, Range resume, retry and cancel. `src/main/services/dns.ts` turns on Chromium's built-in resolver with DNS over HTTPS in secure mode (Cloudflare, Google, Quad9) for the whole app at startup, and turns QUIC off, because a QUIC handshake carries the name in the clear. Chromium then reads the ECH key from the HTTPS record and encrypts the name. Automatic mode is not enough: the first lookups go over plain DNS before DNS over HTTPS is confirmed, and that alone got the address blocked. If no DNS-over-HTTPS server answers at startup, Scout falls back to the system resolver and refuses to contact the mirror at all (any `*.pixeldrain.eu.cc` host, checked again on every redirect), because one plain attempt blocks the address. The pixeldrain link then opens in the browser with that reason.

## Resume

Pure logic lives in `src/main/downloads/resume.ts` (`tests/resume.test.mjs`).

- The first response's `ETag` and `Last-Modified` are stored with the entry, with the file name and size, per part.
- To continue, Scout sends `Range: bytes=<size of the .download file>-` and `If-Range` with the strong ETag, or Last-Modified when the ETag is weak or missing. Without either validator it starts the part over, because it cannot tell whether the file changed. An error status (other than 416) to a ranged request keeps the partial file, so a retry or a freshly resolved URL can continue it.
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
