# Crawl Lens

100% local Antigravity plugin (MCP server + interactive MCP App UI) to audit any `localhost` or live URL for technical SEO, AI-crawler access (GEO), JSON-LD structured data, and asset health in under 3 seconds.

- **Works on `http://localhost:3000` & live domains** — catch broken SSR, `noindex`, or missing schema before deploying.
- **Zero accounts, zero API keys, zero external SaaS** — all checks run locally on your machine.
- **Zero Chromium download** — deterministic HTTP + Cheerio HTML inspection (`dist/server.mjs` + `dist/ui.html`).

## Install

```bash
agy plugin install https://github.com/Sitelift-Grader/crawl-lens
```

## Quick Start

Run the `/audit-site` slash command in Antigravity:

```text
/audit-site http://localhost:3000
/audit-site https://example.com
```

## MCP Tools & Interactive UI

| Tool | What it checks |
| --- | --- |
| `scan_page` | HTTP status, redirect chain, TTFB (ms), `<title>`, meta description, canonical, `robots`/`X-Robots-Tag`, `<h1>` count, Open Graph tags, and SSR vs empty client-side SPA (`#root`, `#__next`, `#app`, `< 100` words). |
| `check_ai_bots` | `/robots.txt` rules + live HTTP probes for `GPTBot`, `OAI-SearchBot`, `ClaudeBot`, `PerplexityBot`, `Googlebot`, plus `/llms.txt` validation. |
| `validate_schema` | Extracts `application/ld+json`, validates JSON syntax, `@context`, `@type`, and core fields for `Organization`, `LocalBusiness`, `Article`, `Product`, `FAQPage`, `BreadcrumbList`. |
| `check_assets` | Inspects `<img>` (`alt`, `width`/`height`, `> 150 KB`, legacy PNG/JPG) and external `<script>` tags via up to 25 `HEAD` requests. |

The interactive MCP App UI (`ui://crawl-lens/app.html`) adapts to Antigravity's light/dark theme and provides 4 tabs (**Overzicht**, **AI-bots**, **Schema**, **Assets**) with one-click **Fix in code** actions.

## Development

```bash
npm install
npm run build
npm test
agy plugin validate --strict .
```
