# Handoff: the cs.rin.ru checker

The live checker is implemented and enabled by default. This document records the provider contract, original acceptance criteria and live verification. The first launch switches legacy sample mode off, then writes `.csrin-provider-enabled` beside `settings.json` so later choices are preserved.

Read `README.md` first for how to run it. See "What's already built" for the code layout.

## What the user wants

The user browses Steam games in the app and presses **Check availability** on a game. The app finds the game's cs.rin.ru topic, lists every build posted there with its download links, and says which Steam version each build is. There's also a manual **Forum search** page where they search the forum, pick a topic and check only that one, for when the automatic match picks the wrong topic.

The user has a cs.rin.ru account and signs in through the app's own browser window (Settings, then Sign in). Download links are only visible to signed-in members.

## What's already built

The real provider and the sample provider use the same UI, IPC and Steam matcher.

- **The provider contract.** `src/main/availability/provider.ts` defines `AvailabilityProvider` with three methods: `searchForums`, `checkGame`, `checkTopic`. The result types (`ForumTopic`, `BuildCandidate`, `DownloadLink`) are in `src/shared/types.ts`, with comments on each field.
- **The provider.** `src/main/availability/csrin/provider.ts` serializes requests, caches parsed results for four minutes per session, and follows topic pagination. `parser.ts` handles the markup and account ratings without Electron. `releases.ts` groups uploads across all pages before Steam matching. Search uses the first results page. Automatic matching checks up to four ranked topics for the Steam ID, then falls back to an exact normalized title only if the post has no Steam ID.
- **The orchestration.** `src/main/availability/service.ts` picks the provider, forwards `ctx.report()` progress lines to the UI, handles Cancel through `ctx.signal`, and turns thrown errors into result states. `AppError('LOGIN_REQUIRED', msg)` becomes a "Sign in" prompt in the UI. Any other error becomes "Check failed" with your message.
- **Version matching.** After your provider returns, the service fetches Steam's build info and runs `annotateBuilds()` from `versionMatch.ts`. You only fill `buildId`, `version` and `postedAt` on each `BuildCandidate` as best the post allows. The matcher handles the rest: an exact Steam build ID beats a version string found in patch-note titles, and that beats comparing the post date with Steam's last update.
- **The transport.** `src/main/availability/csrin/client.ts`:
  - `fetchHtml(url, signal)` returns `{ url, status, html }` using the signed-in session.
  - `renderHtml(url, signal)` loads a page in a hidden window and returns the DOM after scripts ran. You probably won't need it.
  - `openLoginWindow()`, `getAuthStatus()`, `logout()` handle sign-in.
  - Everything shares the persistent session partition `persist:csrin`, so cookies survive restarts.
- **Sample data.** `src/main/availability/mock.ts` returns made-up results. It's a good reference for what a full result looks like.

## Grouping and recommendations

`parseTopic` returns individual `BuildUpload` records. `groupBuilds` returns a `BuildCandidate` per release, with the preferred upload's fields at the top level and **all** original uploads in `uploads`, best first. The top-level version and build ID can come from different posts. Steam matching runs once on that combined evidence. Cached page data is not reordered or modified.

- An explicit Steam build ID wins. A version-only post joins that ID if another post pairs the two unambiguously. A numeric version matching an observed build ID also joins it. When one version appears with multiple IDs, keep the IDs separate and leave version-only posts in their own group. A Short Hike's `v1.11.17` appeared with three distinct Steam IDs. Do not guess that similar strings such as `v1.1.1.33339` and `v1.1.33339` are identical.
- Patches and fixes are grouped separately, even for the same ID. The parser looks for fix, patch, hotfix, crack-only and incremental/update-only wording, including headings between sets of links. Files under 10 MB are also candidates unless marked as multipart or torrent metadata. Tiny `.torrent` sizes go in the link note instead of the game-size field. The live 94.57 KiB example was a torrent descriptor for an advertised 2.31 GB repack, not evidence of a fix. These are heuristics, not file inspection.
- Without a version or build ID there is no safe join key. Keep those posts individually under **Unversioned** with their dates. Use the last edit timestamp when present outside the post body, otherwise the original date. An edit may change text rather than files.
- Within each group, prefer accounts other than new or flagged, then uploads with a mirror not marked unsafe by the forum, then higher account reputation, likely full builds (clean files, repack, DRM-free or GB/TB size), then most recent post/edit. A flagged account or an upload with only warned mirrors gets **Review links** rather than a one-click external action.

