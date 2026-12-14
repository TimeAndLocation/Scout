# Contributing to Scout

Scout is approaching 1.0, and bug reports, file-host resolver fixes, UI refinements, and documentation improvements are all welcome.

## Development setup

Scout requires **Node.js 22 or newer** and currently targets **Windows**.

```bash
npm install          # Installs dependencies and downloads the Electron binary
npm run dev          # Starts Scout with hot reload
npm run typecheck    # Type-checks main, preload, and renderer targets
npm test             # Runs the Node unit test suite (no Electron required)
npm run build        # Produces the production bundle in out/
npm run dist         # Packages an unpacked Windows build in dist/
```

If Electron fails to launch because its binary is missing, run:

```bash
node node_modules/electron/install.js
```

## Architecture at a glance

- **Main process (`src/main/`)** owns all network traffic, session partitions, file I/O, archive extraction, process launching, and Steam / cs.rin.ru integrations.
- **Preload (`src/preload/`)** exposes a narrow, typed `window.api` bridge to the renderer.
- **Shared (`src/shared/`)** holds shared types, URL matchers, and pure logic used by both main and renderer processes.
- **Renderer (`src/renderer/`)** is a React + TypeScript UI styled with plain CSS and OKLCH design tokens (`src/renderer/src/styles/tokens.css`).

When adding a new IPC capability, update all three places together:
1. Channel name and types in `src/shared/ipc.ts`
2. Handler in `src/main/ipc.ts`
3. Exposed method in `src/preload/index.ts` (and `src/preload/index.d.ts`)

## Guidelines

- **Keep parsers pure and tested.** Forum markup parsing, version matching, host-page parsing, resume logic, and emulator planning are intentionally kept free of Electron imports so they run fast under `npm test`.
- **Never commit personal or live session data.** Test fixtures in `tests/fixtures/` must use minimized markup with placeholder names and links, never raw signed-in HTML, cookies, usernames, or session IDs.
- **Respect CAPTCHAs and rate limits.** Host resolvers must never attempt to automate CAPTCHA solving; when a human check is required, surface the window to the user. Forum requests must go through the adaptive scheduler in `src/main/availability/csrin/scheduler.ts`.
- **Match theme chrome tokens.** If you change `--bg` in `src/renderer/src/styles/tokens.css`, update the matching title bar overlay colors in `src/main/index.ts`.

## Submitting a pull request

1. Fork the repository and create a branch from `main`.
2. Make focused changes with tests covering any parser, matching, resolver, or download behavior you touch.
3. Verify locally that all three checks pass:
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```
4. Open a pull request describing what changed, why, and how you tested it.
