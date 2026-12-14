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

const UI_CSP = {
  connectDomains: [] as string[],
  resourceDomains: [] as string[],
  frameDomains: [] as string[],
};

const TOOL_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const FALLBACK_UI_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Crawl Lens</title></head>
<body><p>Crawl Lens UI not built yet. Run <code>npm run build:ui</code>.</p></body>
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
  version: "0.2.0",
});

server.registerResource(
  "crawl-lens-ui",
  APP_URI,
  {
    description: "Crawl Lens interactive SEO, GEO, Schema & Asset audit UI",
    mimeType: "text/html;profile=mcp-app",
    _meta: {
      ui: {
        prefersBorder: false,
        csp: UI_CSP,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: "text/html;profile=mcp-app",
        text: loadUiHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
            csp: UI_CSP,
          },
        },
      },
    ],
  })
);

function formatToolError(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: `Error: ${message}` }],
  };
}

server.registerTool(
  "scan_page",
  {
    title: "Scan Page (SEO & SSR)",
    description:
      "Scan a URL (localhost or live) for raw-HTML SEO metadata, canonical, robots/noindex, TTFB, redirect chain, and SSR vs client-side SPA hydration. Omit url to open the interactive Crawl Lens UI.",
    inputSchema: {
      url: z
        .string()
        .optional()
        .describe("Target URL (e.g. http://localhost:3000 or https://example.com)."),
    },
    annotations: TOOL_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: APP_URI,
        visibility: ["model", "app"],
      },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Crawl Lens" },
          { type: "global", title: "Crawl Lens" },
        ],
      },
    },
  },
  async ({ url }) => {
    try {
      const res = await runScanPage(url);
      return {
        content: [{ type: "text", text: res.text }],
        structuredContent: res.structuredContent as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return formatToolError(err);
    }
  }
);

server.registerTool(
  "check_ai_bots",
  {
    title: "Check AI Bots & GEO",
    description:
      "Check /robots.txt, /llms.txt, and WAF/HTTP access for AI search & training crawlers (OAI-SearchBot, PerplexityBot, Claude-SearchBot, ChatGPT-User, GPTBot, ClaudeBot, Google-Extended, Googlebot) with a 0-100 GEO score.",
    inputSchema: {
      url: z
        .string()
        .describe("Target URL (e.g. http://localhost:3000 or https://example.com)."),
    },
    annotations: TOOL_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: APP_URI,
        visibility: ["model", "app"],
      },
    },
  },
  async ({ url }) => {
    try {
      const res = await runCheckAiBots(url);
      return {
        content: [{ type: "text", text: res.text }],
        structuredContent: res.structuredContent as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return formatToolError(err);
    }
  }
);

server.registerTool(
  "validate_schema",
  {
    title: "Validate Schema (JSON-LD)",
    description:
      "Parse and validate all JSON-LD <script type='application/ld+json'> blocks (including @graph) for Schema.org @context, @type, and required/recommended fields with a 0-100 score.",
    inputSchema: {
      url: z
        .string()
        .describe("Target URL (e.g. http://localhost:3000 or https://example.com)."),
    },
    annotations: TOOL_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: APP_URI,
        visibility: ["model", "app"],
      },
    },
  },
  async ({ url }) => {
    try {
      const res = await runValidateSchema(url);
      return {
        content: [{ type: "text", text: res.text }],
        structuredContent: res.structuredContent as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return formatToolError(err);
    }
  }
);

server.registerTool(
  "check_assets",
  {
    title: "Check Assets & Performance",
    description:
      "Inspect images and scripts on a page for broken URLs, large payloads (>150 KB images, >250 KB JS), legacy formats, missing alt/dimensions, and render-blocking <head> scripts.",
    inputSchema: {
      url: z
        .string()
        .describe("Target URL (e.g. http://localhost:3000 or https://example.com)."),
    },
    annotations: TOOL_ANNOTATIONS,
    _meta: {
      ui: {
        resourceUri: APP_URI,
        visibility: ["model", "app"],
      },
    },
  },
  async ({ url }) => {
    try {
      const res = await runCheckAssets(url);
      return {
        content: [{ type: "text", text: res.text }],
        structuredContent: res.structuredContent as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return formatToolError(err);
    }
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error("Crawl Lens server error:", err);
  process.exit(1);
});
