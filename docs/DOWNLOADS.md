# Downloads, File Hosts & Emulator

Scout handles direct file transfers, resolves popular file hosts, extracts multi-part archives safely, hands torrents off to your preferred client, and optionally applies the Goldberg Steam Emulator (`gbe_fork`) to Clean Steam files.

Main-process implementation lives in `src/main/downloads/`, with shared URL matching and pure helpers in `src/shared/downloads.ts` and `src/shared/hosts.ts`.

---

## How links are handled

Each mirror in a release's **Download** menu maps to an action based on its link type:

| Link type | Action in Scout |
| --- | --- |
| Direct file (cs.rin.ru attachments, `.zip`, `.7z`, `.rar`, `.001`, etc.) | **Download** directly with Scout (multi-part sets show **Download N parts**) |
| Supported file host (see below) | **Download** with Scout after resolving the host page to the real file |
| `.torrent` file or `magnet:` URI | **Open in `<client>`** (or prompt with a client picker) |
| Any other file-host page | **Open in Scout** (contained in-app browser with download capture) |

Every mirror row also provides **Copy link**. Even when a URL looks like a direct file, Scout inspects the actual HTTP response: if a server returns an HTML landing page instead of a file, Scout writes nothing and opens the page cleanly in the in-app Browser.

---

## Core downloader

- **Streaming & safety.** Files stream directly to `<name>.download` in your download folder and rename atomically on completion, so multi-gigabyte builds use minimal memory. Filenames are sanitized for Windows, never overwrite existing files (`name (2).ext`), and reject path traversal (`..`), drive letters, reserved device names, and NTFS alternate data streams.
- **Pause, resume & automatic retries.** Scout records `ETag` and `Last-Modified` validators per part and sends `Range` + `If-Range` requests when resuming. Active downloads paused by closing Scout return as **Paused** on next launch. Transient network failures, stalls (90 s), and HTTP `408` / `429` / `5xx` errors retry automatically with backoff (`2s → 5s → 10s → 20s`).
- **Multi-part sets.** Split archives (`.part1.rar`, `.7z.001`, or multi-part mirror sets) download every part into `<game> <version> parts` before extracting. Missing parts or warned mirrors abort before starting. If one part's link turns out to be a web page, that part goes to the in-app Browser and the other parts keep downloading; the entry waits for it there (see [Split archives in the Browser](#split-archives-in-the-browser)).
- **Safe archive extraction.** Archives extract into `<download folder>\<game> <version>`. Before extracting, Scout lists every archive entry and refuses symlinks, special files, and paths escaping the target folder.
  - Uses an installed **7-Zip** when available, **WinRAR** (`UnRAR.exe` / `Rar.exe`) for `.rar` files, and falls back to the bundled `7zip-bin` (`.7z` and `.zip`). If a `.rar` arrives without 7-Zip or WinRAR installed, Scout leaves the archive intact and tells you why.
  - **Passwords:** Any archive password found anywhere in the forum post is tried first, followed by `cs.rin.ru`.
  - **Auto-cleanup:** **Delete archives after extracting** (enabled by default in Settings) removes the downloaded archive parts *only* after every volume extracts cleanly.
- **Antivirus awareness.** If a file vanishes, becomes locked, or cannot be read immediately after writing, Scout reports that antivirus likely quarantined it instead of throwing an opaque I/O error. Scout never auto-runs downloaded files and never modifies antivirus settings.

---

## Supported file hosts

Scout includes modular resolvers in `src/main/downloads/hosts/` (with pure page/API parsers tested in `tests/hosts.test.mjs`):

| Host | Supported URLs | Resolution method | Post-download check |
| --- | --- | --- | --- |
| **pixeldrain** | `/u/<id>`, `/l/<id>` | Fetches metadata and SHA-256 from pixeldrain's API, then downloads bytes through the `cdn.pixeldrain.eu.cc` mirror (see [Encrypted DNS](#encrypted-dns-and-the-pixeldrain-mirror)). | Exact size & SHA-256 |
| **gofile** | `/d/<code>` | Loads the folder page in a hidden sandboxed window to obtain a guest session and fresh `X-Website-Token`, then calls `api.gofile.io/contents/<code>`. | MD5 (when published) |
| **filecrypt** | `/Container/<id>.html` | Passes initial checks silently, then shows the window so **you** can solve filecrypt's CAPTCHA (Scout never automates CAPTCHAs). Resolves up to 3 supported mirrors per file. | Chosen mirror's checks |
| **privatebin** | `/?<16-hex>#<key>` (e.g. `rinuploads.org`) | Decrypts the client-side paste in a hidden window, extracts mirror links and any listed archive password, and resolves preferred mirrors with fallbacks. | Chosen mirror's checks |
| **vikingfile** | `/f/<id>` | Runs the page check in a hidden window (showing the window if a click is required) and captures the presigned download redirect. | None |
| **mocha** | `/share/<token>` | Reads filename and exact size from Mocha's share API, handles the share download flow in a hidden window (blocking ad popups), and captures the signed storage URL. | Exact size |
| **origrid** | `/d/<id>` | Plain HTTP resolution; waits out any stated countdown before following the presigned R2 redirect. | Exact size |

### Security of hidden resolver windows

Hidden host windows run in an isolated `persist:hosts` session with `sandbox: true`, `contextIsolation: true`, and no preload script. All browser permissions are denied, popups are blocked, non-HTTP(S) navigations are refused, and triggered downloads are intercepted so Scout's own transfer manager streams and verifies the file.

If a resolved temporary URL expires (`401`/`403`/`404`/`410`) while resuming, Scout re-resolves the original link once and continues the partial `.download` file seamlessly. If a host cannot be resolved (deleted file, unsupported mirrors only, wrong password), Scout falls back to the in-app Browser and explains why.

