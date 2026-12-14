import * as cheerio from "cheerio";
import { fetchWithTrace } from "../lib/http.js";
import {
  Finding,
  SummaryCounts,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface ScanPageResult {
  tool: "scan_page";
  mode?: "empty";
  score: number;
  url: string;
  finalUrl: string;
  status: number;
  ttfbMs: number;
  redirectChain: Array<{ url: string; status: number; location?: string }>;
  meta: {
    title: string;
    description: string;
    canonical: string;
    robots: string;
    xRobotsTag: string;
    viewport: string;
    h1Count: number;
    h1Texts: string[];
    lang: string;
    og: Record<string, string>;
    jsonLdCount: number;
  };
  ssr: {
    wordCount: number;
    htmlBytes: number;
    textToHtmlRatio: number;
    emptySpaRoots: string[];
    suspectedClientOnlySpa: boolean;
  };
  summary: SummaryCounts;
  findings: Finding[];
}

const SPA_ROOT_SELECTORS = [
  "#root",
  "#__next",
  "#__nuxt",
  "#app",
  "#svelte",
  "[data-reactroot]",
];

export async function runScanPage(
  rawUrl?: string,
  opts?: { timeoutMs?: number }
): Promise<{
  text: string;
  structuredContent: ScanPageResult;
}> {
  if (!rawUrl || !rawUrl.trim()) {
    const emptyResult: ScanPageResult = {
      tool: "scan_page",
      mode: "empty",
      score: 0,
      url: "",
      finalUrl: "",
      status: 0,
      ttfbMs: 0,
      redirectChain: [],
      meta: {
        title: "",
        description: "",
        canonical: "",
        robots: "",
        xRobotsTag: "",
        viewport: "",
        h1Count: 0,
        h1Texts: [],
        lang: "",
        og: {},
        jsonLdCount: 0,
      },
      ssr: {
        wordCount: 0,
        htmlBytes: 0,
        textToHtmlRatio: 0,
        emptySpaRoots: [],
        suspectedClientOnlySpa: false,
      },
      summary: { critical: 0, warning: 0, pass: 0, score: 0 },
      findings: [],
    };
    return {
      text: "Crawl Lens is ready. Provide a URL (e.g. http://localhost:3000 or https://example.com) to scan.",
      structuredContent: emptyResult,
    };
  }

  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: opts?.timeoutMs ?? 8000,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];

  if (trace.error) {
    findings.push({
      id: "http-error",
      severity: "critical",
      category: "overview",
      title: `Connection error (${trace.error.code})`,
      detail: trace.error.message,
      fixHint: `Verify that ${trace.finalUrl} is reachable and responds without TLS or timeout errors.`,
    });
    const summary = summarizeFindings(findings, { fatal: true });
    const structuredContent: ScanPageResult = {
      tool: "scan_page",
      score: summary.score,
      url: rawUrl,
      finalUrl: trace.finalUrl,
      status: trace.status,
      ttfbMs: trace.ttfbMs,
      redirectChain: trace.redirectChain,
      meta: {
        title: "",
        description: "",
        canonical: "",
        robots: "",
        xRobotsTag: "",
        viewport: "",
        h1Count: 0,
        h1Texts: [],
        lang: "",
        og: {},
        jsonLdCount: 0,
      },
      ssr: {
        wordCount: 0,
        htmlBytes: 0,
        textToHtmlRatio: 0,
        emptySpaRoots: [],
        suspectedClientOnlySpa: false,
      },
      summary,
      findings,
    };
    return {
      text: formatFindingsText(`Scan failed for ${rawUrl}`, findings, summary),
      structuredContent,
    };
  }

  const isFatalHttp = trace.status >= 400 || trace.status === 0;
  if (isFatalHttp) {
    findings.push({
      id: "http-status",
      severity: "critical",
      category: "overview",
      title: `HTTP status ${trace.status}`,
      detail: `The page returned HTTP ${trace.status} (${trace.finalUrl}).`,
      fixHint: "Ensure the route returns HTTP 200 for search engines and AI crawlers.",
    });
  } else {
    findings.push({
      id: "http-status",
      severity: "pass",
      category: "overview",
      title: `HTTP status ${trace.status}`,
      detail: `Page reachable at ${trace.finalUrl}.`,
    });
  }

  if (trace.redirectChain.length >= 2) {
    findings.push({
      id: "redirect-chain",
      severity: "warning",
      category: "overview",
      title: `Long redirect chain (${trace.redirectChain.length} hops)`,
      detail: trace.redirectChain.map((r) => `${r.status} ${r.url}`).join(" -> "),
      fixHint: "Shorten the redirect chain to at most 1 direct 301/308 redirect.",
    });
  }

  if (trace.ttfbMs > 1500) {
    findings.push({
      id: "ttfb",
      severity: "critical",
      category: "overview",
      title: `Slow TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte exceeds 1500 ms.",
      fixHint: "Optimize server-side rendering, database queries, or add HTTP caching.",
    });
  } else if (trace.ttfbMs > 800) {
    findings.push({
      id: "ttfb",
      severity: "warning",
      category: "overview",
      title: `Moderate TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte is between 800 ms and 1500 ms.",
      fixHint: "Consider caching or streaming SSR to get under 800 ms.",
    });
  } else {
    findings.push({
      id: "ttfb",
      severity: "pass",
      category: "overview",
      title: `Fast TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte is under 800 ms.",
    });
  }

  const contentType = trace.headers["content-type"] ?? "";
  const isHtml = !contentType || /text\/html|application\/xhtml\+xml/i.test(contentType);

  if (!isHtml) {
    findings.push({
      id: "non-html-content",
      severity: "warning",
      category: "overview",
      title: "Non-HTML Content-Type",
      detail: `Expected HTML but received "${contentType}". DOM and SSR checks were skipped.`,
      fixHint: "Verify you are scanning an HTML page URL rather than a JSON, PDF, or binary endpoint.",
    });
    const summary = summarizeFindings(findings, { fatal: isFatalHttp });
    const structuredContent: ScanPageResult = {
      tool: "scan_page",
      score: summary.score,
      url: rawUrl,
      finalUrl: trace.finalUrl,
      status: trace.status,
      ttfbMs: trace.ttfbMs,
      redirectChain: trace.redirectChain,
      meta: {
        title: "",
        description: "",
        canonical: "",
        robots: trace.headers["x-robots-tag"] ?? "",
        xRobotsTag: trace.headers["x-robots-tag"] ?? "",
        viewport: "",
        h1Count: 0,
        h1Texts: [],
        lang: "",
        og: {},
        jsonLdCount: 0,
      },
      ssr: {
        wordCount: 0,
        htmlBytes: trace.bodyBytes,
        textToHtmlRatio: 0,
        emptySpaRoots: [],
        suspectedClientOnlySpa: false,
      },
      summary,
      findings,
    };
    return {
      text: formatFindingsText(`SEO & SSR Scan: ${trace.finalUrl}`, findings, summary),
      structuredContent,
    };
  }

  const $ = cheerio.load(trace.body);
  const title = $("title").first().text().trim();
  const description = (
    $('meta[name="description" i]').attr("content") ?? ""
  ).trim();
  const viewport = (
    $('meta[name="viewport" i]').attr("content") ?? ""
  ).trim();

  // Case-insensitive robots / googlebot meta tags
  const robotsContents = $("meta[name]")
    .filter((_, el) => {
      const n = ($(el).attr("name") ?? "").trim().toLowerCase();
      return n === "robots" || n === "googlebot";
    })
    .map((_, el) => ($(el).attr("content") ?? "").trim())
    .get()
    .filter(Boolean);
  const robots = robotsContents.join(", ");
  const xRobotsTag = (trace.headers["x-robots-tag"] ?? "").trim();
  const lang = ($("html").attr("lang") ?? "").trim();

  const h1Texts = $("h1")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((t) => t.length > 0);
  const h1Count = h1Texts.length;

  const og: Record<string, string> = {};
  for (const prop of ["og:title", "og:description", "og:image", "og:url"]) {
    const val = ($(`meta[property="${prop}"]`).attr("content") ?? "").trim();
    if (val) og[prop] = val;
  }

  const jsonLdCount = $('script[type]')
    .filter((_, el) => ($(el).attr("type") ?? "").toLowerCase().includes("application/ld+json"))
    .length;

  // Title check
  if (!title) {
    findings.push({
      id: "missing-title",
      severity: "critical",
      category: "overview",
      title: "Missing <title>",
      detail: "No <title> tag was found in the raw HTML.",
      fixHint: "Add a unique, descriptive <title> (30-60 chars) inside <head>.",
    });
  } else if (title.length < 15 || title.length > 65) {
    findings.push({
      id: "title-length",
      severity: "warning",
      category: "overview",
      title: `Suboptimal <title> length (${title.length} chars)`,
      detail: `"${title}"`,
      fixHint: "Aim for a <title> between 30 and 60 characters.",
    });
  } else {
    findings.push({
      id: "title-ok",
      severity: "pass",
      category: "overview",
      title: `<title> present (${title.length} chars)`,
      detail: `"${title}"`,
    });
  }

  // Meta description check
  if (!description) {
    findings.push({
      id: "missing-description",
      severity: "warning",
      category: "overview",
      title: "Missing meta description",
      detail: "No <meta name=\"description\"> found.",
      fixHint: "Add a compelling meta description of 120-155 characters.",
    });
  } else if (description.length < 50 || description.length > 165) {
    findings.push({
      id: "description-length",
      severity: "warning",
      category: "overview",
      title: `Meta description length (${description.length} chars)`,
      detail: `"${description.slice(0, 120)}${description.length > 120 ? "..." : ""}"`,
      fixHint: "Keep meta descriptions between 50 and 160 characters.",
    });
  } else {
    findings.push({
      id: "description-ok",
      severity: "pass",
      category: "overview",
      title: `Meta description present (${description.length} chars)`,
      detail: `"${description.slice(0, 120)}${description.length > 120 ? "..." : ""}"`,
    });
  }

  // Viewport check
  if (!viewport) {
    findings.push({
      id: "missing-viewport",
      severity: "warning",
      category: "overview",
      title: "Missing <meta name=\"viewport\">",
      detail: "No viewport meta tag found in <head>.",
      fixHint: "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"> for mobile indexing.",
    });
  }

  // Noindex check (robots meta or X-Robots-Tag, including "none" = noindex + nofollow)
  const combinedRobots = `${robots} ${xRobotsTag}`.toLowerCase();
  const hasNoindex = /\b(noindex|none)\b/.test(combinedRobots);
  if (hasNoindex) {
    findings.push({
      id: "noindex-active",
      severity: "critical",
      category: "overview",
      title: "noindex / none directive active",
      detail: `Page is blocked from indexing (meta robots: "${robots || "-"}" | X-Robots-Tag: "${xRobotsTag || "-"}").`,
      fixHint: "Remove noindex/none if this page should appear in search results and AI answers.",
    });
  }

  // Canonical check
  const canonicalEls = $('link[rel="canonical" i]');
  const canonical = (canonicalEls.first().attr("href") ?? "").trim();
  if (canonicalEls.length === 0 || !canonical) {
    findings.push({
      id: "missing-canonical",
      severity: "warning",
      category: "overview",
      title: "Missing canonical URL",
      detail: "No <link rel=\"canonical\"> found.",
      fixHint: `Add <link rel="canonical" href="${trace.finalUrl}"> inside <head>.`,
    });
  } else if (canonicalEls.length > 1) {
    findings.push({
      id: "canonical-duplicate",
      severity: "warning",
      category: "overview",
      title: `Duplicate canonical tags (${canonicalEls.length})`,
      detail: `Found ${canonicalEls.length} <link rel="canonical"> tags; search engines may ignore all of them.`,
      fixHint: "Keep exactly one <link rel=\"canonical\"> inside <head>.",
    });
  } else if ($('head link[rel="canonical" i]').length === 0) {
    findings.push({
      id: "canonical-outside-head",
      severity: "warning",
      category: "overview",
      title: "Canonical tag outside <head>",
      detail: `<link rel="canonical" href="${canonical}"> was found outside <head>.`,
      fixHint: "Move <link rel=\"canonical\"> into <head>.",
    });
  } else {
    let isAbsoluteValid = false;
    try {
      const parsedCanon = new URL(canonical);
      isAbsoluteValid = parsedCanon.protocol === "http:" || parsedCanon.protocol === "https:";
    } catch {
      isAbsoluteValid = false;
    }

    if (!isAbsoluteValid) {
      findings.push({
        id: "canonical-relative",
        severity: "warning",
        category: "overview",
        title: "Relative or invalid canonical URL",
        detail: `Canonical "${canonical}" is not an absolute http(s) URL.`,
        fixHint: `Use an absolute canonical URL such as "${trace.finalUrl}".`,
      });
    } else if (canonical.replace(/\/$/, "") !== trace.finalUrl.replace(/\/$/, "")) {
      findings.push({
        id: "canonical-mismatch",
        severity: "warning",
        category: "overview",
        title: "Canonical URL differs from final URL",
        detail: `Canonical "${canonical}" != final URL "${trace.finalUrl}".`,
        fixHint: "Verify this is intentional; otherwise point canonical to the final URL.",
      });
    } else {
      findings.push({
        id: "canonical-ok",
        severity: "pass",
        category: "overview",
        title: "Canonical URL valid",
        detail: canonical,
      });
    }
  }

  // H1 check (non-empty h1Texts)
  if (h1Texts.length === 0) {
    const rawH1Count = $("h1").length;
    findings.push({
      id: "missing-h1",
      severity: "critical",
      category: "overview",
      title: rawH1Count > 0 ? "Empty <h1> tag" : "Missing <h1>",
      detail:
        rawH1Count > 0
          ? `Found ${rawH1Count} <h1> tag(s) in raw HTML, but all are empty.`
          : "No <h1> heading found in the raw HTML.",
      fixHint: "Add a single, visible <h1> with the main page heading in the SSR HTML.",
    });
  } else if (h1Texts.length > 1) {
    findings.push({
      id: "multiple-h1",
      severity: "warning",
      category: "overview",
      title: `Multiple <h1> tags (${h1Texts.length})`,
      detail: h1Texts.slice(0, 3).join(" | "),
      fixHint: "Use a single <h1> per page for clear document hierarchy.",
    });
  } else {
    findings.push({
      id: "h1-ok",
      severity: "pass",
      category: "overview",
      title: "<h1> present",
      detail: `"${h1Texts[0]}"`,
    });
  }

  // Lang attribute
  if (!lang) {
    findings.push({
      id: "missing-lang",
      severity: "warning",
      category: "overview",
      title: "Missing lang attribute on <html>",
      detail: "<html lang=\"...\"> is not set.",
      fixHint: "Add lang=\"en\" or lang=\"nl\" to the <html> element.",
    });
  }

  // SSR / SPA hydration check on script/style/svg-stripped clone
  const $clone = cheerio.load(trace.body);
  $clone("script, style, noscript, svg").remove();
  const visibleText = $clone("body").text().replace(/\s+/g, " ").trim();
  const wordCount = visibleText ? visibleText.split(" ").length : 0;
  const htmlBytes = trace.bodyBytes;
  const textToHtmlRatio = htmlBytes > 0 ? Number((visibleText.length / htmlBytes).toFixed(3)) : 0;

  const emptySpaRoots: string[] = [];
  for (const sel of SPA_ROOT_SELECTORS) {
    const el = $clone(sel);
    if (el.length > 0 && el.text().trim().length < 20) {
      emptySpaRoots.push(sel);
    }
  }

  // Only flag suspectedClientOnlySpa when there is no real SSR body copy (< 100 words)
  const suspectedClientOnlySpa = emptySpaRoots.length > 0 && wordCount < 100;
  if (suspectedClientOnlySpa) {
    findings.push({
      id: "ssr-spa-warning",
      severity: "critical",
      category: "overview",
      title: "Possible client-only SPA shell (broken SSR)",
      detail: `Only ${wordCount} visible words in raw HTML and empty mount(s): ${emptySpaRoots.join(", ")}.`,
      fixHint: "Enable Server-Side Rendering (SSR) or Static Site Generation (SSG) so crawlers receive rendered content.",
    });
  } else if (wordCount < 100) {
    findings.push({
      id: "ssr-thin-content",
      severity: "warning",
      category: "overview",
      title: `Thin SSR content (${wordCount} words)`,
      detail: `Raw HTML contains ${wordCount} visible words (ratio ${(textToHtmlRatio * 100).toFixed(1)}%).`,
      fixHint: "Render meaningful copy server-side for stronger SEO and AI-citation visibility.",
    });
  } else {
    findings.push({
      id: "ssr-ok",
      severity: "pass",
      category: "overview",
      title: `SSR content rendered (${wordCount} words)`,
      detail: `Text-to-HTML ratio ${(textToHtmlRatio * 100).toFixed(1)}%.`,
    });
  }

  const cap = isFatalHttp ? 0 : hasNoindex || suspectedClientOnlySpa ? 25 : undefined;
  const summary = summarizeFindings(findings, {
    fatal: isFatalHttp,
    cap,
  });

  const structuredContent: ScanPageResult = {
    tool: "scan_page",
    score: summary.score,
    url: rawUrl,
    finalUrl: trace.finalUrl,
    status: trace.status,
    ttfbMs: trace.ttfbMs,
    redirectChain: trace.redirectChain,
    meta: {
      title,
      description,
      canonical,
      robots,
      xRobotsTag,
      viewport,
      h1Count,
      h1Texts,
      lang,
      og,
      jsonLdCount,
    },
    ssr: {
      wordCount,
      htmlBytes,
      textToHtmlRatio,
      emptySpaRoots,
      suspectedClientOnlySpa,
    },
    summary,
    findings,
  };

  return {
    text: formatFindingsText(`SEO & SSR Scan: ${trace.finalUrl}`, findings, summary),
    structuredContent,
  };
}
