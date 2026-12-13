# Handoff: the cs.rin.ru checker

The live checker is implemented and enabled by default. This document records the provider contract, original acceptance criteria and live verification. The first launch switches legacy sample mode off, then writes `.csrin-provider-enabled` beside `settings.json` so later choices are preserved.

Read `README.md` first for how to run it. See "What's already built" for the code layout.

## What the user wants

The user browses Steam games in the app and presses **Check availability** on a game. The app finds the game's cs.rin.ru topic, lists every build posted there with its download links, and says which Steam version each build is. There's also a manual **Forum search** page where they search the forum, pick a topic and check only that one, for when the automatic match picks the wrong topic.

The user has a cs.rin.ru account and signs in through the app's own browser window (Settings, then Sign in). Download links are only visible to signed-in members.

## What's already built

The real provider and the sample provider use the same UI, IPC and Steam matcher.

- **The provider contract.** `src/main/availability/provider.ts` defines `AvailabilityProvider` with three methods: `searchForums`, `checkGame`, `checkTopic`. The result types (`ForumTopic`, `BuildCandidate`, `DownloadLink`) are in `src/shared/types.ts`, with comments on each field.
- **The provider.** `src/main/availability/csrin/provider.ts` serializes requests, caches parsed results for four minutes per session, and follows topic pagination. `parser.ts` handles the markup without Electron. Search uses the first results page. Automatic matching checks up to four ranked topics for the Steam ID, then falls back to an exact normalized title only if the post has no Steam ID.
- **The orchestration.** `src/main/availability/service.ts` picks the provider, forwards `ctx.report()` progress lines to the UI, handles Cancel through `ctx.signal`, and turns thrown errors into result states. `AppError('LOGIN_REQUIRED', msg)` becomes a "Sign in" prompt in the UI. Any other error becomes "Check failed" with your message.
- **Version matching.** After your provider returns, the service fetches Steam's build info and runs `annotateBuilds()` from `versionMatch.ts`. You only fill `buildId`, `version` and `postedAt` on each `BuildCandidate` as best the post allows. The matcher handles the rest: an exact Steam build ID beats a version string found in patch-note titles, and that beats comparing the post date with Steam's last update.
- **The transport.** `src/main/availability/csrin/client.ts`:
  - `fetchHtml(url, signal)` returns `{ url, status, html }` using the signed-in session.
  - `renderHtml(url, signal)` loads a page in a hidden window and returns the DOM after scripts ran. You probably won't need it.
  - `openLoginWindow()`, `getAuthStatus()`, `logout()` handle sign-in.
  - Everything shares the persistent session partition `persist:csrin`, so cookies survive restarts.
- **Sample data.** `src/main/availability/mock.ts` returns made-up results. It's a good reference for what a full result looks like.

## How the UI shows your results

The user went through a few rounds of UI changes, and the main request was that results be easy to skim rather than read. The panel (`src/renderer/src/components/AvailabilityPanel.tsx`) shows builds as a table, one line per build. What you put in each field decides how that table reads, so keep the visible fields short.

| Column or control | Comes from | Keep it like |
| --- | --- | --- |
| Version | `label` | `v1.4.2`, `Build 18234411`, `Day-one release`. Never the post title or a sentence. |
| Status badge | `match`, filled in by the service | Nothing to do. Hovering the badge shows `match.detail`. |
| Type | `flavor` | `Clean Steam files`, `Repack`, `Goldberg emu`. A few words. |
| Size | the first link in `links` that has `size` | `47.2 GB` |
| Posted | `postedAt` | ISO string. The UI shows "3 days ago" or a date. |
| Download button | `links` | With one link, the button opens it directly. With several, it opens a mirror list showing each link's `label`, `host`, `note` and `size`, plus a copy button. Give every link a distinct `label` such as the host name, `Torrent` or `Magnet`. Don't label them all "Download". |
| Expanded row (click the line) | `match.detail`, `notes`, `sourcePostUrl` | `notes` is one or two sentences from the post. `sourcePostUrl` becomes a "View post" button. |

Other parts of the panel:

- **Order.** The service sorts builds by match status (Latest first, Older builds last). Within each status it keeps your order, so return the newest builds first. The first row's Download button is highlighted as the recommended pick.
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
- An isolated guest profile returned `login-required` for automatic and manual checks. The live profile migrated only `useMockAvailability`; a separate profile retained a subsequent opt-in to sample mode.

## What I did not verify

- Exact security cookie lifetime, mid-check expiry, and signed-in search flood thresholds. A guest search reported a wait of a few minutes. Do not deliberately trigger rate limits.
- An end-to-end guest prompt followed by the user's sign-in and automatic rerun. Guest and member paths were checked separately to preserve the user's active session.
- Other languages, themes and custom date formats. Dates without a zone are interpreted in the desktop's local timezone. The forum account may use a different zone.
- File contents, safety, completeness, or ongoing availability. Link recognition is heuristic. An upload can be a patch or an extra, and obscure hosts, encoded links or multiple releases in a single paragraph can be missed. The counts above are post-derived candidates, not unique Steam versions.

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
- Run `node --experimental-strip-types --test tests/csrin.test.mjs` on Node 22.6+ to test the pure parsers without Electron. `tests/fixtures/csrin/` contains minimized markup with example names and replacement links. Never store raw signed-in HTML, session IDs or personal data.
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
