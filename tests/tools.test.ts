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
import { assertSafeUrl } from "../src/server/lib/http.js";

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

    if (urlPath === "/slow") {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "content-type": "text/html" });
          res.end("<html><body>slow</body></html>");
        }
      }, 400);
      return;
    }

    if (urlPath === "/ssr-with-widget") {
      const words = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html lang="en"><head><title>SSR Page With Widget Mount</title><meta name="description" content="A valid server-rendered page that also has an empty widget mount."><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Main SSR Heading</h1><p>${words}</p><div id="app"></div></body></html>`
      );
      return;
    }

    if (urlPath === "/robots-none") {
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "x-robots-tag": "none",
      });
      res.end(
        `<!doctype html><html lang="en"><head><title>Robots None Page</title><meta name="robots" content="none"></head><body><h1>Robots None</h1></body></html>`
      );
      return;
    }

    if (urlPath === "/empty-h1") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html lang="en"><head><title>Empty H1 Page Title</title></head><body><h1>   </h1><p>Some content here.</p></body></html>`
      );
      return;
    }

    if (urlPath === "/bad-canonicals") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html lang="en"><head><title>Bad Canonical Page</title><link rel="canonical" href="/relative-path"></head><body><h1>Canonical Test</h1></body></html>`
      );
      return;
    }

    if (urlPath === "/many-assets") {
      const imgs = Array.from({ length: 28 }, (_, i) => `<img src="/small-${i}.webp" alt="img" width="10" height="10">`).join("");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<!doctype html><html><head><title>Many Assets</title><script src="/blocking.js"></script></head><body>${imgs}</body></html>`
      );
      return;
    }

    if (urlPath.startsWith("/small-")) {
      res.writeHead(200, { "content-type": "image/webp", "content-length": "512" });
      res.end(req.method === "HEAD" ? undefined : Buffer.alloc(512));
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
  server.closeAllConnections?.();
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
  assert.equal(res.structuredContent.score, 0);
});

test("v0.2.0: scores are bounded 0..100 across all 4 tools and 0 on empty/error/404", async () => {
  const empty = await runScanPage(undefined);
  assert.equal(empty.structuredContent.score, 0);
  assert.equal(empty.structuredContent.summary.score, 0);

  const notFound = await runScanPage(`${baseUrl}/does-not-exist-404`);
  assert.equal(notFound.structuredContent.status, 404);
  assert.equal(notFound.structuredContent.score, 0);

  const goodScan = await runScanPage(`${baseUrl}/good`);
  assert.ok(goodScan.structuredContent.score > 70 && goodScan.structuredContent.score <= 100);

  const brokenScan = await runScanPage(`${baseUrl}/spa`);
  assert.ok(brokenScan.structuredContent.score <= 25);

  const botsRes = await runCheckAiBots(`${baseUrl}/good`);
  assert.ok(botsRes.structuredContent.score >= 0 && botsRes.structuredContent.score <= 100);
  assert.equal(botsRes.structuredContent.geoScore.score, botsRes.structuredContent.score);
  assert.ok(botsRes.structuredContent.bots.every((b) => Boolean(b.role) && Boolean(b.verdict)));

  const goodSchema = await runValidateSchema(`${baseUrl}/good`);
  assert.ok(goodSchema.structuredContent.score >= 80);

  const badSchema = await runValidateSchema(`${baseUrl}/bad-schema`);
  assert.ok(badSchema.structuredContent.score < goodSchema.structuredContent.score);

  const assetsRes = await runCheckAssets(`${baseUrl}/heavy-assets`);
  assert.equal(assetsRes.structuredContent.assets.length, 4);
  assert.ok(assetsRes.structuredContent.score >= 0 && assetsRes.structuredContent.score <= 100);
  assert.ok(assetsRes.structuredContent.assets.every((a) => typeof a.filename === "string"));
});

