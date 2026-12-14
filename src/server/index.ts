import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { runScanPage } from "./tools/scanPage.js";
import { runCheckAiBots } from "./tools/checkAiBots.js";
import { runValidateSchema } from "./tools/validateSchema.js";
import { runCheckAssets } from "./tools/checkAssets.js";

const APP_URI = "ui://crawl-lens/app.html";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FALLBACK_UI_HTML = `<!doctype html>
<html lang="nl">
<head><meta charset="utf-8"><title>Crawl Lens</title></head>
<body><p>Crawl Lens UI nog niet gebouwd. Draai <code>npm run build:ui</code>.</p></body>
</html>`;

function loadUiHtml(): string {
  const overridePath = process.env.CRAWL_LENS_UI_HTML;
  const candidate = overridePath
    ? path.resolve(overridePath)
    : path.resolve(__dirname, "ui.html");
  try {
    return fs.readFileSync(candidate, "utf8");
  } catch {
    return FALLBACK_UI_HTML;
  }
}

const server = new McpServer({
  name: "crawl-lens",
  version: "0.1.0",
});

server.registerResource(
  "crawl-lens-ui",
  APP_URI,
  {
    description: "Crawl Lens interactieve SEO, GEO, Schema & Asset audit UI",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: loadUiHtml(),
      },
    ],
  })
);

server.registerTool(
  "scan_page",
  {
    title: "Scan Page (SEO & SSR)",
    description:
      "Controleert HTTP-status, redirect-keten, TTFB, title, meta description, canonical, robots/X-Robots-Tag, H1, Open Graph en SSR vs lege client-side SPA.",
    inputSchema: {
      url: z
        .string()
        .optional()
        .describe("De URL om te scannen (bijv. http://localhost:3000 of https://example.com)."),
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
      "com.google.antigravity/ui": {
        entrypoints: [{ type: "aux_pane", title: "Crawl Lens" }],
      },
    },
  },
  async ({ url }) => {
    const res = await runScanPage(url);
    return {
      content: [{ type: "text", text: res.text }],
      structuredContent: res.structuredContent as unknown as Record<string, unknown>,
    };
  }
);

server.registerTool(
  "check_ai_bots",
  {
    title: "Check AI Bots & GEO",
    description:
      "Controleert /robots.txt, /llms.txt en voert live HTTP-probes uit als GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot en Googlebot.",
    inputSchema: {
      url: z.string().describe("De URL om te controleren voor AI-crawlers."),
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
    },
  },
  async ({ url }) => {
    const res = await runCheckAiBots(url);
    return {
      content: [{ type: "text", text: res.text }],
      structuredContent: res.structuredContent as unknown as Record<string, unknown>,
    };
  }
);

server.registerTool(
  "validate_schema",
  {
    title: "Validate JSON-LD Schema",
    description:
      "Extraheert alle application/ld+json-blokken, controleert JSON-syntax en verifieert kernvelden voor Organization, LocalBusiness, Article, Product, FAQPage en BreadcrumbList.",
    inputSchema: {
      url: z.string().describe("De URL waarvan de JSON-LD structured data gevalideerd wordt."),
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
    },
  },
  async ({ url }) => {
    const res = await runValidateSchema(url);
    return {
      content: [{ type: "text", text: res.text }],
      structuredContent: res.structuredContent as unknown as Record<string, unknown>,
    };
  }
);

server.registerTool(
  "check_assets",
  {
    title: "Check Images & Scripts",
    description:
      "Inspecteert <img>-tags (alt, width/height, formaat, bestandsgrootte >150 KB) en externe scripts via max 25 HEAD-requests.",
    inputSchema: {
      url: z.string().describe("De URL waarvan afbeeldingen en scripts gecontroleerd worden."),
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
    },
  },
  async ({ url }) => {
    const res = await runCheckAssets(url);
    return {
      content: [{ type: "text", text: res.text }],
      structuredContent: res.structuredContent as unknown as Record<string, unknown>,
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Crawl Lens MCP server error:", err);
  process.exit(1);
});
