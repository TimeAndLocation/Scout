# Library

The Library tab lists the games Scout installed and starts them. Code lives in `src/main/library/store.ts` (main process), `src/main/services/steam/library.ts` (Steam data), pure helpers in `src/shared/library.ts` (tested in `tests/library.test.mjs`) and the page in `src/renderer/src/pages/LibraryPage.tsx`.

## What gets in

- A download that finishes with an extracted folder is added when it finishes. Downloads without a folder (a RAR without 7-Zip, a single file) are not.
- On the first start with the library, finished downloads from before are imported, if their folder still exists.
- **Add a game folder** at the bottom of the list adds any folder. Its name is cleaned of version suffixes ("Hades v1.38290" becomes "Hades") and matched to a Steam app by exact title through the store search. Without a match there is no art or news.
- The list is saved to `library.json` beside `settings.json`. Removing a game never touches the Downloads list. **Remove from library** can also move the folder to the Recycle Bin, never a link or junction.

## Picking what Play starts

1. Steam's Windows launch options from `api.steamcmd.net` (`config.launch`). These match also when the archive wraps the game in one more folder.
2. Otherwise every `.exe` up to six folders deep is ranked: installers, redistributables, crash reporters and anti-cheat services are left out, and a name like the game's, a shallow path and a large file rank higher. An Unreal game's small bootstrap at the root beats `*-Win64-Shipping.exe`.
3. **Choose executable** (the gear menu, or Change in the Install card) lists every `.exe` and has Browse. The path must stay inside the game folder.

Play spawns the executable with the game folder as working directory, detached. Scout tracks that process: the row shows Running, the button becomes Stop (which ends the process tree with `taskkill /T`), and the time until it exits is added to play time. A game whose launcher exits right away and starts the real game separately counts only the launcher's time. Closing Scout leaves running games alone and counts their time so far.

## Steam data

| What | Where |
| --- | --- |
| Hero, cover, header, icon | `IStoreBrowseService/GetItems` (hashed asset paths) |
| Logo and where it sits on the hero | `api.steamcmd.net` `common.library_assets_full.library_logo` |
| News and updates | `store.steampowered.com/events/ajaxgetpartnereventspageable`: the event type (patch notes, update, major update, news and so on), cover image and BBCode body, 20 per page. If it fails, `ISteamNews/GetNewsForApp` announcements, first page only. |

Art is saved with the game and fetched again after a week, or with the refresh button at the bottom of the list. Post bodies are BBCode turned into HTML in the main process (only http(s) links and images survive, YouTube embeds become a linked thumbnail), then sanitized with DOMPurify like every other Steam HTML.