## Uploader reputation

`scoreUploader(profile, now)` in `parser.ts` is pure. Its `ACCOUNT` constants are Scout's estimates, not forum policy. Evaluate in this order:

1. **Flagged** for an explicit banned or suspended rank. These labels are defensive guesses, not observed on the two live topics.
2. **New account** for a join date less than 30 days ago, even with a high post count.
3. **Trusted uploader** for an explicit moderator, administrator or trusted-uploader rank, or at least 1,000 posts and 730 days of membership. Only the Moderator role was confirmed live. The recommended Silksong post had rank `THE Repacker`, 13,003 posts and a March 2015 join date. Its history qualified it, not the custom title.
4. **Established** for at least 50 posts and 180 days. Otherwise **Unrated**, including missing history. A missing author remains absent.

On the English rinDark topic pages, all 245 Silksong posts had a Profile link, join date and post count. Names are in `.postauthor`, rank text in `.profile td.postdetails`, and Joined/Posts in `.profile span.postdetails`. The Profile image's parent link supplies the numeric user ID. Reconstruct the canonical URL from that ID only. No profile fetches are needed. The message may itself link to other profiles, so ignore those links for attribution.

The inspected posts had text ranks, not reliable rank images. Green names coincided with Moderator, gold with Donor, and purple also appeared, but colour does not prove group membership. Neither colours, custom titles, donations nor starting the topic earn points. Reply quotes did not reliably link back to individual posts. The forum's own repeated host warnings contain words like “fake” and “malware”. Do not use those words, unlinked complaints or host warnings to accuse an account. Reputation is not a file-safety check or proof that the poster created the file.

## How the UI shows your results

The user went through a few rounds of UI changes, and the main request was that results be easy to skim rather than read. The panel (`src/renderer/src/components/AvailabilityPanel.tsx`) shows builds as a table, one line per build. What you put in each field decides how that table reads, so keep the visible fields short.

| Column or control | Comes from | Keep it like |
| --- | --- | --- |
| Version | `label` | `v1.4.2`, `Build 18234411`, `Day-one release`. Never the post title or a sentence. |
| Status badge | `match`, filled in by the service | Nothing to do. Hovering the badge shows `match.detail`. |
| Type | `flavor` | `Clean Steam files`, `Repack`, `Goldberg emu`. A few words. |
| Size | the first link in `links` that has `size` | `47.2 GB` |
| Uploader | `uploader.trust` | Short badge. Reasons, rank and history appear in the expanded row and picker. |
| Updated | `postedAt` | ISO string. The UI shows "3 days ago" or a date. |
| Download button | `links`, `uploads` | The main action opens the preferred upload's first unmarked mirror. The chevron shows the upload count when there are multiple uploads and opens a scrollable list of all uploads, mirrors, warnings and copy buttons. |
| Expanded row (click the line) | `uploader`, `match.detail`, `notes`, `sourcePostUrl` | Details for the preferred upload, with profile and post links. |

Other parts of the panel:

- **Order.** The service sorts builds by match status, newest preferred posts first within a status. `VISIBLE_VERSIONS` in `AvailabilityPanel.tsx` defaults to four. Older versions, unversioned posts and patches have separate disclosures. Unversioned posts open by default only if there are no versioned releases.
- **"Open topic"** in the panel header uses `topic.url`.
- **"Wrong topic? Try another"** lists `otherTopics` by `title` and `forumName`. Clicking one runs `checkTopic` on it.
- **Forum search** (`src/renderer/src/pages/ForumsPage.tsx`) lists each topic's `title`, `forumName`, `replies` and `lastPostAt`. The detail pane also shows `author` and `views`. All of these are optional, so leave out what the forum doesn't show.

## What I verified on cs.rin.ru (2026-12-13)

