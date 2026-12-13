# Handoff: the cs.rin.ru checker

You're picking up a working Electron app. The Steam side is done. Your job is the part that reads cs.rin.ru: forum search, finding the right topic for a game, and pulling builds and download links out of a topic.

Read `README.md` first for how to run it. Then read the files listed under "Where things are". They're short.

## What the user wants

The user browses Steam games in the app and presses **Check availability** on a game. The app finds the game's cs.rin.ru topic, lists every build posted there with its download links, and says which Steam version each build is. There's also a manual **Forum search** page where they search the forum, pick a topic and check only that one, for when the automatic match picks the wrong topic.

The user has a cs.rin.ru account and signs in through the app's own browser window (Settings, then Sign in). Download links are only visible to signed-in members.

## What's already built

You don't need to touch the UI, IPC, or Steam code. All of this works today with sample data:

- **The provider contract.** `src/main/availability/provider.ts` defines `AvailabilityProvider` with three methods: `searchForums`, `checkGame`, `checkTopic`. The result types (`ForumTopic`, `BuildCandidate`, `DownloadLink`) are in `src/shared/types.ts`, with comments on each field.
- **The stub you'll fill in.** `src/main/availability/csrin/provider.ts`. Every method throws `NOT_IMPLEMENTED` right now. The doc comment at the top spells out what each method should return.
- **The orchestration.** `src/main/availability/service.ts` picks the provider, forwards `ctx.report()` progress lines to the UI, handles Cancel through `ctx.signal`, and turns thrown errors into result states. `AppError('LOGIN_REQUIRED', msg)` becomes a "Sign in" prompt in the UI. Any other error becomes "Check failed" with your message.
- **Version matching.** After your provider returns, the service fetches Steam's build info and runs `annotateBuilds()` from `versionMatch.ts`. You only fill `buildId`, `version` and `postedAt` on each `BuildCandidate` as best the post allows. The matcher handles the rest: an exact Steam build ID beats a version string found in patch-note titles, and that beats comparing the post date with Steam's last update.
- **The transport.** `src/main/availability/csrin/client.ts`:
  - `fetchHtml(url, signal)` returns `{ url, status, html }` using the signed-in session.
  - `renderHtml(url, signal)` loads a page in a hidden window and returns the DOM after scripts ran. You probably won't need it.
  - `openLoginWindow()`, `getAuthStatus()`, `logout()` handle sign-in.
  - Everything shares the persistent session partition `persist:csrin`, so cookies survive restarts.
- **Sample data.** `src/main/availability/mock.ts` returns made-up results. It's a good reference for what a full result looks like.

## What I verified on cs.rin.ru (2026-12-13)

- Every first request returns HTTP 401 with a page titled `CS RIN - Security check`. An inline script sets a `securitytoken` cookie and redirects through `/securitycheck/<path>`. Plain curl or `net.fetch` can't get past it.
- `fetchHtml` handles it. It sees the check page, loads the URL once in a hidden window (about one second), then retries with `session.fetch`. After that, plain `session.fetch` keeps working with the cookie, at about 200 ms per page. I confirmed this with `SCOUT_DEBUG_CSRIN=1`, which logs `security check ... solving` and then `fetch ok after solve 200`.
- The forum runs phpBB. The login page is `https://cs.rin.ru/forum/ucp.php?mode=login`.

## What I did not verify

I never signed in, so these are guesses you need to check against the real pages:

- `looksSignedIn()` looks for a `ucp.php?mode=logout` link. That's standard phpBB, but confirm it.
- `extractUsername()` uses a regex for the old phpBB "Logout [ name ]" markup. It may be wrong for this theme.
- How long the security token lasts, and whether it ever comes back mid-session. `fetchHtml` re-solves it automatically if it does.
- The search URL and parameters, forum IDs, post markup, how links are hidden from guests, and search flood limits.

## Your tasks, in order

1. **Sign in and look around.** Run `npm run dev`, go to Settings and sign in. The window closes by itself once a logout link shows up. Then save real HTML for a search results page, a game topic (page 1 and page 2), and a topic viewed as a guest. Keep them as test fixtures. Don't commit anything that contains your session ID or username.
2. **Fix sign-in detection** in `client.ts` if the real markup needs it. The sidebar and Settings should show "Signed in as <name>".
3. **`searchForums(query)`.** Run the phpBB search, likely `search.php` with `keywords`, topic titles only, results shown as topics, and map each row to a `ForumTopic`. Fill `id` with the topic ID from `t=`, and fill `url`, `title`, `forumName`, `replies`, `views` and `lastPostAt` when the row has them. If the forum says you must sign in to search, throw `LOGIN_REQUIRED`. If it hits a search flood limit, throw an `AppError` whose message tells the user how long to wait.
4. **`checkTopic({ url, appId?, title? })`.** Fetch the topic, follow pagination (phpBB uses `&start=N`), and split it into `BuildCandidate`s. Usually that's one per post that has download links. From each post, extract:
   - `links`. Set `kind` from the URL: `magnet:` is `magnet`, `.torrent` is `torrent`, known file hosts are `filehost`. Put the host name in `host`, and any size or part count in `size` or `note`.
   - `buildId`. Posts often say "Build 12345678". This is the strongest signal for the matcher.
   - `version`, such as "v1.4.2" or "Hotfix #36". It gets matched against Steam patch-note titles.
   - `postedAt` as an ISO string, `sourcePostUrl` as a link to that post (`viewtopic.php?p=<id>#p<id>`), and a short `label`.
   - If a Steam store link appears in the first post, set `topic.appId`. The service then cross-checks builds even when the check started from Forum search.
   - If links are hidden because you're signed out, throw `LOGIN_REQUIRED`. Don't return zero builds.
5. **`checkGame({ appId, name })`.** Find the topic, then reuse `checkTopic`. A good order: search titles for the game name, prefer the topic whose first post links `store.steampowered.com/app/<appId>`, and put the runners-up in `otherTopics`, which the UI shows as "Wrong topic? Check one of these instead". If nothing matches, return `status: 'not-found'` with a message. Titles on the forum may differ from Steam's, so strip ™ and ®, edition suffixes and punctuation before searching.
6. **Turn on the real provider.** Set `useMockAvailability: false` in `DEFAULT_SETTINGS` (`src/shared/types.ts`). Existing installs saved `true` in `%APPDATA%/Scout/settings.json`, so the default alone won't flip it. Add a one-time migration in `loadSettings()` (`src/main/services/settings.ts`), or tell the user to switch it off in Settings.

## Rules of the road

- Call `ctx.report('Short stage text', 'optional detail')` before each slow step. The UI shows it as the progress line.
- Pass `ctx.signal` to every `fetchHtml` call so Cancel works.
- Be gentle with the forum. Make requests one at a time, cache topic pages for a few minutes (`createCache` in `src/main/services/cache.ts`), and don't fetch more than a topic needs.
- Keep parsing in pure functions that take an HTML string, so you can test them on saved fixtures without Electron. cheerio is already a dependency. There's no test runner yet; vitest is the easy choice.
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
- Signed out, the check shows the sign-in prompt. After signing in from that prompt, it reruns and succeeds.
- Cancel works mid-check.
- Sample data is off by default, and the "Sample data" badge no longer appears.
- `npm run typecheck` and `npm run build` pass.

Screenshots of the current UI are in `docs/screenshots/`.
