import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runScanPage } from "../src/server/tools/scanPage.js";
import { runCheckAiBots } from "../src/server/tools/checkAiBots.js";
import { runValidateSchema } from "../src/server/tools/validateSchema.js";
import { runCheckAssets } from "../src/server/tools/checkAssets.js";
import { evaluateRobots } from "../src/server/lib/robots.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(__dirname, "fixtures");

function readFixture(name: string): string {
  return fs.readFileSync(path.join(fixturesDir, name), "utf8");
}

let server: http.Server;
let baseUrl: string;

test.before(async () => {
  const goodHtml = readFixture("good-ssr.html");
  const spaHtml = readFixture("broken-spa.html");
  const badSchemaHtml = readFixture("bad-schema.html");
  const heavyAssetsHtml = readFixture("heavy-assets.html");
  const hugePng = Buffer.alloc(170 * 1024, 0x41);
  const smallWebp = Buffer.alloc(4 * 1024, 0x42);

  server = http.createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];
    const ua = String(req.headers["user-agent"] ?? "");

    if (urlPath === "/good") {
      if (ua.includes("PerplexityBot")) {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Forbidden by WAF");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(goodHtml);
      return;
    }

    if (urlPath === "/spa") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(spaHtml);
      return;
    }

    if (urlPath === "/bad-schema") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(badSchemaHtml);
      return;
    }

    if (urlPath === "/heavy-assets") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(heavyAssetsHtml);
      return;
    }

    if (urlPath === "/robots.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(
        [
          "User-agent: GPTBot",
          "Disallow: /",
          "",
          "User-agent: ClaudeBot",
          "Disallow: /good",
          "",
          "User-agent: *",
          "Allow: /",
          "Sitemap: http://127.0.0.1/sitemap.xml",
        ].join("\n")
      );
      return;
    }

    if (urlPath === "/llms.txt") {
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("# Crawl Lens\n> Local SEO & GEO auditor\n");
      return;
    }

    if (urlPath === "/hero.webp") {
      res.writeHead(200, {
        "content-type": "image/webp",
        "content-length": String(smallWebp.length),
      });
      res.end(req.method === "HEAD" ? undefined : smallWebp);
      return;
    }

    if (urlPath === "/huge.png") {
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": String(hugePng.length),
      });
      res.end(req.method === "HEAD" ? undefined : hugePng);
      return;
    }

    if (urlPath === "/head-405.webp") {
      if (req.method === "HEAD") {
        res.writeHead(405, { "content-type": "text/plain" });
        res.end();
        return;
      }
      res.writeHead(200, {
        "content-type": "image/webp",
        "content-length": String(smallWebp.length),
      });
      res.end(smallWebp);
      return;
    }

    if (urlPath === "/blocking.js") {
      res.writeHead(200, {
        "content-type": "application/javascript",
        "content-length": "1024",
      });
      res.end(req.method === "HEAD" ? undefined : "console.log('ok');");
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not Found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

test.after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("scan_page passes on good SSR page", async () => {
  const res = await runScanPage(`${baseUrl}/good`);
  assert.equal(res.structuredContent.status, 200);
  assert.equal(res.structuredContent.ssr.suspectedClientOnlySpa, false);
  assert.equal(res.structuredContent.summary.critical, 0);
  assert.ok(res.structuredContent.ssr.wordCount >= 100);
});

test("scan_page detects broken client-side SPA, noindex, missing title and H1", async () => {
  const res = await runScanPage(`${baseUrl}/spa`);
  assert.equal(res.structuredContent.ssr.suspectedClientOnlySpa, true);
  assert.ok(res.structuredContent.ssr.emptySpaRoots.includes("#root"));
  const ids = res.structuredContent.findings.map((f) => f.id);
  assert.ok(ids.includes("missing-title"));
  assert.ok(ids.includes("noindex-active"));
  assert.ok(ids.includes("missing-h1"));
  assert.ok(ids.includes("ssr-spa-warning"));
});

test("scan_page returns empty mode when url is omitted", async () => {
  const res = await runScanPage(undefined);
  assert.equal(res.structuredContent.mode, "empty");
  assert.equal(res.structuredContent.findings.length, 0);
});

test("robots.txt parser handles specific vs wildcard and longest match", () => {
  const content = [
    "User-agent: *",
    "Allow: /",
    "User-agent: GPTBot",
    "Disallow: /private",
    "Allow: /private/public",
  ].join("\n");

  assert.equal(evaluateRobots(content, "GPTBot", "/private/secret").allowed, false);
  assert.equal(evaluateRobots(content, "GPTBot", "/private/public/page").allowed, true);
  assert.equal(evaluateRobots(content, "Googlebot", "/private/secret").allowed, true);
});

test("check_ai_bots detects robots.txt blocks, WAF 403, and valid llms.txt", async () => {
  const res = await runCheckAiBots(`${baseUrl}/good`);
  assert.equal(res.structuredContent.robotsTxt.found, true);
  assert.equal(res.structuredContent.llmsTxt.valid, true);

  const gpt = res.structuredContent.bots.find((b) => b.bot === "GPTBot");
  const claude = res.structuredContent.bots.find((b) => b.bot === "ClaudeBot");
  const perplexity = res.structuredContent.bots.find((b) => b.bot === "PerplexityBot");
  const google = res.structuredContent.bots.find((b) => b.bot === "Googlebot");

  assert.equal(gpt?.robotsAllowed, false);
  assert.equal(claude?.robotsAllowed, false);
  assert.equal(perplexity?.wafBlocked, true);
  assert.equal(perplexity?.httpStatus, 403);
  assert.equal(google?.robotsAllowed, true);
  assert.equal(google?.httpStatus, 200);
});

test("validate_schema catches invalid JSON and missing required fields", async () => {
  const res = await runValidateSchema(`${baseUrl}/bad-schema`);
  assert.equal(res.structuredContent.blockCount, 3);
  const ids = res.structuredContent.findings.map((f) => f.id);
  assert.ok(ids.includes("invalid-json-ld-0"));
  assert.ok(res.structuredContent.findings.some((f) => f.severity === "critical" && f.detail.includes("address")));
  assert.ok(res.structuredContent.findings.some((f) => f.severity === "critical" && f.detail.includes("headline")));
});

test("check_assets flags missing alt, missing dimensions, >150KB PNG, 404, render-blocking script, and survives 405 HEAD", async () => {
  const res = await runCheckAssets(`${baseUrl}/heavy-assets`);
  const ids = res.structuredContent.findings.map((f) => f.id);
  assert.ok(ids.includes("missing-alt"));
  assert.ok(ids.includes("missing-dimensions"));
  assert.ok(ids.includes("render-blocking-scripts"));
  assert.ok(ids.some((id) => id.startsWith("large-img-")));
  assert.ok(ids.some((id) => id.startsWith("asset-broken-")));

  const head405 = res.structuredContent.assets.find((a) => a.url.endsWith("/head-405.webp"));
  assert.equal(head405?.headBlocked, true);
});

test("tools handle unreachable localhost port gracefully without throwing", async () => {
  const res = await runScanPage("http://127.0.0.1:59999/unreachable");
  assert.equal(res.structuredContent.status, 0);
  assert.ok(res.structuredContent.summary.critical >= 1);
});
