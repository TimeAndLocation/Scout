# Scout

**Browse Steam's catalog, check build availability on cs.rin.ru, download and extract releases, and manage your local library, all (optional) from one desktop app.**

[![Pre-release v0.9.1](https://img.shields.io/badge/release-v0.9.1--pre-f59e0b?style=flat-square)](https://github.com/TimeAndLocation/Scout/releases)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows%20x64-0ea5e9?style=flat-square)](https://github.com/TimeAndLocation/Scout/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-22c55e?style=flat-square)](LICENSE)

> **Status: Pre-1.0 (`v0.9.1`)**  
> Scout is feature-complete for day-to-day Windows use, but not quite 1.0 yet. Expect occasional edge cases with non-standard forum posts or file-host changes, unsigned Windows binaries (SmartScreen warning on first run), and the default Electron icon until 1.0 lands.

> [!WARNING]
> This client IS coded entirely with AI. If you try to avoid vibecoded software when you can, then don't use this app.

![Scout Store view](docs/screenshots/store.png)

---

## Why Scout?

Finding a Steam game on `cs.rin.ru` usually means digging through a forum topic and finding what you can. It's not hard, but it's just enough to be annoying.

Scout automates the process for you, allowing you to go to any particular steam game and check for its availability in Scout. The app will let you know what is available and, if supported (which it usually is), allow you to directly download from one of the links without having to do it manually.

## Highlights

### Steam Storefront & Reviews
Browse Steam's catalog by search, tags, sort order, and region without storefront clutter. Save filter presets to the Store toolbar and sidebar, pick which details appear on Store cards, and optionally hide games already in your library. Every game page displays its banner, description, screenshots, system requirements, and review score; clicking the score opens a slide-over **Reviews** drawer with sentiment and sort filters.

### Live Availability & Version Matching
Press **Check availability** on any game page (or search manually in **Forum search**) to scan the game's `cs.rin.ru` thread across pages. Scout finds the topic through the forum's own `cs.rin.ru/app/<appId>` link, reads at most 25 pages, groups multi-mirror posts by release, separates patches/fixes from full builds, and cross-checks every build against Steam's live public build ID and patch notes so you can tell at a glance what is **Latest** and what is outdated.

![Game page with cs.rin.ru availability table](docs/screenshots/game-availability.png)

### Built-in Downloader, Host Resolvers & In-App Browser
Scout downloads direct links and multi-part archive sets natively with **pause, resume across restarts, automatic retries, checksum verification, and safe archive extraction** (including automatic password detection from forum posts).

- **7 built-in host resolvers:** `pixeldrain` (via ECH-protected mirror with SHA-256 checks), `gofile`, `filecrypt`, `privatebin`, `vikingfile`, `mocha`, and `origrid`.
- **Forum-banned sites are skipped:** links to sites `cs.rin.ru` bans linking to (rule 4.11), and ones it has announced it will ban, never show up in Scout.
- **Sandboxed in-app Browser & split archives:** Unsupported hosts (such as 1fichier, MEGA, or DataNodes) open inside Scout's isolated browser view with built-in ad/popup filtering, copyable post passwords, and automatic download hand-off back into the extraction pipeline. Split RAR, 7z, and ZIP archives stay grouped in one Downloads entry across pages and mirrors, with a Parts bar and header checks so extraction waits until every volume is complete.
- **Desktop integration:** Configurable concurrent download limits, Windows notifications for completed/failed/browser-action downloads, Close to tray with a single-instance window, and optional Start with Windows.
- **Torrent hand-off:** `.torrent` files and `magnet:` links pass cleanly to qBittorrent, Transmission, Deluge, BitTorrent, µTorrent, or your system default.

![Downloads manager](docs/screenshots/downloads.png)

### Local Game Library
Every extracted download automatically joins your **Library**, and you can add existing folders too. Scout fetches Steam hero art, logos, icons, and developer news/patch notes, lets you rename games or assign custom banners, logos, and icons (including executable icons), picks the right executable using Steam's launch config (with a manual override), tracks play time, and lets you filter by favorites or played games.

![Local Library view](docs/screenshots/library.png)

### Optional Goldberg Emulator (`gbe_fork`)
An opt-in setting (**off by default**) lets Scout apply [Detanup01/gbe_fork](https://github.com/Detanup01/gbe_fork) to **Clean Steam files** downloads after extraction. It verifies GitHub provenance and SHA-256 digests, backs up original `steam_api*.dll` files, generates `steam_appid.txt` and `steam_interfaces.txt`, and offers one-click **Restore original files** at any time.

### Themes, Layout & Customization
Designed with accessible OKLCH color tokens and matching native window chrome across **Dark**, **Light**, and **System** themes, with six accent presets, neutral tones (warm, cool, neutral), OLED pure black, high contrast, per-game art tinting, and Windows 11 Mica backdrop. Customize interface zoom (80% to 125% with Ctrl shortcuts), card sizes, compact rows, motion preference, start page, and a reorderable/collapsible sidebar.

<details>
<summary>More screenshots (Light theme & Reviews drawer)</summary>

![Scout Store in Light theme](docs/screenshots/store-light.png)
![Steam Reviews side drawer](docs/screenshots/reviews.png)

</details>

---

## Getting Started

### Option 1: Download the compiled app (Windows x64)

1. Grab the latest release from the [**Releases**](https://github.com/TimeAndLocation/Scout/releases) page:
   - **Installer:** `Scout-0.9.1-win-x64-setup.exe`
   - **Portable:** `Scout-0.9.1-win-x64.zip` (extract anywhere and run `Scout.exe`)
2. Because pre-1.0 binaries are not code-signed, Windows SmartScreen may prompt you on first launch (**More info → Run anyway**).
3. *(Recommended)* Open **Settings → Sign in** to log in to your `cs.rin.ru` account, since download links on the forum are only visible to signed-in members. You can also toggle **Use sample data** in Settings to explore the UI offline without signing in.
4. *(Optional)* Install [7-Zip](https://www.7-zip.org/) or WinRAR if you want Scout to extract `.rar` archives automatically (Scout bundles `7zip-bin` for `.7z` and `.zip`, but RAR extraction requires an installed 7-Zip or WinRAR).

### Option 2: Run from source

Requires **Node.js 22 or newer** on Windows.

```bash
git clone https://github.com/TimeAndLocation/Scout.git
cd Scout
npm install          # Installs dependencies and downloads the Electron binary
npm run dev          # Starts Scout with hot reload
```

Useful scripts:

```bash
npm run typecheck    # Type-checks main, preload, and renderer
npm test             # Runs the unit test suite (80+ tests, no Electron needed)
npm run build        # Production Vite/Electron bundle in out/
npm run dist         # Unpacked Windows app in dist/win-unpacked/
npm run dist:release # Builds the Windows zip and NSIS installer in dist/
```

If Electron reports a missing binary on first launch, run `node node_modules/electron/install.js`.

---

## Documentation

| Guide | What it covers |
| --- | --- |
| [**Availability & Forum Checker**](docs/AVAILABILITY.md) | `cs.rin.ru` session handling, polite request pacing, build grouping, Steam version matching, and debugging |
| [**Downloads, Hosts & Emulator**](docs/DOWNLOADS.md) | Resumable transfers, multi-part archives, all 7 file-host resolvers, DNS-over-HTTPS / ECH mirror handling, in-app browser, torrent hand-off, and `gbe_fork` |
| [**Local Library**](docs/LIBRARY.md) | Library ingestion, executable ranking and Steam launch options, process/playtime tracking, and Steam art/news feeds |
| [**Security Policy**](SECURITY.md) | Process sandboxing, extraction safety checks, antivirus false-positive notes, and vulnerability reporting |
| [**Contributing**](CONTRIBUTING.md) | Architecture overview, coding conventions, test setup, and PR guidelines |

---

## Architecture Overview

```text
src/
├── shared/               Shared TypeScript types, IPC contract, and pure URL/domain helpers
├── main/                 Electron main process (owns all network calls, sessions, and file I/O)
│   ├── services/         Settings, cache, HTTP, encrypted DNS (DoH/ECH), and Steam clients
│   ├── availability/     Availability service, Steam version matcher, mock & cs.rin.ru providers
│   ├── downloads/        Transfer manager, resume logic, archive extractor, host resolvers,
│   │                     in-app browser policy, torrent detection, and gbe_fork integration
│   └── library/          Library store, folder sizing, executable selection, and launcher
├── preload/              Exposes the typed window.api bridge to the renderer
└── renderer/             React + TypeScript UI (pages, components, OKLCH stylesheets)
tests/                    Fast Node unit tests for pure parsers, matchers, resolvers, and planners
```

All network traffic runs exclusively in the main process. The renderer is sandboxed (`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`) and communicates only through the typed `window.api` bridge defined in [`src/shared/ipc.ts`](src/shared/ipc.ts).

## Data Sources

Scout queries public endpoints directly. No Steam API keys or third-party backend servers are needed:

| Data | Source |
| --- | --- |
| Store grid & search | `store.steampowered.com/search/results` |
| Game banners, icons & review scores | `api.steampowered.com/IStoreBrowseService/GetItems` |
| Store details & requirements | `store.steampowered.com/api/appdetails` |
| User reviews | `steamcommunity.com/app/<appid>/homecontent` |
| Popular tags | `store.steampowered.com/tagdata/populartags/english` |
| Live build IDs, branches, logos & launch config | `api.steamcmd.net/v1/info/<appid>` |
| Developer news & patch notes | `store.steampowered.com/events/ajaxgetpartnereventspageable` (fallback: `ISteamNews/GetNewsForApp`) |
| Forum topics & uploads | `cs.rin.ru/app/<appid>`, `viewtopic.php`, and manual `search.php` (via Scout's `persist:csrin` session) |
| Goldberg emulator *(opt-in only)* | `api.github.com/repos/Detanup01/gbe_fork/releases/latest` |

---

## Road to 1.0

Scout is already usable end-to-end, but a few rough edges remain before calling it `1.0.0`:

- **Custom application icon** (currently uses the default Electron executable icon on Windows).
- **Broader platform support** (macOS and Linux packaging/testing; currently built and tested on Windows x64).
- **Parser & host hardening** across non-English forum locales, custom themes, and evolving file-host markup.
- **Auto-update support** and code-signed release builds.

## Disclaimer

Scout is an independent desktop utility that indexes public Steam metadata and reads forum threads on your behalf. It does **not** host, distribute, scan, or vouch for any third-party files. A Steam build match is informational, never a guarantee of file safety or availability. Please support developers when you can, and follow the laws of your jurisdiction.

## License

Released under the [MIT License](LICENSE).
