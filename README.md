# Scout

A desktop app for browsing Steam games and checking whether cs.rin.ru has a build of them.

- **Store.** A grid of Steam games with search, tag filters and sorting. Click a game for a store-style page with the banner, description, screenshots and requirements. Click the review score on that page to read Steam reviews in a side panel.
- **Check availability.** The button on a game page looks the game up on cs.rin.ru, lists the builds it finds with their download links, and compares each build against Steam's current build ID and patch notes.
- **Downloads.** Direct links in a build's Download menu are downloaded by Scout, every part of a multi-part set first, then extracted into a folder named after the game and version. Downloads can be paused and resumed, even after a restart, and retry network errors on their own. Links on pixeldrain, gofile, multiup, filecrypt, vikingfile, mocha and origrid are resolved to the real file first. Torrents and magnets go to your torrent client, other file-host pages open in the browser, and every link has Copy link. The Downloads page lists active and finished downloads. See [docs/DOWNLOADS.md](docs/DOWNLOADS.md).
- **Library.** Every download that finishes and extracts lands here, laid out like the Steam library: games down the left with search, filters (All, Favorites, Played) and sorting, and the selected game on the right with its banner and logo, Play, favorites, play time, and the announcements and patch notes the developer posts on Steam. Scout starts the executable Steam's launch options name, or its best guess, and you can pick another. Folders you already have can be added too. See [docs/LIBRARY.md](docs/LIBRARY.md).
- **Forum search.** The manual mode. Search cs.rin.ru topics yourself, pick one, and check only that topic.
- **Settings.** Dark, light or system theme, cs.rin.ru sign-in, download folder, torrent client, the optional Goldberg emulator (gbe_fork) step, Steam store region, and a switch for sample data.

Live availability checks are on by default. Sign in through **Settings > Sign in** to see member-only links. **Use sample data** switches to generated examples. Scout reads forum posts, not the files they link to. A Steam match does not verify a download's safety or availability. See [docs/HANDOFF-csrin.md](docs/HANDOFF-csrin.md).

## Running it

Requires Node 22 or newer.

```bash
npm install        # also downloads the Electron binary
npm run dev        # app with hot reload
npm run typecheck
npm run build      # production bundle in out/
npm run dist       # unpacked Windows app in dist/
```

If Electron fails to start with a missing binary error, run `node node_modules/electron/install.js`.

## Layout

```
src/shared/        Types and the IPC contract used by every process
src/main/          Electron main process
  services/steam/  Steam store client (search, details, tags) and build info
  availability/    Availability checker: service, version matching, providers
    csrin/         cs.rin.ru browser session, login window, parser and provider
  downloads/       Downloader, extraction, torrent hand-off and gbe_fork
  library/         Game library: store, executable pick, launch and play time
src/preload/       Exposes window.api to the UI
src/renderer/      React UI (pages, components, styles)
```

All network requests run in the main process. The UI only talks to `window.api`, which is typed in `src/shared/ipc.ts`.

## Data sources

| What | Where |
| --- | --- |
| Grid and search | `store.steampowered.com/search/results` (HTML fragment, parsed with cheerio) |
| Images and review scores | `api.steampowered.com/IStoreBrowseService/GetItems` |
| Game page | `store.steampowered.com/api/appdetails` |
| User reviews | `steamcommunity.com/app/<appid>/homecontent` (HTML, parsed with cheerio). The store's JSON reviews endpoint now redirects to the homepage. |
| Tags | `store.steampowered.com/tagdata/populartags/english` |
| Current build ID and branches | `api.steamcmd.net/v1/info/<appid>` |
| Patch note titles | `ISteamNews/GetNewsForApp` |
| Library art (hero, cover, icon) | `api.steampowered.com/IStoreBrowseService/GetItems` |
| Library logo and launch executables | `api.steamcmd.net/v1/info/<appid>` |
| Library news and updates | `store.steampowered.com/events/ajaxgetpartnereventspageable`, falling back to `ISteamNews/GetNewsForApp` |
| Forum topics and uploads | `cs.rin.ru/forum/search.php` and `viewtopic.php` in Scout's browser session |
| gbe_fork releases (only after you turn the emulator setting on) | `api.github.com/repos/Detanup01/gbe_fork/releases/latest` |

None of these need an API key.
