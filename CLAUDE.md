# Scout

Electron + React + TypeScript app (electron-vite). Browse Steam games, check availability on cs.rin.ru.

- Run: `npm run dev`. Verify: `npm run typecheck && npm run build`.
- All network calls live in the main process (`src/main`). The renderer only uses `window.api`, typed by `AppApi` in `src/shared/ipc.ts`. Add a channel to `IPC`, a handler in `src/main/ipc.ts`, and a method in `src/preload/index.ts` together.
- cs.rin.ru work starts at `docs/AVAILABILITY.md`.
- Styling is plain CSS with OKLCH tokens in `src/renderer/src/styles/tokens.css`, built from the accent and tone presets in `src/shared/theme.ts`. The `--bg` values must match `chromeColors()` in that file, which colours the title bar overlay.
- UI copy: no em dashes.