test("v0.2.0: SEO/SSR edge cases (SSR+widget, robots none, empty h1, relative canonical)", async () => {
  const ssrWidget = await runScanPage(`${baseUrl}/ssr-with-widget`);
  assert.equal(ssrWidget.structuredContent.ssr.suspectedClientOnlySpa, false);
  assert.ok(ssrWidget.structuredContent.ssr.wordCount >= 100);

  const robotsNone = await runScanPage(`${baseUrl}/robots-none`);
  assert.ok(robotsNone.structuredContent.findings.some((f) => f.id === "noindex-active"));
  assert.ok(robotsNone.structuredContent.score <= 25);

  const emptyH1 = await runScanPage(`${baseUrl}/empty-h1`);
  assert.ok(emptyH1.structuredContent.findings.some((f) => f.id === "missing-h1"));
  assert.ok(!emptyH1.structuredContent.findings.some((f) => f.id === "h1-ok"));

  const badCanon = await runScanPage(`${baseUrl}/bad-canonicals`);
  assert.ok(badCanon.structuredContent.findings.some((f) => f.id === "canonical-relative"));
});

test("v0.2.0: check_assets exact fields, 405 HEAD Range fallback, and 25-request cap", async () => {
  const res = await runCheckAssets(`${baseUrl}/heavy-assets`);
  const sc = res.structuredContent;
  assert.equal(sc.totalImages, 3);
  assert.equal(sc.totalScripts, 1);
  assert.equal(sc.checkedCount, 4);
  assert.ok(sc.oversizedAssets.length >= 1);
  assert.ok(sc.renderBlockingFiles.length === 1);
  assert.ok(sc.missingAltFiles.length >= 1);
  assert.ok(sc.missingDimensionFiles.length >= 1);

  const head405 = sc.assets.find((a) => a.url.endsWith("/head-405.webp"));
  assert.ok(head405);
  assert.equal(head405.headBlocked, true);
  assert.equal(head405.status, 200);
  assert.equal(head405.bytes, 4096);

  const huge = sc.assets.find((a) => a.url.endsWith("/huge.png"));
  assert.equal(huge?.bytes, 174080);

  const missing = sc.assets.find((a) => a.url.endsWith("/missing.webp"));
  assert.equal(missing?.status, 404);

  const blocking = sc.assets.find((a) => a.url.endsWith("/blocking.js"));
  assert.equal(blocking?.renderBlocking, true);

  const many = await runCheckAssets(`${baseUrl}/many-assets`);
  assert.equal(many.structuredContent.checkedCount, 25);
  assert.ok(many.structuredContent.assets.some((a) => a.kind === "script"));
});

test("v0.2.0: timeoutMs, invalid URLs, and unreachable port across all 4 tools", async () => {
  const slow = await runScanPage(`${baseUrl}/slow`, { timeoutMs: 50 });
  assert.equal(slow.structuredContent.score, 0);
  assert.ok(slow.structuredContent.findings.some((f) => f.id === "http-error"));

  for (const badUrl of ["", "ftp://example.com", "http://127.0.0.1:1"]) {
    const b = await runCheckAiBots(badUrl);
    assert.equal(b.structuredContent.score, 0);
    const s = await runValidateSchema(badUrl);
    assert.equal(s.structuredContent.score, 0);
    const a = await runCheckAssets(badUrl);
    assert.equal(a.structuredContent.score, 0);
  }
});

test("v0.2.0: robots.ts merges duplicate User-agent groups and ignores empty patterns", () => {
  const robots = [
    "User-agent: GPTBot",
    "Disallow: /private/",
    "",
    "User-agent: GPTBot",
    "Disallow: /secret/",
    "Allow:",
  ].join("\n");

  const r1 = evaluateRobots(robots, "GPTBot/1.0", "/private/x");
  assert.equal(r1.allowed, false);
  const r2 = evaluateRobots(robots, "GPTBot/1.0", "/secret/y");
  assert.equal(r2.allowed, false);
  const r3 = evaluateRobots(robots, "GPTBot/1.0", "/public");
  assert.equal(r3.allowed, true);
});

test("v0.2.0: assertSafeUrl blocks credentials, metadata IPs, and public-to-private redirects", () => {
  assert.throws(() => assertSafeUrl("https://user:pass@example.com/"));
  assert.throws(() => assertSafeUrl("http://169.254.169.254/latest/meta-data/"));
  assert.throws(() => assertSafeUrl("http://127.0.0.1:3000/", false));
  assert.doesNotThrow(() => assertSafeUrl("http://localhost:3000/", true));
});
