---
name: audit-site
description: Audit a localhost or live URL for technical SEO, SSR rendering, AI-crawler access (GEO), JSON-LD structured data, and asset health using Crawl Lens.
---

# /audit-site

Use this skill when the user runs `/audit-site <url>` or asks to audit a webpage (e.g. `http://localhost:3000` or `https://example.com`).

## Workflow

1. Determine the target URL from the user's message (default to `http://localhost:3000` if they say "localhost" without a port).
2. Run all 4 Crawl Lens MCP tools **in parallel** on the target URL:
   - `scan_page`
   - `check_ai_bots`
   - `validate_schema`
   - `check_assets`
3. Present a concise summary grouped by **Kritieke fouten**, **Waarschuwingen**, and **Geslaagd**.
4. For every critical issue or actionable warning, offer to fix it directly in the workspace source code.