- Every first request returns HTTP 401 with a page titled `CS RIN - Security check`. An inline script sets a `securitytoken` cookie and redirects through `/securitycheck/<path>`. Plain curl or `net.fetch` can't get past it.
- `fetchHtml` handles it. It sees the check page, loads the URL once in a hidden window (about one second), then retries with `session.fetch`. After that, plain `session.fetch` keeps working with the cookie, at about 200 ms per page. I confirmed this with `SCOUT_DEBUG_CSRIN=1`, which logs `security check ... solving` and then `fetch ok after solve 200`.
- The forum runs phpBB. The login page is `https://cs.rin.ru/forum/ucp.php?mode=login`.
- The user's persisted login survived restarts. `window.api.auth.status(true)` returned signed-in with a username. The `#menubar` logout anchor contains an image before `Logout [ name ]`, so `parseSession()` reads the anchor text rather than matching raw HTML.
- `search.php?keywords=...&sf=titleonly&sr=topics` returned three topics for Hollow Knight and two for A Short Hike. `a.topictitle` identifies a row. The forum link, `.topicauthor` and `.topicdetails` provide the section, author, counts and last post. Main Forum is `f=10`. Empty searches explicitly report zero matches.
- On the English rinDark theme, `a.titles` identifies a topic. `p.gensmall` contains `start=` links, with 15 posts per full page observed. Posts have `a[name=p...]` inside `table.tablebg`; the first `.postbody` is the message and a second can be a signature. Spoilers use `.quotecontent` too, so only quoted replies following `.quotetitle` are discarded. Guest pages replace links with `.link_removed` and `[[Please login to see this link.]]`.
- A Short Hike (`t=95852`, app `1055540`): six pages, 26 candidates including build `20289045` (Latest) and `12903118` (Older). Two mirror landing pages responded to HEAD with HTTP 200. No files were downloaded.
- Hollow Knight: Silksong (`t=95132`, app `1030300`): the built app returned 83 candidates across 17 pages, including `v1.1.33339` with Steam build `27278562` (Latest). A manual topic recheck inferred the same app ID and reused the cache. Cancelling a separate Hollow Knight check during pagination returned `CANCELLED` through IPC.
- After grouping, the built Electron app showed four initial rows for each game in both themes. Silksong's 83 source posts yielded 84 upload records (one split), 176 links, **20 version rows**, 14 unversioned posts and six patch/fix groups. `v1.1.33339` contained nine uploads and 18 links. The September 29, 2025 post was edited December 11, 2026. Steam's public update timestamp for `27278562` was December 11, 2026 at 15:00:09 UTC, not March. A Short Hike's 26 uploads yielded **12 version rows**, five unversioned posts and three patch/fix groups. Its latest build had five uploads and 12 links. The grouping check did not open external links or download files.
- An isolated guest profile returned `login-required` for automatic and manual checks. The live profile migrated only `useMockAvailability`; a separate profile retained a subsequent opt-in to sample mode.

## What I did not verify

- Exact security cookie lifetime, mid-check expiry, and signed-in search flood thresholds. A guest search reported a wait of a few minutes. Do not deliberately trigger rate limits.
- An end-to-end guest prompt followed by the user's sign-in and automatic rerun. Guest and member paths were checked separately to preserve the user's active session.
- Other languages, themes and custom date formats. Dates without a zone are interpreted in the desktop's local timezone. The forum account may use a different zone.
- File contents, safety, completeness, or ongoing availability. Link recognition is heuristic. An upload can be a patch or an extra, and obscure hosts, encoded links or multiple releases in a single paragraph can be missed. The grouped counts reflect the identifiers in the posts, not independently verified Steam versions.

## Original implementation brief

