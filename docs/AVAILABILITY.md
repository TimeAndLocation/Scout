# Availability & cs.rin.ru Checker

Scout's availability engine looks up a Steam game on `cs.rin.ru`, walks the forum thread, groups mirrors by release, optionally rates uploader history, and compares every discovered build against Steam's live public branch and patch notes.

Live checks are enabled by default. You can switch to synthetic sample data at any time in **Settings → Use sample data** to test the UI offline without signing in.

---

## How a check runs

1. **Topic discovery (`checkGame`).** Scout normalizes the Steam title (stripping trademark symbols, edition suffixes, and punctuation) and searches `cs.rin.ru/forum/search.php` (topic titles only). It inspects up to four top-ranked candidate topics to find one whose first post links directly to `store.steampowered.com/app/<appId>`, falling back to an exact normalized title match only when the post omits a Steam link. Runner-up topics are surfaced under **Wrong topic? Try another**, and **Forum search** lets you pick any thread manually.
2. **Thread scanning (`checkTopic`).** Scout fetches topic pages using its signed-in `persist:csrin` session, starting from the newest pages so recent builds surface quickly even in multi-hundred-page threads. Every request respects cancellation (`AbortSignal`) and reports live progress to the UI.
3. **Banned sites.** Links to sites `cs.rin.ru` bans linking to (forum rule 4.11), plus ones it has announced it will ban, are dropped while parsing and never shown. The list is `BANNED_HOSTS` in `src/shared/hosts.ts`; keep it in step with the forum's list.
4. **Parsing & release grouping.** `parser.ts` extracts download links, archive passwords, build IDs, version labels, release types, file sizes, and uploader metadata from each post without Electron dependencies. `releases.ts` then groups matching uploads across all pages into clean release rows.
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
| `src/main/availability/csrin/pageCache.ts` | 7-day disk cache of older full topic pages (builds and links only, never uploader details) |
| `src/main/availability/csrin/parser.ts` | Pure HTML/Cheerio topic, post, link, and uploader parser |
| `src/main/availability/csrin/releases.ts` | Pure multi-page build grouping and preferred-upload ranking |
| `src/main/availability/mock.ts` | Sample-data provider for offline UI exploration |

---

## Session handling & rate limiting

- **Sign-in (`persist:csrin`).** `cs.rin.ru` hides download links from guests. Opening **Settings → Sign in** launches Scout's login window to `ucp.php?mode=login` and closes automatically once a valid session is detected. Cookies persist across restarts in an isolated session partition. If a check encounters hidden guest links (`.link_removed`), Scout raises `LOGIN_REQUIRED` and offers an inline sign-in prompt.
- **Forum security check.** First requests to `cs.rin.ru` often return an HTTP 401 JavaScript check (`CS RIN - Security check`) that sets a `securitytoken` cookie. `client.ts` detects that page, completes the check once in a hidden window, and then resumes fast `session.fetch` requests with the cookie.
- **User agent.** Every `cs.rin.ru` request (page fetches, the login and security-check windows, and forum attachment downloads) sends a normal browser user agent with `Scout/<version>` on the end, so forum staff can tell Scout's traffic apart.
- **Polite pacing (`scheduler.ts`).** `cs.rin.ru` is donation-funded and enforces an nginx `limit_req` burst (about 30 requests) followed by roughly one request every two seconds. Scout uses only a third of that burst, at most three requests at once, then drops to one request at a time with at least two seconds between starts, so nginx never has to queue or reject it. Rate-limit responses back off for ten seconds. A default check reads the newest 25 pages (about half a minute), and **Full scan** asks for confirmation because a large topic can take several minutes.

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
1. Accounts that are neither **New** nor **Flagged**
2. Uploads with at least one mirror not flagged by the forum
3. Higher uploader reputation tier
4. Likely full builds (Clean Steam files, repack, DRM-free, or GB/TB-scale size)
5. Direct or natively resolvable download links over manual browser links
6. Most recent post or edit timestamp

---

## Uploader reputation heuristics

Uploader badges are **off by default** (**Settings → Uploader badges**). `cs.rin.ru`'s rule 3.8 says any collection of information about forum members must be strictly opt-in, so with the setting off the parser does not read anything about the people who posted (`parseTopic(html, now, { uploaders: false })`), every build is marked `uploaderSkipped`, and the main action is **Review links** instead of a one-click download. Builds from sample data or the disk cache are marked the same way (`skipUploaders()` in `src/shared/availability.ts`).

With the setting on, `scoreUploader()` in `parser.ts` assigns a quick visual badge based solely on the account metadata printed next to each post (no extra profile requests are made, and the Location field is never read). These tiers are Scout's heuristics, not official forum policy:

| Badge | Criteria |
| --- | --- |
| **Flagged** | Explicit banned or suspended account rank |
| **New account** | Joined less than 30 days ago (regardless of post count) |
| **Trusted uploader** | Explicit Moderator / Administrator / Trusted rank, **or** ≥ 1,000 posts and ≥ 2 years of membership |
| **Established** | ≥ 50 posts and ≥ 180 days of membership |
| **Unrated** | Anything else (or missing profile history) |

> **Important:** Username colors, custom titles, donor ranks, and thread authorship do not grant trust points. Reputation is an account-history signal only, never a scan or guarantee that an upload is safe. Uploads from flagged accounts or with only forum-warned mirrors switch the primary action to **Review links** instead of a one-click download.

### Uploader details are never kept

To respect `cs.rin.ru`'s personal privacy rule (§3.8), what Scout reads about the people who posted (name, profile link, rank, post count, join date, and the badge worked out from them) only exists for the check that read it:

- The page that ran the check shows it. When you leave that page, the result kept for the session drops every uploader detail.
- Topic pages are not cached in memory.
- The disk page cache (`csrin-pages.json`) saves builds and links only. Uploader details are removed before a page is saved, and cache files from older Scout versions are deleted instead of read.

A build with no fresh uploader details shows a **Not kept** badge and its primary action becomes **Review links**. Press **Check again** to read them from the forum again. Builds reused from the disk cache (only in scans deeper than the newest 20 pages) always show **Not kept**, and uploads with fresh details are recommended ahead of them. `clearUploader()` in `src/shared/availability.ts` is the single place that strips this data.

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
