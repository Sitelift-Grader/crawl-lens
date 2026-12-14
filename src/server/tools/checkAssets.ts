import * as cheerio from "cheerio";
import { fetchWithTrace } from "../lib/http.js";
import {
  Finding,
  SummaryCounts,
  clampScore,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface AssetItem {
  kind: "image" | "script";
  url: string;
  filename: string;
  status: number;
  contentType: string;
  bytes: number | null;
  sizeKb: number | null;
  headBlocked?: boolean;
  alt?: string;
  hasDimensions?: boolean;
  renderBlocking?: boolean;
}

export interface CheckAssetsResult {
  tool: "check_assets";
  score: number;
  url: string;
  finalUrl: string;
  totalImages: number;
  totalScripts: number;
  checkedCount: number;
  totalImageKb: number;
  totalScriptKb: number;
  totalAssetKb: number;
  oversizedAssets: string[];
  renderBlockingFiles: string[];
  missingAltFiles: string[];
  missingDimensionFiles: string[];
  assets: AssetItem[];
  summary: SummaryCounts;
  findings: Finding[];
}

const MAX_HEAD_REQUESTS = 25;
const CONCURRENCY = 6;
const RESERVED_SCRIPT_SLOTS = 8;

function extractFilename(rawUrl: string): string {
  if (rawUrl.startsWith("data:")) return "data-uri";
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    return parts[parts.length - 1] || u.hostname;
  } catch {
    return rawUrl.slice(0, 48);
  }
}

function toKb(bytes: number | null): number | null {
  if (bytes === null || !Number.isFinite(bytes)) return null;
  return Number((bytes / 1024).toFixed(1));
}