1. **Sign in and look around.** Run `npm run dev`, go to Settings and sign in. The window closes by itself once a logout link shows up. Then save real HTML for a search results page, a game topic (page 1 and page 2), and a topic viewed as a guest. Keep them as test fixtures. Don't commit anything that contains your session ID or username.
2. **Fix sign-in detection** in `client.ts` if the real markup needs it. The sidebar and Settings should show "Signed in as <name>".
3. **`searchForums(query)`.** Run the phpBB search, likely `search.php` with `keywords`, topic titles only, results shown as topics, and map each row to a `ForumTopic`. Fill `id` with the topic ID from `t=`, and fill `url`, `title`, `forumName`, `replies`, `views` and `lastPostAt` when the row has them. If the forum says you must sign in to search, throw `LOGIN_REQUIRED`. If it hits a search flood limit, throw an `AppError` whose message tells the user how long to wait.
4. **`checkTopic({ url, appId?, title? })`.** Fetch the topic, follow pagination (phpBB uses `&start=N`), and split it into `BuildCandidate`s. Usually that's one per post that has download links. From each post, extract:
   - `links`. Set `kind` from the URL: `magnet:` is `magnet`, `.torrent` is `torrent`, known file hosts are `filehost`. Put the host name in `host`, and any size or part count in `size` or `note`. See the table above for how labels show up in the mirror list.
   - `buildId`. Posts often say "Build 12345678". This is the strongest signal for the matcher.
   - `version`, such as "v1.4.2" or "Hotfix #36". It gets matched against Steam patch-note titles.
   - `postedAt` as an ISO string, `sourcePostUrl` as a link to that post (`viewtopic.php?p=<id>#p<id>`), a short `label`, and `flavor` if the post says what kind of upload it is.
   - If a Steam store link appears in the first post, set `topic.appId`. The service then cross-checks builds even when the check started from Forum search.
   - If links are hidden because you're signed out, throw `LOGIN_REQUIRED`. Don't return zero builds.
5. **`checkGame({ appId, name })`.** Find the topic, then reuse `checkTopic`. A good order: search titles for the game name, prefer the topic whose first post links `store.steampowered.com/app/<appId>`, and put the runners-up in `otherTopics`, which the UI shows as "Wrong topic? Try another". If nothing matches, return `status: 'not-found'` with a message. Titles on the forum may differ from Steam's, so strip ™ and ®, edition suffixes and punctuation before searching.
6. **Turn on the real provider.** Set `useMockAvailability: false` in `DEFAULT_SETTINGS` (`src/shared/types.ts`). Existing installs saved `true` in `%APPDATA%/Scout/settings.json`, so the default alone won't flip it. Add a one-time migration in `loadSettings()` (`src/main/services/settings.ts`), or tell the user to switch it off in Settings. That file holds other settings too (theme, region, adult content), so change only `useMockAvailability`.

## Rules of the road

- Call `ctx.report('Short stage text', 'optional detail')` before each slow step. The UI shows it as the progress line.
- Pass `ctx.signal` to every `fetchHtml` call so Cancel works.
- Be gentle with the forum. Make requests one at a time, cache topic pages for a few minutes (`createCache` in `src/main/services/cache.ts`), and don't fetch more than a topic needs.
- Run `npm test` to test the pure parsers, uploader scoring, grouping and Steam matching without Electron. `tests/fixtures/csrin/` contains minimized markup with example names and replacement links. Never store raw signed-in HTML, session IDs or personal data.
- The UI opens links with `api.openExternal`, which only allows `http`, `https`, `magnet` and `steam` URLs (`isSafeExternal` in `src/main/ipc.ts`). Widen it if file hosts need another scheme.
- Don't change the shapes in `src/shared/types.ts` without updating the UI that renders them (`AvailabilityPanel.tsx`, `ForumsPage.tsx`). Adding optional fields is fine.

## Debugging

- `SCOUT_DEBUG_CSRIN=1 npm run dev` logs every cs.rin.ru request and which path it took.
- Main-process `console.log` output shows in the terminal running `npm run dev`.
- In the app's DevTools (Ctrl+Shift+I) you can call the API directly:
  ```js
  await window.api.availability.searchForums('hollow knight')
  await window.api.availability.checkTopic('x', { url: 'https://cs.rin.ru/forum/viewtopic.php?t=12345' })
  await window.api.auth.status(true)
  ```
  Errors arrive as `Error("[CODE] message")`.

## Done means

- Forum search returns real topics for a few common games.
- Check availability on a popular game finds its topic and lists real builds with working links, and at least one build gets a "Latest" or "Older build" badge from the matcher.
- The build table reads cleanly: short version labels, a short Type, sizes where the post gives them, and distinct names in each mirror list.
- Signed out, the check shows the sign-in prompt. After signing in from that prompt, it reruns and succeeds.
- Cancel works mid-check.
- Sample data is off by default, and the "Sample data" badge no longer appears.
- `npm run typecheck` and `npm run build` pass.

Screenshots of the current UI are in `docs/screenshots/`. `availability-sample.png` shows the build table with the mirror list open, filled with sample data.
