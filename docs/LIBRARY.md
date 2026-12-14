# Local Game Library

Scout's **Library** organizes every game you download and extract, plus any existing game folders you add manually, into a clean Steam-inspired launcher with artwork, developer news, executable picking, and play-time tracking.

Implementation spans `src/main/library/store.ts` (persistence & process tracking), `src/main/services/steam/library.ts` (Steam artwork & news), `src/shared/library.ts` (pure helpers tested in `tests/library.test.mjs`), and `src/renderer/src/pages/LibraryPage.tsx`.

---

## Adding and managing games

- **Automatic import.** Whenever a download finishes and extracts into a folder, Scout adds it to your Library automatically. Non-extracted downloads (such as a single loose file or an unextracted `.rar` when neither 7-Zip nor WinRAR is installed) are skipped.
- **Manual folders.** Click **Add a game folder** at the bottom of the Library sidebar to import any existing installation. Scout strips version suffixes from the folder name (for example, `Hades v1.38290` → `Hades`) and matches it against Steam's catalog to pull artwork and updates. Unmatched folders still work and launch normally, just without Steam art or news.
- **Filtering & sorting.** Search by title, filter by **All**, **Favorites**, or **Played**, and sort alphabetically, by recent play, or by play time.
- **Removing games.** Library state is stored in `library.json` beside `settings.json`, independent of your Downloads history. **Remove from library** can optionally move the game folder to the Windows Recycle Bin (never following symlinks or junctions).

---

## Executable selection & launching

When you click **Play**, Scout picks what to launch in this order:

1. **Steam's Windows launch config** (`config.launch` from `api.steamcmd.net`), matched even when an archive wraps the game inside an extra top-level folder.
2. **Heuristic ranking** across `.exe` files up to six directories deep: installers, redistributables, crash reporters, and anti-cheat helpers are excluded, while executables matching the game name, sitting near the root, and having larger file sizes rank higher (for Unreal games, the root bootstrap executable is preferred over deep `*-Win64-Shipping.exe` binaries).
3. **Manual override.** Use **Choose executable** (from the gear menu or the **Install** card) to pick any `.exe` inside the game folder, or browse directly. Selections are constrained to stay inside the game's directory.

### Process & play-time tracking

- Scout spawns the chosen executable detached with the game folder as its working directory.
- While running, the Library entry shows **Running** and **Play** becomes **Stop** (terminating the process tree via `taskkill /T`).
- Elapsed time until exit is added to total play time. If you close Scout while a game is running, the game stays open and play time accumulated up to shutdown is saved.
- Note: if a game uses a short-lived bootstrap launcher that immediately exits after spawning a separate process, only the launcher's lifetime is measured.

---

## Steam artwork & news

| Asset | Source |
| --- | --- |
| Hero banner, cover, header, icon | `IStoreBrowseService/GetItems` |
| Transparent logo & hero placement | `api.steamcmd.net` (`common.library_assets_full.library_logo`) |
| Patch notes & developer announcements | `store.steampowered.com/events/ajaxgetpartnereventspageable` (20 per page, with event badges and cover images; falls back to `ISteamNews/GetNewsForApp`) |

Artwork metadata is cached locally with each library entry and refreshes automatically after seven days, or on demand via the refresh button at the bottom of the sidebar. Steam BBCode posts are converted to HTML in the main process (retaining only HTTP(S) links, images, and linked YouTube thumbnails) and sanitized with DOMPurify before rendering.
