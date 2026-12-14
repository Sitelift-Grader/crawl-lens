# Crawl Lens

**Catch broken SSR, `noindex` accidents, blocked AI crawlers, and invalid JSON-LD on `localhost` in <3s — zero API keys, zero Chromium.**

Crawl Lens is a fast, deterministic Antigravity plugin & MCP App for pre-deploy technical SEO, GEO (Generative Engine Optimization), AI-bot access, Schema.org JSON-LD, and asset auditing.

## What's in v0.2.0

- **4 Parallel MCP Tools** (deterministic HTTP + Cheerio, max 25 asset checks):
  - `scan_page`: Raw-HTML SEO metadata, canonical, `noindex`/`none`, TTFB, redirect chains, and SSR vs client-only SPA detection.
  - `check_ai_bots`: Role-aware 8-bot matrix (`OAI-SearchBot`, `PerplexityBot`, `Claude-SearchBot`, `ChatGPT-User`, `GPTBot`, `ClaudeBot`, `Google-Extended`, `Googlebot`), RFC 9309 `robots.txt` evaluation, `/llms.txt` quality hints, and a 0-100 `geoScore`.
  - `validate_schema`: JSON-LD `@graph` & nested field validation with exact missing-field paths and a 0-100 score.
  - `check_assets`: Image & script payload sizes (with `Range`/`GET` fallback on 405 `HEAD`), missing `alt`/`width`/`height`, and render-blocking `<head>` scripts.
- **Interactive MCP App UI**:
  - 1-click **Full Audit** running all 4 tools in parallel with overall & per-tab 0-100 scores.
  - **Overview**, **AI Bots**, **Schema**, and **Assets** tabs with compact detail tables and expandable findings.
  - **Bilingual EN/NL** auto-detected from host locale with a top-bar toggle, plus light/dark theme support.

## Development

```bash
npm install
npm run typecheck
npm run build
npm test
```

Validate plugin strictly:

```bash
agy plugin validate --strict .
```