function formatSize(bytes: number | null): string {
  if (bytes === null) return "unknown KB";
  return `${(bytes / 1024).toFixed(1)} KB`;
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let nextIdx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

function parseContentRangeTotal(header?: string): number | null {
  if (!header) return null;
  const m = header.match(/\/(\d+)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export async function runCheckAssets(
  rawUrl: string,
  opts?: { timeoutMs?: number }
): Promise<{
  text: string;
  structuredContent: CheckAssetsResult;
}> {
  const pageTimeoutMs = opts?.timeoutMs ?? 8000;
  const assetTimeoutMs = opts?.timeoutMs ?? 2500;

  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: pageTimeoutMs,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];

  if (trace.error || trace.status >= 400) {
    findings.push({
      id: "assets-fetch-error",
      severity: "critical",
      category: "assets",
      title: trace.error
        ? `Could not fetch page (${trace.error.code})`
        : `HTTP ${trace.status}`,
      detail: trace.error?.message ?? `Page returned HTTP ${trace.status}.`,
    });
    const summary = summarizeFindings(findings, { fatal: true });
    return {
      text: formatFindingsText(`Asset Check failed for ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "check_assets",
        score: 0,
        url: rawUrl,
        finalUrl: trace.finalUrl,
        totalImages: 0,
        totalScripts: 0,
        checkedCount: 0,
        totalImageKb: 0,
        totalScriptKb: 0,
        totalAssetKb: 0,
        oversizedAssets: [],
        renderBlockingFiles: [],
        missingAltFiles: [],
        missingDimensionFiles: [],
        assets: [],
        summary,
        findings,
      },
    };
  }

  const $ = cheerio.load(trace.body);
  const baseUrl = trace.finalUrl;

  interface Candidate {
    kind: "image" | "script";
    url: string;
    filename: string;
    alt?: string;
    hasDimensions?: boolean;
    renderBlocking?: boolean;
  }

  const imageCandidates: Candidate[] = [];
  const scriptCandidates: Candidate[] = [];
  const seenUrls = new Set<string>();
  const missingAltFiles: string[] = [];
  const missingDimensionFiles: string[] = [];
  let dataUriLargeCount = 0;

  $("img").each((_, el) => {
    const src = ($(el).attr("src") ?? "").trim();
    if (!src) return;
    if (src.startsWith("data:")) {
      if (src.length > 50 * 1024) dataUriLargeCount++;
      return;
    }

    let resolved: string;
    try {
      resolved = new URL(src, baseUrl).toString();
    } catch {
      return;
    }

    const filename = extractFilename(resolved);
    const alt = $(el).attr("alt");
    const hasDimensions =
      Boolean($(el).attr("width")) && Boolean($(el).attr("height"));

    if (alt === undefined || alt.trim() === "") {
      missingAltFiles.push(filename);
    }
    if (!hasDimensions) {
      missingDimensionFiles.push(filename);
    }

    if (seenUrls.has(resolved)) return;
    seenUrls.add(resolved);

    imageCandidates.push({
      kind: "image",
      url: resolved,
      filename,
      alt: alt ?? "",
      hasDimensions,
    });
  });

  $("script[src]").each((_, el) => {
    const src = ($(el).attr("src") ?? "").trim();
    if (!src || src.startsWith("data:")) return;

    let resolved: string;
    try {
      resolved = new URL(src, baseUrl).toString();
    } catch {
      return;
    }
    if (seenUrls.has(resolved)) return;
    seenUrls.add(resolved);

    const inHead = $(el).closest("head").length > 0;
    const isAsyncOrDefer =
      $(el).attr("async") !== undefined || $(el).attr("defer") !== undefined;
    const isModule = ($(el).attr("type") ?? "").toLowerCase() === "module";
    const renderBlocking = inHead && !isAsyncOrDefer && !isModule;

    scriptCandidates.push({
      kind: "script",
      url: resolved,
      filename: extractFilename(resolved),
      renderBlocking,
    });
  });

  // Fair quota: reserve slots for scripts so >25 images don't starve JS checks
  const scriptQuota = Math.min(scriptCandidates.length, RESERVED_SCRIPT_SLOTS);
  const imageQuota = Math.min(imageCandidates.length, MAX_HEAD_REQUESTS - scriptQuota);
  const remainingForScripts = Math.max(
    0,
    MAX_HEAD_REQUESTS - imageQuota - scriptQuota
  );
  const finalScriptCount = Math.min(
    scriptCandidates.length,
    scriptQuota + remainingForScripts
  );

  const toCheck: Candidate[] = [
    ...imageCandidates.slice(0, imageQuota),
    ...scriptCandidates.slice(0, finalScriptCount),
  ];

  if (missingAltFiles.length > 0) {
    findings.push({
      id: "missing-alt",
      severity: "warning",
      category: "assets",
      title: `${missingAltFiles.length} image(s) missing alt text`,
      detail: `Files: ${missingAltFiles.slice(0, 6).join(", ")}${missingAltFiles.length > 6 ? "..." : ""}`,
      fixHint: "Add descriptive alt attributes to <img> elements for accessibility and image SEO.",
    });
  }

  if (missingDimensionFiles.length > 0) {
    findings.push({
      id: "missing-dimensions",
      severity: "warning",
      category: "assets",
      title: `${missingDimensionFiles.length} image(s) missing width/height`,
      detail: `CLS risk on: ${missingDimensionFiles.slice(0, 6).join(", ")}${missingDimensionFiles.length > 6 ? "..." : ""}`,
      fixHint: "Specify width and height attributes on <img> elements to prevent layout shift.",
    });
  }

  if (dataUriLargeCount > 0) {
    findings.push({
      id: "large-data-uri",
      severity: "warning",
      category: "assets",
      title: `${dataUriLargeCount} large inline data: URI image(s) (>50 KB)`,
      detail: "Large base64 images bloat the initial HTML payload.",
      fixHint: "Serve large images as external WebP/AVIF files instead of inline data: URIs.",
    });
  }

  const assets = await runPool(toCheck, CONCURRENCY, async (item): Promise<AssetItem> => {
    const res = await fetchWithTrace(item.url, {
      method: "HEAD",
      skipBody: true,
      timeoutMs: assetTimeoutMs,
      maxRedirects: 5,
    });

    const headBlocked = res.status === 405 || res.status === 501;
    const lenHeader = res.headers["content-length"];
    let bytes: number | null =
      lenHeader && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
    let status = res.status;
    let contentType = res.headers["content-type"] ?? "";

    // Fallback for 405/501 HEAD or missing Content-Length on <400 responses
    if (headBlocked || (status > 0 && status < 400 && bytes === null)) {
      const rangeRes = await fetchWithTrace(item.url, {
        method: "GET",
        skipBody: true,
        timeoutMs: assetTimeoutMs,
        maxRedirects: 5,
        headers: { range: "bytes=0-0" },
      });
      if (rangeRes.status > 0 && rangeRes.status < 400) {
        status = rangeRes.status === 206 ? 200 : rangeRes.status;
        contentType = rangeRes.headers["content-type"] || contentType;
        const rangeTotal = parseContentRangeTotal(rangeRes.headers["content-range"]);
        if (rangeTotal !== null) {
          bytes = rangeTotal;
        } else if (
          rangeRes.headers["content-length"] &&
          /^\d+$/.test(rangeRes.headers["content-length"])
        ) {
          bytes = Number(rangeRes.headers["content-length"]);
        }
      }

      if (bytes === null && status > 0 && status < 400) {
        const getRes = await fetchWithTrace(item.url, {
          method: "GET",
          countBytesOnly: true,
          maxBodyBytes: 512 * 1024,
          timeoutMs: assetTimeoutMs,
          maxRedirects: 5,
        });
        if (getRes.status > 0 && getRes.status < 400) {
          status = getRes.status;
          contentType = getRes.headers["content-type"] || contentType;
          bytes = getRes.bodyBytes;
        }
      }
    }

    return {
      kind: item.kind,
      url: item.url,
      filename: item.filename,
      status,
      contentType,
      bytes,
      sizeKb: toKb(bytes),
      ...(headBlocked ? { headBlocked: true } : {}),
      alt: item.alt,
      hasDimensions: item.hasDimensions,
      renderBlocking: item.renderBlocking,
    };
  });

  const renderBlockingAssets = assets.filter((a) => a.renderBlocking);
  const renderBlockingFiles = renderBlockingAssets.map(
    (a) => `${a.filename} (${formatSize(a.bytes)})`
  );
  if (renderBlockingAssets.length > 0) {
    findings.push({
      id: "render-blocking-scripts",
      severity: "warning",
      category: "assets",
      title: `${renderBlockingAssets.length} render-blocking <script> in <head>`,
      detail: `Files: ${renderBlockingFiles.join(", ")}`,
      fixHint: "Add defer, async, or type=\"module\" to <head> scripts.",
    });
  }

  let brokenCount = 0;
  let largeImgCount = 0;
  let legacyImgCount = 0;
  let largeScriptCount = 0;
  const oversizedAssets: string[] = [];

  for (const a of assets) {
    if (a.status >= 400 || a.status === 0) {
      if (a.headBlocked) continue;
      brokenCount++;
      findings.push({
        id: `asset-broken-${brokenCount}`,
        severity: "critical",
        category: "assets",
        title: `Broken ${a.kind}: ${a.filename} (HTTP ${a.status})`,
        detail: a.url,
        fixHint: "Fix the broken asset URL or remove the reference.",
      });
      continue;
    }

    if (a.kind === "image" && a.bytes !== null) {
      if (a.bytes > 150 * 1024) {
        largeImgCount++;
        oversizedAssets.push(`${a.filename} (${formatSize(a.bytes)})`);
        findings.push({
          id: `large-img-${largeImgCount}`,
          severity: "warning",
          category: "assets",
          title: `Large image: ${a.filename} (${formatSize(a.bytes)})`,
          detail: a.url,
          fixHint: "Compress and convert to WebP/AVIF (<150 KB).",
        });
      }
      const isLegacy = /image\/(png|jpeg|jpg|bmp)/i.test(a.contentType);
      if (isLegacy && a.bytes > 30 * 1024) {
        legacyImgCount++;
        findings.push({
          id: `legacy-img-${legacyImgCount}`,
          severity: "warning",
          category: "assets",
          title: `Legacy image format: ${a.filename} (${formatSize(a.bytes)})`,
          detail: `${a.contentType} -> ${a.url}`,
          fixHint: "Convert PNG/JPEG assets to WebP or AVIF for smaller payloads.",
        });
      }
    }

    if (a.kind === "script" && a.bytes !== null && a.bytes > 250 * 1024) {
      largeScriptCount++;
      oversizedAssets.push(`${a.filename} (${formatSize(a.bytes)})`);
      findings.push({
        id: `large-script-${largeScriptCount}`,
        severity: "warning",
        category: "assets",
        title: `Large JS bundle: ${a.filename} (${formatSize(a.bytes)})`,
        detail: a.url,
        fixHint: "Split bundles (code-splitting / dynamic import) and remove unused dependencies.",
      });
    }
  }

  if (findings.length === 0) {
    findings.push({
      id: "assets-ok",
      severity: "pass",
      category: "assets",
      title: `All ${assets.length} checked assets are healthy`,
      detail: "No broken assets, oversized images, or render-blocking scripts detected.",
    });
  }

  const totalImageKb = Number(
    assets
      .filter((a) => a.kind === "image" && a.bytes !== null)
      .reduce((sum, a) => sum + (a.bytes ?? 0) / 1024, 0)
      .toFixed(1)
  );
  const totalScriptKb = Number(
    assets
      .filter((a) => a.kind === "script" && a.bytes !== null)
      .reduce((sum, a) => sum + (a.bytes ?? 0) / 1024, 0)
      .toFixed(1)
  );
  const totalAssetKb = Number((totalImageKb + totalScriptKb).toFixed(1));

  const score = clampScore(
    100 -
      brokenCount * 20 -
      largeImgCount * 8 -
      largeScriptCount * 10 -
      legacyImgCount * 4 -
      renderBlockingAssets.length * 7 -
      Math.min(15, missingAltFiles.length * 3) -
      Math.min(15, missingDimensionFiles.length * 3) -
      dataUriLargeCount * 6
  );

  const summary = summarizeFindings(findings);
  summary.score = score;

  return {
    text: formatFindingsText(
      `Assets & Performance: ${trace.finalUrl} (${imageCandidates.length} images, ${scriptCandidates.length} scripts, ${totalAssetKb} KB total, Score: ${score}/100)`,
      findings,
      summary
    ),
    structuredContent: {
      tool: "check_assets",
      score,
      url: rawUrl,
      finalUrl: trace.finalUrl,
      totalImages: imageCandidates.length,
      totalScripts: scriptCandidates.length,
      checkedCount: assets.length,
      totalImageKb,
      totalScriptKb,
      totalAssetKb,
      oversizedAssets,
      renderBlockingFiles,
      missingAltFiles,
      missingDimensionFiles,
      assets,
      summary,
      findings,
    },
  };
}
