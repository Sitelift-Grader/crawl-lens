---
name: audit-site
description: Audit a localhost or live URL for technical SEO, SSR rendering, AI-crawler access (GEO), /llms.txt, JSON-LD structured data, and asset health using Crawl Lens.
---

# Crawl Lens Site Audit

When the user asks to audit a website, `localhost` dev server, or URL for SEO, GEO, AI-bot access, `/llms.txt`, JSON-LD, or SSR rendering:

1. **Run all 4 Crawl Lens MCP tools in parallel** for the target URL:
   - `scan_page` (SEO metadata, canonical, `noindex`, TTFB, SSR vs client-only SPA)
   - `check_ai_bots` (`/robots.txt`, `/llms.txt`, and `OAI-SearchBot`, `PerplexityBot`, `Claude-SearchBot`, `ChatGPT-User`, `GPTBot`, `ClaudeBot`, `Google-Extended`, `Googlebot`)
   - `validate_schema` (JSON-LD `@context`, `@type`, `@graph`, required & recommended fields)
   - `check_assets` (broken assets, oversized images/scripts, missing `alt`/`width`/`height`, render-blocking `<head>` scripts)
   - If no URL is provided, call `scan_page` without arguments to open the interactive Crawl Lens UI.

2. **Summarize results clearly**:
   - Report the 0-100 score per category and overall health.
   - Group findings into **Critical Issues**, **Warnings**, and **Passed**.
   - If auditing `localhost` or a site matching the active workspace, immediately offer concrete code fixes for every critical issue and warning.
