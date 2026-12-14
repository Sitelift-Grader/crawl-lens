# Crawl Lens — Development Guide

## Build & Test
- `npm run typecheck`: Type-check server, UI, and tests with `tsc --noEmit`.
- `npm test`: Run unit tests against local HTML/HTTP fixtures (`node --test tests/tools.test.ts`).
- `npm run build`: Build `dist/ui.html` (Vite singlefile) and `dist/server.mjs` (esbuild).
- `agy plugin validate --strict .`: Validate Antigravity plugin manifest and bundle.
