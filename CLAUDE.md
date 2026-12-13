# Scout

Electron + React + TypeScript app (electron-vite). Browse Steam games, check availability on cs.rin.ru.

- Run: `npm run dev`. Verify: `npm run typecheck && npm run build`.
- All network calls live in the main process (`src/main`). The renderer only uses `window.api`, typed by `AppApi` in `src/shared/ipc.ts`. Add a channel to `IPC`, a handler in `src/main/ipc.ts`, and a method in `src/preload/index.ts` together.
- cs.rin.ru work starts at `docs/HANDOFF-csrin.md`.
- Styling is plain CSS with OKLCH tokens in `src/renderer/src/styles/tokens.css`. The `--bg` values must match the title bar overlay colours in `src/main/index.ts`.
- UI copy: no em dashes.
