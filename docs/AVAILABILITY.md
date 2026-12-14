# Availability & cs.rin.ru Checker

Scout's availability engine looks up a Steam game on `cs.rin.ru`, walks the forum thread, groups mirrors by release, and compares every discovered build against Steam's live public branch and patch notes.

Live checks are enabled by default. You can switch to synthetic sample data at any time in **Settings → Use sample data** to test the UI offline without signing in.

---

## How a check runs

1. **Topic discovery (`checkGame`).** One request to `cs.rin.ru/app/<appId>`, which forum staff asked tools to use ([announcement](https://cs.rin.ru/forum/viewtopic.php?f=20&t=163447)). It redirects (through `forum/appid_redirect.php`) to the oldest topic whose first post links that Steam app. When no topic has the app, the forum answers 200 with "No topic for this AppID was found." and Scout reports **No builds found** with a link to **Forum search**. Scout never runs a forum search on its own; **Forum search** is only for searches you type, and **Wrong topic?** under a result opens it.
2. **Thread scanning (`checkTopic`).** Scout fetches topic pages using its signed-in `persist:csrin` session: page 1 plus the newest pages, at most `MAX_SCAN_PAGES` (25) in total, so recent builds surface quickly and no check reads more than that. Every request respects cancellation (`AbortSignal`) and reports live progress to the UI.
3. **Banned sites.** Links to sites `cs.rin.ru` bans linking to (forum rule 4.11), plus ones it has announced it will ban, are dropped while parsing and never shown. The list is `BANNED_HOSTS` in `src/shared/hosts.ts`; keep it in step with the forum's list.
4. **Parsing & release grouping.** `parser.ts` extracts download links, archive passwords, build IDs, version labels, release types, file sizes, and post dates from each post without Electron dependencies. It reads nothing about the people who posted (see below). `releases.ts` then groups matching uploads across all pages into clean release rows.
5. **Steam version matching.** After the provider returns, `service.ts` fetches the game's live branch info from `api.steamcmd.net` and recent patch-note titles from Steam, then runs `annotateBuilds()` (`versionMatch.ts`) to label each release as **Latest**, **Older build**, or **Unknown**.

### Key source files

| File | Responsibility |
| --- | --- |
| `src/main/availability/provider.ts` | `AvailabilityProvider` contract (`searchForums`, `checkGame`, `checkTopic`) |
| `src/main/availability/service.ts` | Provider selection, progress reporting, cancellation, and Steam matching orchestration |
| `src/main/availability/versionMatch.ts` | Cross-referencing build IDs, version strings, and post timestamps against Steam |
| `src/main/availability/checkIndex.ts` | Persisting recent availability summaries for Store capsule badges |
| `src/main/availability/csrin/client.ts` | `persist:csrin` Electron session, login window, and security-check solver |
| `src/main/availability/csrin/scheduler.ts` | Request pacing that stays well inside `cs.rin.ru`'s nginx rate limits |
| `src/main/availability/csrin/pageCache.ts` | 7-day disk cache of older full topic pages (builds and links only) |
| `src/main/availability/csrin/parser.ts` | Pure HTML/Cheerio topic, post, and link parser |
| `src/main/availability/csrin/releases.ts` | Pure multi-page build grouping and preferred-upload ranking |
| `src/main/availability/mock.ts` | Sample-data provider for offline UI exploration |

---

## Session handling & rate limiting

- **Sign-in (`persist:csrin`).** `cs.rin.ru` hides download links from guests. Opening **Settings → Sign in** launches Scout's login window to `ucp.php?mode=login` and closes automatically once a valid session is detected. Cookies persist across restarts in an isolated session partition. If a check encounters hidden guest links (`.link_removed`), Scout raises `LOGIN_REQUIRED` and offers an inline sign-in prompt.
- **Forum security check.** First requests to `cs.rin.ru` often return an HTTP 401 JavaScript check (`CS RIN - Security check`) that sets a `securitytoken` cookie. `client.ts` detects that page, completes the check once in a hidden window, and then resumes fast `session.fetch` requests with the cookie.
- **User agent.** Every `cs.rin.ru` request (page fetches, the login and security-check windows, and forum attachment downloads) sends a normal browser user agent with `Scout/<version>` on the end, so forum staff can tell Scout's traffic apart.
- **Polite pacing (`scheduler.ts`).** `cs.rin.ru` is donation-funded and enforces an nginx `limit_req` burst (about 30 requests) followed by roughly one request every two seconds. Scout uses only a third of that burst, at most three requests at once, then drops to one request at a time with at least two seconds between starts, so nginx never has to queue or reject it. Rate-limit responses back off for ten seconds. A check reads at most 25 pages, about half a minute at full pace.

---

## Release grouping & version matching

### Grouping rules (`releases.ts`)

Posts across a thread are combined into one `BuildCandidate` per release, keeping all original uploads inside `uploads` (best first) so no mirror is ever hidden:

- **Explicit Steam build IDs anchor a group.** A version-only post joins a build-ID group only when another post unambiguously pairs that exact version string with a single build ID. If the same version label appears with multiple distinct build IDs, Scout keeps them separate rather than guessing.
- **Patches and fixes stay separate.** Posts containing patch, hotfix, crack-only, or incremental-update markers (or sub-10 MB single files that aren't multi-part archives or `.torrent` descriptors) are separated into their own **Patches & fixes** section so they never overwrite a full game release.
- **Unversioned posts stay individual.** Posts with neither a version nor a build ID are listed under **Unversioned** with their post/edit timestamp.

### Version matching priority (`versionMatch.ts`)

1. **Exact Steam build ID match** against Steam's public branch (`Latest` vs `Older build`).
2. **Version string match** against Steam patch-note titles.
3. **Post timestamp comparison** against Steam's last public update time.

### Preferred upload ordering

Within each grouped release, Scout selects the default download target by preferring:
1. Uploads with at least one mirror not flagged by the forum
2. Direct or natively resolvable download links over manual browser links
3. Likely full builds (Clean Steam files, repack, DRM-free, or GB/TB-scale size)
4. Most recent post or edit timestamp

---

## Nothing about posters is read

A forum moderator asked that tools stay well clear of anything close to personal information. `parseTopic()` never reads who posted an upload: no names, profile links, ranks, post counts or join dates. Builds carry the post date and a link to the post, nothing else about it. A test (`tests/releases.test.mjs`) parses a fixture with full poster details and checks none of them come out.

---

## Known limitations

- Tested primarily against the default English `rinDark` forum theme; other forum themes, languages, or unusual custom date formats may parse less accurately.
- Forum timestamps without an explicit timezone are interpreted in your local system timezone.
- Link and patch detection is heuristic; heavily obfuscated links or multiple distinct releases crammed into a single unformatted paragraph may need manual inspection via **Open topic**.

---

## Debugging

Enable verbose request and scheduler logging during development:

```bash
SCOUT_DEBUG_CSRIN=1 npm run dev
```

You can also invoke the availability IPC methods directly from DevTools (`Ctrl+Shift+I`):

```js
await window.api.availability.searchForums('hollow knight')
await window.api.availability.checkTopic('debug-1', { url: 'https://cs.rin.ru/forum/viewtopic.php?t=12345' })
await window.api.auth.status(true)
```

Run the pure unit test suite (no Electron or network access required):

```bash
npm test
```
