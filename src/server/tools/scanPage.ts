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
  "#app",
  "#svelte",
  "[data-reactroot]",
];

export async function runScanPage(rawUrl?: string): Promise<{
  text: string;
  structuredContent: ScanPageResult;
}> {
  if (!rawUrl || !rawUrl.trim()) {
    const emptyResult: ScanPageResult = {
      tool: "scan_page",
      mode: "empty",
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
      summary: { critical: 0, warning: 0, pass: 0 },
      findings: [],
    };
    return {
      text: "Crawl Lens is klaar. Geef een URL op (bijv. http://localhost:3000 of https://example.com) om te scannen.",
      structuredContent: emptyResult,
    };
  }

  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: 8000,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];

  if (trace.error) {
    findings.push({
      id: "http-error",
      severity: "critical",
      category: "overview",
      title: `Verbindingsfout (${trace.error.code})`,
      detail: trace.error.message,
      fixHint: `Controleer of ${trace.finalUrl} bereikbaar is en zonder TLS- of timeout-fouten reageert.`,
    });
    const summary = summarizeFindings(findings);
    const structuredContent: ScanPageResult = {
      tool: "scan_page",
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
      text: formatFindingsText(`Scan mislukt voor ${rawUrl}`, findings, summary),
      structuredContent,
    };
  }

  // HTTP status
  if (trace.status >= 400 || trace.status === 0) {
    findings.push({
      id: "http-status",
      severity: "critical",
      category: "overview",
      title: `HTTP-status ${trace.status}`,
      detail: `De pagina gaf status ${trace.status} terug (${trace.finalUrl}).`,
      fixHint: "Zorg dat de route HTTP 200 teruggeeft voor zoekmachines en AI-crawlers.",
    });
  } else {
    findings.push({
      id: "http-status",
      severity: "pass",
      category: "overview",
      title: `HTTP-status ${trace.status}`,
      detail: `Pagina bereikbaar op ${trace.finalUrl}.`,
    });
  }

  // Redirect chain
  if (trace.redirectChain.length >= 2) {
    findings.push({
      id: "redirect-chain",
      severity: "warning",
      category: "overview",
      title: `Lange redirect-keten (${trace.redirectChain.length} hops)`,
      detail: trace.redirectChain.map((r) => `${r.status} ${r.url}`).join(" -> "),
      fixHint: "Verkort de redirect-keten naar maximaal 1 directe 301/308 redirect.",
    });
  }

  // TTFB
  if (trace.ttfbMs > 1500) {
    findings.push({
      id: "ttfb",
      severity: "critical",
      category: "overview",
      title: `Trage TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte is hoger dan 1500 ms.",
      fixHint: "Optimaliseer server-side rendering, database-queries of voeg HTTP-caching toe.",
    });
  } else if (trace.ttfbMs > 800) {
    findings.push({
      id: "ttfb",
      severity: "warning",
      category: "overview",
      title: `Matige TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte ligt tussen 800 ms en 1500 ms.",
      fixHint: "Overweeg caching of streaming SSR om onder 800 ms te komen.",
    });
  } else {
    findings.push({
      id: "ttfb",
      severity: "pass",
      category: "overview",
      title: `Snelle TTFB (${trace.ttfbMs} ms)`,
      detail: "Time To First Byte is onder 800 ms.",
    });
  }

  const $ = cheerio.load(trace.body);
  const title = $("title").first().text().trim();
  const description = ($('meta[name="description"]').attr("content") ?? "").trim();
  const canonical = ($('link[rel="canonical"]').attr("href") ?? "").trim();
  const robots = ($('meta[name="robots"]').attr("content") ?? "").trim();
  const xRobotsTag = (trace.headers["x-robots-tag"] ?? "").trim();
  const lang = ($("html").attr("lang") ?? "").trim();

  const h1Texts = $("h1")
    .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
    .get()
    .filter((t) => t.length > 0);
  const h1Count = $("h1").length;

  const og: Record<string, string> = {};
  for (const prop of ["og:title", "og:description", "og:image", "og:url"]) {
    const val = ($(`meta[property="${prop}"]`).attr("content") ?? "").trim();
    if (val) og[prop] = val;
  }

  const jsonLdCount = $('script[type="application/ld+json"]').length;

  // Title check
  if (!title) {
    findings.push({
      id: "missing-title",
      severity: "critical",
      category: "overview",
      title: "Ontbrekende <title>",
      detail: "Er is geen <title>-tag gevonden in de ruwe HTML.",
      fixHint: "Voeg een unieke, beschrijvende <title> (30-60 tekens) toe in <head>.",
    });
  } else if (title.length < 15 || title.length > 65) {
    findings.push({
      id: "title-length",
      severity: "warning",
      category: "overview",
      title: `Suboptimale <title>-lengte (${title.length} tekens)`,
      detail: `"${title}"`,
      fixHint: "Houd de <title> bij voorkeur tussen 15 en 65 tekens.",
    });
  } else {
    findings.push({
      id: "title-ok",
      severity: "pass",
      category: "overview",
      title: `<title> aanwezig (${title.length} tekens)`,
      detail: `"${title}"`,
    });
  }

  // Meta description
  if (!description) {
    findings.push({
      id: "missing-description",
      severity: "warning",
      category: "overview",
      title: "Ontbrekende meta description",
      detail: 'Geen <meta name="description"> gevonden.',
      fixHint: 'Voeg <meta name="description" content="..."> (120-155 tekens) toe in <head>.',
    });
  } else if (description.length > 160) {
    findings.push({
      id: "description-long",
      severity: "warning",
      category: "overview",
      title: `Lange meta description (${description.length} tekens)`,
      detail: "Wordt mogelijk afgekapt in zoekresultaten (> 160 tekens).",
      fixHint: "Cort de meta description in tot maximaal 155-160 tekens.",
    });
  } else {
    findings.push({
      id: "description-ok",
      severity: "pass",
      category: "overview",
      title: `Meta description aanwezig (${description.length} tekens)`,
      detail: description,
    });
  }

  // Canonical
  if (!canonical) {
    findings.push({
      id: "missing-canonical",
      severity: "warning",
      category: "overview",
      title: "Ontbrekende canonical URL",
      detail: 'Geen <link rel="canonical"> gevonden.',
      fixHint: 'Voeg <link rel="canonical" href="..."> toe om duplicate content te voorkomen.',
    });
  } else {
    findings.push({
      id: "canonical-ok",
      severity: "pass",
      category: "overview",
      title: "Canonical URL aanwezig",
      detail: canonical,
    });
  }

  // Robots / X-Robots-Tag
  const combinedRobots = `${robots} ${xRobotsTag}`.toLowerCase();
  if (combinedRobots.includes("noindex")) {
    findings.push({
      id: "noindex-active",
      severity: "critical",
      category: "overview",
      title: "noindex actief",
      detail: `Robots-instructie blokkeert indexatie (${robots || xRobotsTag}).`,
      fixHint: "Verwijder 'noindex' uit <meta name=\"robots\"> en X-Robots-Tag voordat je live gaat.",
    });
  } else if (combinedRobots.includes("nofollow")) {
    findings.push({
      id: "nofollow-active",
      severity: "warning",
      category: "overview",
      title: "nofollow actief",
      detail: `Robots-instructie bevat nofollow (${robots || xRobotsTag}).`,
      fixHint: "Controleer of nofollow op deze pagina bedoeld is.",
    });
  } else {
    findings.push({
      id: "indexable",
      severity: "pass",
      category: "overview",
      title: "Pagina indexeerbaar",
      detail: "Geen noindex gevonden in HTML of X-Robots-Tag.",
    });
  }

  // H1 check
  if (h1Count === 0) {
    findings.push({
      id: "missing-h1",
      severity: "critical",
      category: "overview",
      title: "Ontbrekende <h1>",
      detail: "Er is geen <h1>-kop gevonden in de ruwe HTML.",
      fixHint: "Voeg precies één duidelijke <h1>-kop toe met het hoofdonderwerp van de pagina.",
    });
  } else if (h1Count > 1) {
    findings.push({
      id: "multiple-h1",
      severity: "warning",
      category: "overview",
      title: `Meerdere <h1>-koppen (${h1Count})`,
      detail: h1Texts.slice(0, 3).join(" | "),
      fixHint: "Gebruik idealiter één <h1> voor de hoofdtitel en <h2>/<h3> voor subsecties.",
    });
  } else {
    findings.push({
      id: "h1-ok",
      severity: "pass",
      category: "overview",
      title: "Eén <h1> aanwezig",
      detail: h1Texts[0] ?? "(leeg)",
    });
  }

  // Open Graph
  const missingOg = ["og:title", "og:description", "og:image"].filter((k) => !og[k]);
  if (missingOg.length > 0) {
    findings.push({
      id: "missing-og",
      severity: "warning",
      category: "overview",
      title: "Incomplete Open Graph tags",
      detail: `Ontbreekt: ${missingOg.join(", ")}.`,
      fixHint: `Voeg ${missingOg.join(", ")} meta-tags toe in <head> voor sociale previews en AI-snippets.`,
    });
  } else {
    findings.push({
      id: "og-ok",
      severity: "pass",
      category: "overview",
      title: "Open Graph tags compleet",
      detail: "og:title, og:description en og:image aanwezig.",
    });
  }

  // Lang attribute
  if (!lang) {
    findings.push({
      id: "missing-lang",
      severity: "warning",
      category: "overview",
      title: "Ontbrekend lang-attribuut op <html>",
      detail: "Zoekmachines en schermlezers weten niet in welke taal de pagina is.",
      fixHint: 'Voeg lang="nl" (of "en") toe aan de <html>-tag.',
    });
  }

  // SSR / Client-Side SPA check
  const emptySpaRoots: string[] = [];
  for (const sel of SPA_ROOT_SELECTORS) {
    const el = $(sel).first();
    if (el.length > 0) {
      const innerText = el.text().replace(/\s+/g, " ").trim();
      if (innerText.length < 30) {
        emptySpaRoots.push(sel);
      }
    }
  }

  const $clone = cheerio.load(trace.body);
  $clone("script, style, noscript, template, svg").remove();
  const visibleText = $clone("body").text().replace(/\s+/g, " ").trim();
  const wordCount = visibleText ? visibleText.split(" ").filter(Boolean).length : 0;
  const htmlBytes = trace.bodyBytes;
  const textToHtmlRatio =
    htmlBytes > 0 ? Number((Buffer.byteLength(visibleText, "utf8") / htmlBytes).toFixed(3)) : 0;

  const suspectedClientOnlySpa = emptySpaRoots.length > 0 || wordCount < 100;

  if (suspectedClientOnlySpa) {
    findings.push({
      id: "ssr-spa-warning",
      severity: "critical",
      category: "overview",
      title: "Vermoedelijke lege client-side SPA",
      detail:
        emptySpaRoots.length > 0
          ? `Lege root-container(s) (${emptySpaRoots.join(", ")}) en ${wordCount} zichtbare woorden in de ruwe HTML.`
          : `Slechts ${wordCount} zichtbare woorden in de ruwe HTML (< 100 woorden).`,
      fixHint:
        "Schakel Server-Side Rendering (SSR) of Static Site Generation (SSG) in zodat crawlers zonder JavaScript direct de volledige HTML-inhoud zien.",
    });
  } else {
    findings.push({
      id: "ssr-ok",
      severity: "pass",
      category: "overview",
      title: `SSR-inhoud gedetecteerd (${wordCount} woorden)`,
      detail: `Tekst/HTML-ratio: ${(textToHtmlRatio * 100).toFixed(1)}%.`,
    });
  }

  const summary = summarizeFindings(findings);
  const structuredContent: ScanPageResult = {
    tool: "scan_page",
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
    text: formatFindingsText(
      `Pagina-scan voor ${trace.finalUrl} (HTTP ${trace.status}, ${trace.ttfbMs} ms)`,
      findings,
      summary
    ),
    structuredContent,
  };
}
