import * as cheerio from "cheerio";
import { fetchWithTrace } from "../lib/http.js";
import {
  Finding,
  SummaryCounts,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface AssetItem {
  kind: "image" | "script";
  url: string;
  status: number;
  contentType: string;
  bytes: number | null;
  headBlocked: boolean;
  alt?: string;
  hasDimensions?: boolean;
  renderBlocking?: boolean;
}

export interface CheckAssetsResult {
  tool: "check_assets";
  url: string;
  finalUrl: string;
  totalImages: number;
  totalScripts: number;
  checkedCount: number;
  assets: AssetItem[];
  summary: SummaryCounts;
  findings: Finding[];
}

const MAX_HEAD_REQUESTS = 25;
const IMAGE_SIZE_LIMIT_BYTES = 150 * 1024;
const SCRIPT_SIZE_LIMIT_BYTES = 250 * 1024;

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}

export async function runCheckAssets(rawUrl: string): Promise<{
  text: string;
  structuredContent: CheckAssetsResult;
}> {
  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: 8000,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];
  if (trace.error) {
    findings.push({
      id: "assets-fetch-error",
      severity: "critical",
      category: "assets",
      title: `Kan pagina niet ophalen (${trace.error.code})`,
      detail: trace.error.message,
    });
    const summary = summarizeFindings(findings);
    return {
      text: formatFindingsText(`Asset-check mislukt voor ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "check_assets",
        url: rawUrl,
        finalUrl: trace.finalUrl,
        totalImages: 0,
        totalScripts: 0,
        checkedCount: 0,
        assets: [],
        summary,
        findings,
      },
    };
  }

  const $ = cheerio.load(trace.body);
  const baseUrl = trace.finalUrl;

  const imgEls = $("img").toArray();
  const scriptEls = $("script[src]").toArray();

  let missingAltCount = 0;
  let missingDimCount = 0;
  let renderBlockingScripts = 0;

  interface PendingAsset {
    kind: "image" | "script";
    url: string;
    alt?: string;
    hasDimensions?: boolean;
    renderBlocking?: boolean;
  }

  const pendingMap = new Map<string, PendingAsset>();

  for (const el of imgEls) {
    const $el = $(el);
    const src = ($el.attr("src") ?? "").trim();
    const alt = $el.attr("alt");
    const hasWidth = Boolean($el.attr("width"));
    const hasHeight = Boolean($el.attr("height"));
    const hasDimensions = hasWidth && hasHeight;

    if (alt === undefined || alt.trim() === "") {
      missingAltCount++;
    }
    if (!hasDimensions) {
      missingDimCount++;
    }

    if (!src) continue;
    if (src.startsWith("data:")) {
      const approxBytes = Math.round((src.length * 3) / 4);
      if (approxBytes > 50 * 1024) {
        findings.push({
          id: `inline-data-img-${pendingMap.size}`,
          severity: "warning",
          category: "assets",
          title: `Grote inline data-URI afbeelding (~${Math.round(approxBytes / 1024)} KB)`,
          detail: "Inline base64-afbeeldingen vergroten de initiële HTML.",
          fixHint: "Verplaats grote inline afbeeldingen naar statische WebP/AVIF-bestanden.",
        });
      }
      continue;
    }

    try {
      const resolved = new URL(src, baseUrl).toString();
      if (!pendingMap.has(resolved) && pendingMap.size < MAX_HEAD_REQUESTS) {
        pendingMap.set(resolved, {
          kind: "image",
          url: resolved,
          alt: alt ?? "",
          hasDimensions,
        });
      }
    } catch {
      // ignore invalid src URL
    }
  }

  for (const el of scriptEls) {
    const $el = $(el);
    const src = ($el.attr("src") ?? "").trim();
    if (!src) continue;

    const inHead = $el.closest("head").length > 0;
    const isAsync = $el.attr("async") !== undefined;
    const isDefer = $el.attr("defer") !== undefined;
    const isModule = ($el.attr("type") ?? "").toLowerCase() === "module";
    const renderBlocking = inHead && !isAsync && !isDefer && !isModule;

    if (renderBlocking) {
      renderBlockingScripts++;
    }

    try {
      const resolved = new URL(src, baseUrl).toString();
      if (!pendingMap.has(resolved) && pendingMap.size < MAX_HEAD_REQUESTS) {
        pendingMap.set(resolved, {
          kind: "script",
          url: resolved,
          renderBlocking,
        });
      }
    } catch {
      // ignore invalid src URL
    }
  }

  if (missingAltCount > 0) {
    findings.push({
      id: "missing-alt",
      severity: "critical",
      category: "assets",
      title: `${missingAltCount} afbeelding(en) zonder alt-tekst`,
      detail: "Ontbrekende alt-attributen schaden toegankelijkheid en beeld-SEO.",
      fixHint: 'Voeg een beschrijvend alt="..." attribuut toe aan elke <img>-tag (of alt="" voor puur decoratieve iconen).',
    });
  } else if (imgEls.length > 0) {
    findings.push({
      id: "alt-ok",
      severity: "pass",
      category: "assets",
      title: "Alle afbeeldingen hebben alt-tekst",
      detail: `${imgEls.length} <img>-tag(s) gecontroleerd.`,
    });
  }

  if (missingDimCount > 0) {
    findings.push({
      id: "missing-dimensions",
      severity: "warning",
      category: "assets",
      title: `${missingDimCount} afbeelding(en) zonder width/height`,
      detail: "Kan Cumulative Layout Shift (CLS) veroorzaken tijdens het laden.",
      fixHint: "Voeg expliciete width en height attributen toe aan <img>-tags.",
    });
  }

  if (renderBlockingScripts > 0) {
    findings.push({
      id: "render-blocking-scripts",
      severity: "warning",
      category: "assets",
      title: `${renderBlockingScripts} render-blocking script(s) in <head>`,
      detail: "Scripts zonder defer, async of type='module' vertragen First Contentful Paint.",
      fixHint: "Voeg defer of async toe aan externe <script>-tags in <head>.",
    });
  }

  const pendingList = Array.from(pendingMap.values());
  const assets = await runPool(pendingList, 6, async (item): Promise<AssetItem> => {
    const head = await fetchWithTrace(item.url, {
      method: "HEAD",
      timeoutMs: 2500,
      skipBody: true,
    });

    const headBlocked = head.status === 405 || head.status === 501;
    const lenHeader = head.headers["content-length"];
    const bytes = lenHeader && /^\d+$/.test(lenHeader) ? Number(lenHeader) : null;
    const contentType = (head.headers["content-type"] ?? "").split(";")[0].trim();

    if (head.error) {
      findings.push({
        id: `asset-err-${item.url}`,
        severity: "warning",
        category: "assets",
        title: `Asset check timeout/fout (${head.error.code})`,
        detail: item.url,
      });
    } else if (!headBlocked && head.status >= 400) {
      findings.push({
        id: `asset-broken-${item.url}`,
        severity: "critical",
        category: "assets",
        title: `Kapotte asset (HTTP ${head.status})`,
        detail: item.url,
        fixHint: `Herstel of verwijder de verwijzing naar ${item.url}.`,
      });
    } else if (item.kind === "image") {
      if (bytes !== null && bytes > IMAGE_SIZE_LIMIT_BYTES) {
        findings.push({
          id: `large-img-${item.url}`,
          severity: "critical",
          category: "assets",
          title: `Grote afbeelding (${Math.round(bytes / 1024)} KB > 150 KB)`,
          detail: item.url,
          fixHint: `Comprimeer ${item.url} en converteer naar WebP of AVIF.`,
        });
      }

      const lowerUrl = item.url.toLowerCase();
      const isLegacyFormat =
        contentType === "image/png" ||
        contentType === "image/jpeg" ||
        contentType === "image/bmp" ||
        /\.(png|jpe?g|bmp)(\?|$)/i.test(lowerUrl);

      if (isLegacyFormat && (bytes === null || bytes > 30 * 1024)) {
        findings.push({
          id: `legacy-img-${item.url}`,
          severity: "warning",
          category: "assets",
          title: "Ongecomprimeerd/legacy afbeeldingsformaat (PNG/JPG)",
          detail: `${item.url}${bytes ? ` (${Math.round(bytes / 1024)} KB)` : ""}`,
          fixHint: "Converteer naar WebP of AVIF voor 30-70% kleinere bestandsgrootte.",
        });
      }
    } else if (item.kind === "script" && bytes !== null && bytes > SCRIPT_SIZE_LIMIT_BYTES) {
      findings.push({
        id: `large-script-${item.url}`,
        severity: "warning",
        category: "assets",
        title: `Groot extern script (${Math.round(bytes / 1024)} KB)`,
        detail: item.url,
        fixHint: "Splits grote JS-bundels op (code-splitting) of laad ze lazy.",
      });
    }

    return {
      kind: item.kind,
      url: item.url,
      status: head.status,
      contentType,
      bytes,
      headBlocked,
      alt: item.alt,
      hasDimensions: item.hasDimensions,
      renderBlocking: item.renderBlocking,
    };
  });

  if (findings.length === 0) {
    findings.push({
      id: "assets-none",
      severity: "pass",
      category: "assets",
      title: "Geen asset-problemen gevonden",
      detail: `${imgEls.length} afbeelding(en) en ${scriptEls.length} script(s) gecontroleerd.`,
    });
  }

  const summary = summarizeFindings(findings);
  const structuredContent: CheckAssetsResult = {
    tool: "check_assets",
    url: rawUrl,
    finalUrl: trace.finalUrl,
    totalImages: imgEls.length,
    totalScripts: scriptEls.length,
    checkedCount: assets.length,
    assets,
    summary,
    findings,
  };

  return {
    text: formatFindingsText(
      `Asset-check voor ${trace.finalUrl} (${imgEls.length} img, ${scriptEls.length} script)`,
      findings,
      summary
    ),
    structuredContent,
  };
}