### Encrypted DNS and the pixeldrain mirror

On some networks, plain DNS or plaintext TLS SNI triggers instant resets against `*.pixeldrain.eu.cc` (and temporarily blocks the mirror's IP). At startup, `src/main/services/dns.ts` configures Chromium's built-in resolver for **secure DNS-over-HTTPS** (Cloudflare, Google, Quad9) and disables QUIC so Chromium fetches the mirror's HTTPS DNS record and encrypts the hostname via **Encrypted Client Hello (ECH)**. If no DoH server is reachable at startup, Scout falls back to system DNS and refuses to contact the pixeldrain mirror rather than risking an unencrypted request, opening the link in the browser instead.

---

## In-app Browser

For unsupported hosts (such as 1fichier, MEGA, Google Drive, or DataNodes) or fallback links, Scout opens an embedded **Browser** tab (`src/main/downloads/inAppBrowser.ts`):

- Runs in a sandboxed `WebContentsView` (`persist:hosts`), audio muted, all permissions refused, non-HTTP(S) schemes blocked.
- Built-in **popup blocker** and toggleable **ad/tracker blocker** (on by default; never blocks main-frame navigation, same-site assets, or CAPTCHA providers like Turnstile, hCaptcha, reCAPTCHA, and CutCaptcha).
- Intercepts any file download via `will-download`, streams it directly into Scout's download folder without an OS Save dialog, and runs the full post-download pipeline (extraction, password attempts, optional cleanup, optional `gbe_fork`, and Library import).
- Displays copyable archive password chips from the forum post, a **Download with Scout** shortcut if you land on a supported host, and an **Open in system browser** escape hatch.

### Split archives in the Browser

A split archive often comes as one link per part, sometimes on different hosts. Scout keeps those parts in **one** Downloads entry, however you reach them:

- **Parts from the post.** When the link you open is one of a numbered set (notes like `Part 2/3`), the Browser strip shows a **Parts** bar. Each button loads that part's page and shows whether it is downloaded, downloading (with its percentage), or still to get. Gaps in one mirror are filled from another mirror that numbers its parts the same way (part 2 on MEGA when 1fichier lacks it). Parts on a supported host or a direct link download on their own while you click through the others.
- **Parts found by name.** Any captured file named like a volume (`Game.part2.rar`, `Game.7z.002`, `Game.rar.003`) joins the entry for its archive, whichever page it came from. A file without a part number goes to the part whose page is open. A second copy of a part Scout already has is skipped.
- **Knowing when the set is whole.** Scout extracts only once every part is on disk *and* the archive agrees. It reads the end-of-archive header of RAR5 and RAR 2.x to 4.x volumes (its "more volumes follow" flag), the total size in a 7z start header, and the ZIP end record or RAR header in byte-split pieces (`src/main/downloads/volumes.ts`). If the post lists 3 parts but the archive asks for a fourth, Scout waits for it.
- **Waiting and coming back.** While parts are missing, the entry shows **Opened in browser** with which parts it still needs. Its globe button (and **Opened recently** on the idle Browser page) opens the next missing part in the Browser, still tied to the same entry. Parts can download side by side; Pause, Resume and Cancel act on all of them.

---

## Torrent hand-off

Scout automatically detects installed **qBittorrent**, **Transmission**, **Deluge**, **BitTorrent**, and **µTorrent** installations (plus the system `magnet:` handler). In **Settings**, choose a specific client, **System default**, or **Ask each time**.

- `magnet:` links are validated and passed via `execFile` (never through a shell).
- `.torrent` links are downloaded to `%TEMP%\Scout\torrents` (carrying `persist:csrin` cookies for forum attachments), verified to look like valid torrent metadata, and handed to the chosen client.

---

## Optional Goldberg Emulator (`gbe_fork`)

**Apply Goldberg emulator to Clean Steam files** is **off by default**.

When you toggle it on in **Settings**, Scout fetches the latest release metadata from [`Detanup01/gbe_fork`](https://github.com/Detanup01/gbe_fork), displays the version, size, date, install location, and antivirus notice, and downloads nothing until you explicitly click **Install**.

### Installation verification
- Verifies the asset URL belongs to `Detanup01/gbe_fork` and was uploaded by `github-actions[bot]`.
- Verifies the archive against the SHA-256 digest published by GitHub.
- Extracts only `x64/steam_api64.dll` and `x86/steam_api.dll`, validates their PE architectures, and stores them alongside a `scout.json` hash manifest in `%APPDATA%\Scout\tools\gbe_fork\<version>`.

### Applying & restoring
When applied after extracting a Clean Steam files build (or manually via **Apply emulator** on a finished entry):
1. Locates every `steam_api.dll` and `steam_api64.dll` (inspecting PE headers to confirm architecture).
2. Backs up each original DLL to `<dll>.scout-original` (never overwriting existing backups).
3. Copies in the matching `gbe_fork` DLL and verifies its hash.
4. Generates `steam_settings/steam_appid.txt` and `steam_settings/steam_interfaces.txt` (scanning the original DLL's interface strings directly, without running external tools) if not already present.

Every modified file is recorded on the download entry so **Restore original files** cleanly reverts the folder at any time.

> **Limitations & antivirus:** `gbe_fork` only emulates the Steam client API. Games protected by SteamStub, Denuvo, or other DRM require more than an API emulator. Windows Defender commonly flags emulator DLLs as a heuristic false positive (`Trojan:Win32/Suschil!rfn`). If antivirus removes a DLL mid-apply, Scout automatically restores the original backup and informs you.
