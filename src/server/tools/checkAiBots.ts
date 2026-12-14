import { fetchWithTrace } from "../lib/http.js";
import { evaluateRobots, parseRobotsTxt } from "../lib/robots.js";
import {
  Finding,
  SummaryCounts,
  clampScore,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export type BotRole = "ai-search" | "ai-user" | "ai-training" | "search-engine";
export type BotVerdict =
  | "allowed"
  | "robots-blocked"
  | "waf-blocked"
  | "http-error"
  | "unreachable";

export interface BotProbeResult {
  bot: string;
  role: BotRole;
  userAgent: string;
  robotsAllowed: boolean;
  matchedAgent: string | null;
  robotsRule: string | null;
  httpStatus: number;
  ttfbMs: number;
  wafBlocked: boolean;
  verdict: BotVerdict;
  error?: string;
}

export interface LlmsTxtQuality {
  hasH1: boolean;
  hasBlockquote: boolean;
  sectionCount: number;
  linkCount: number;
  charCount: number;
  issues: string[];
}

export interface GeoScoreBreakdown {
  aiSearchAccess: number;
  llmsTxtQuality: number;
  robotsHygiene: number;
  wafAndLatency: number;
}

export interface GeoScore {
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  breakdown: GeoScoreBreakdown;
}

export interface CheckAiBotsResult {
  tool: "check_ai_bots";
  score: number;
  geoScore: GeoScore;
  url: string;
  origin: string;
  robotsTxt: {
    found: boolean;
    status: number;
    sitemaps: string[];
  };
  llmsTxt: {
    found: boolean;
    status: number;
    valid: boolean;
    bytes: number;
    preview: string;
    quality: LlmsTxtQuality;
  };
  bots: BotProbeResult[];
  summary: SummaryCounts;
  findings: Finding[];
}

const AI_BOTS: Array<{ bot: string; role: BotRole; userAgent: string }> = [
  {
    bot: "OAI-SearchBot",
    role: "ai-search",
    userAgent: "OAI-SearchBot/1.0 (+https://openai.com/searchbot)",
  },
  {
    bot: "PerplexityBot",
    role: "ai-search",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  },
  {
    bot: "Claude-SearchBot",
    role: "ai-search",
    userAgent: "Claude-SearchBot/1.0 (+https://www.anthropic.com/claudebot)",
  },
  {
    bot: "ChatGPT-User",
    role: "ai-user",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot",
  },
  {
    bot: "GPTBot",
    role: "ai-training",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; GPTBot/1.1; +https://openai.com/gptbot",
  },
  {
    bot: "ClaudeBot",
    role: "ai-training",
    userAgent: "ClaudeBot/1.0 (+https://www.anthropic.com/claudebot)",
  },
  {
    bot: "Google-Extended",
    role: "ai-training",
    userAgent: "Google-Extended",
  },
  {
    bot: "Googlebot",
    role: "search-engine",
    userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  },
];

function analyzeLlmsTxt(body: string): LlmsTxtQuality {
  const trimmed = body.trim();
  const hasH1 = /^#\s+\S+/m.test(trimmed);
  const hasBlockquote = /^>\s+\S+/m.test(trimmed);
  const sectionCount = (trimmed.match(/^##\s+\S+/gm) ?? []).length;
  const linkCount = (trimmed.match(/\[[^\]]+\]\(https?:\/\/[^)]+\)/g) ?? []).length;
  const charCount = trimmed.length;
  const issues: string[] = [];

  if (charCount < 100) issues.push("too-thin (<100 chars)");
  if (!hasH1) issues.push("missing-#-H1-title");
  if (!hasBlockquote) issues.push("missing->-blockquote-summary");
  if (sectionCount === 0) issues.push("missing-##-sections");
  if (linkCount === 0) issues.push("no-markdown-links");
  if (charCount > 20 * 1024) issues.push("large-file (>20KB, consider /llms-full.txt)");

  return { hasH1, hasBlockquote, sectionCount, linkCount, charCount, issues };
}

function gradeFromScore(score: number): "A" | "B" | "C" | "D" | "F" {
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

export async function runCheckAiBots(
  rawUrl: string,
  opts?: { timeoutMs?: number }
): Promise<{
  text: string;
  structuredContent: CheckAiBotsResult;
}> {
  const timeoutMs = opts?.timeoutMs ?? 4000;
  const baseTrace = await fetchWithTrace(rawUrl, {
    timeoutMs,
    method: "HEAD",
    skipBody: true,
  });

  const findings: Finding[] = [];
  let origin = rawUrl;
  let pathWithQuery = "/";

  try {
    const u = new URL(baseTrace.finalUrl);
    origin = u.origin;
    pathWithQuery = `${u.pathname}${u.search}`;
  } catch {
    findings.push({
      id: "invalid-url",
      severity: "critical",
      category: "ai-bots",
      title: "Invalid URL",
      detail: `Could not parse "${rawUrl}" as an http(s) URL.`,
    });
    const summary = summarizeFindings(findings, { fatal: true });
    const geoScore: GeoScore = {
      score: 0,
      grade: "F",
      breakdown: { aiSearchAccess: 0, llmsTxtQuality: 0, robotsHygiene: 0, wafAndLatency: 0 },
    };
    return {
      text: formatFindingsText(`AI-Bot & GEO Check failed for ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "check_ai_bots",
        score: 0,
        geoScore,
        url: rawUrl,
        origin,
        robotsTxt: { found: false, status: 0, sitemaps: [] },
        llmsTxt: {
          found: false,
          status: 0,
          valid: false,
          bytes: 0,
          preview: "",
          quality: { hasH1: false, hasBlockquote: false, sectionCount: 0, linkCount: 0, charCount: 0, issues: [] },
        },
        bots: [],
        summary,
        findings,
      },
    };
  }

  if (baseTrace.error) {
    findings.push({
      id: "unreachable",
      severity: "critical",
      category: "ai-bots",
      title: `Host unreachable (${baseTrace.error.code})`,
      detail: baseTrace.error.message,
      fixHint: `Verify that ${origin} is running and reachable.`,
    });
    const summary = summarizeFindings(findings, { fatal: true });
    const geoScore: GeoScore = {
      score: 0,
      grade: "F",
      breakdown: { aiSearchAccess: 0, llmsTxtQuality: 0, robotsHygiene: 0, wafAndLatency: 0 },
    };
    return {
      text: formatFindingsText(`AI-Bot & GEO Check failed for ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "check_ai_bots",
        score: 0,
        geoScore,
        url: rawUrl,
        origin,
        robotsTxt: { found: false, status: 0, sitemaps: [] },
        llmsTxt: {
          found: false,
          status: 0,
          valid: false,
          bytes: 0,
          preview: "",
          quality: { hasH1: false, hasBlockquote: false, sectionCount: 0, linkCount: 0, charCount: 0, issues: [] },
        },
        bots: [],
        summary,
        findings,
      },
    };
  }

  const [robotsTrace, llmsTrace, ...botTraces] = await Promise.all([
    fetchWithTrace(`${origin}/robots.txt`, { timeoutMs, maxBodyBytes: 512 * 1024 }),
    fetchWithTrace(`${origin}/llms.txt`, { timeoutMs, maxBodyBytes: 256 * 1024 }),
    ...AI_BOTS.map((b) =>
      fetchWithTrace(baseTrace.finalUrl, {
        timeoutMs,
        method: "HEAD",
        skipBody: true,
        headers: { "user-agent": b.userAgent },
      })
    ),
  ]);

  const robotsFound = robotsTrace.status === 200 && !robotsTrace.error;
  const robotsBody = robotsFound ? robotsTrace.body : "";
  const parsedRobots = robotsFound ? parseRobotsTxt(robotsBody) : { groups: [], sitemaps: [] };

  if (robotsTrace.status >= 500) {
    findings.push({
      id: "robots-5xx",
      severity: "critical",
      category: "ai-bots",
      title: `/robots.txt returned HTTP ${robotsTrace.status}`,
      detail: "Crawlers treat 5xx on robots.txt as a temporary full-site block.",
      fixHint: "Ensure /robots.txt returns HTTP 200 or 404, never 5xx.",
    });
  } else if (!robotsFound) {
    findings.push({
      id: "missing-robots",
      severity: "warning",
      category: "ai-bots",
      title: "No /robots.txt found",
      detail: `GET ${origin}/robots.txt returned HTTP ${robotsTrace.status}.`,
      fixHint: "Add a /robots.txt with explicit rules and a Sitemap: directive.",
    });
  } else {
    findings.push({
      id: "robots-ok",
      severity: "pass",
      category: "ai-bots",
      title: "/robots.txt found",
      detail:
        parsedRobots.sitemaps.length > 0
          ? `Sitemaps: ${parsedRobots.sitemaps.join(", ")}`
          : "No Sitemap: directive found in robots.txt.",
    });
  }

  // /llms.txt check
  const llmsFound = llmsTrace.status === 200 && !llmsTrace.error;
  const llmsContentType = (llmsTrace.headers["content-type"] ?? "").toLowerCase();
  const llmsLooksLikeHtml =
    llmsContentType.includes("text/html") ||
    /^\s*<!doctype\s+html/i.test(llmsTrace.body) ||
    /^\s*<html/i.test(llmsTrace.body);
  const llmsValid = llmsFound && !llmsLooksLikeHtml && llmsTrace.body.trim().length > 0;
  const llmsQuality = llmsValid
    ? analyzeLlmsTxt(llmsTrace.body)
    : { hasH1: false, hasBlockquote: false, sectionCount: 0, linkCount: 0, charCount: 0, issues: [] };

  if (!llmsFound) {
    findings.push({
      id: "missing-llms-txt",
      severity: "warning",
      category: "ai-bots",
      title: "No /llms.txt found",
      detail: `GET ${origin}/llms.txt returned HTTP ${llmsTrace.status}.`,
      fixHint: "Add /llms.txt (llmstxt.org) with an # H1 title, > summary, and ## sections.",
    });
  } else if (llmsLooksLikeHtml) {
    findings.push({
      id: "llms-txt-html-fallback",
      severity: "warning",
      category: "ai-bots",
      title: "/llms.txt returns HTML (SPA fallback)",
      detail: "The server returned text/html instead of plain-text/Markdown.",
      fixHint: "Serve /llms.txt as a static text/markdown file.",
    });
  } else if (llmsQuality.issues.length > 0) {
    findings.push({
      id: "llms-txt-quality",
      severity: "warning",
      category: "ai-bots",
      title: `/llms.txt found (${llmsTrace.bodyBytes} B) with quality hints`,
      detail: `Issues: ${llmsQuality.issues.join(", ")}.`,
      fixHint: "Include # Title, > blockquote summary, ## section headings, and [label](url) links.",
    });
  } else {
    findings.push({
      id: "llms-txt-ok",
      severity: "pass",
      category: "ai-bots",
      title: `/llms.txt valid (${llmsTrace.bodyBytes} B)`,
      detail: `${llmsQuality.sectionCount} sections, ${llmsQuality.linkCount} links.`,
    });
  }

  // Bot matrix
  const bots: BotProbeResult[] = AI_BOTS.map((botDef, idx) => {
    const trace = botTraces[idx];
    const evalRes = robotsFound
      ? evaluateRobots(robotsBody, botDef.userAgent, pathWithQuery)
      : { allowed: true, matchedAgent: null, matchedRule: null };

    const challengeRedirect = trace.redirectChain.some((r) =>
      /cdn-cgi\/challenge|captcha/i.test(r.url)
    );
    const cfMitigated = Boolean(trace.headers["cf-mitigated"]);
    const wafBlocked =
      trace.status === 403 || trace.status === 429 || cfMitigated || challengeRedirect;

    let verdict: BotVerdict = "allowed";
    if (trace.error) verdict = "unreachable";
    else if (!evalRes.allowed) verdict = "robots-blocked";
    else if (wafBlocked) verdict = "waf-blocked";
    else if (trace.status >= 400 || trace.status === 0) verdict = "http-error";

    return {
      bot: botDef.bot,
      role: botDef.role,
      userAgent: botDef.userAgent,
      robotsAllowed: evalRes.allowed,
      matchedAgent: evalRes.matchedAgent,
      robotsRule: evalRes.matchedRule
        ? `${evalRes.matchedRule.type}: ${evalRes.matchedRule.pattern}`
        : null,
      httpStatus: trace.status,
      ttfbMs: trace.ttfbMs,
      wafBlocked,
      verdict,
      error: trace.error?.message,
    };
  });

  for (const b of bots) {
    const isCriticalRole = b.role === "ai-search" || b.role === "ai-user" || b.role === "search-engine";
    if (b.verdict === "robots-blocked") {
      findings.push({
        id: `robots-blocked-${b.bot.toLowerCase()}`,
        severity: isCriticalRole ? "critical" : "warning",
        category: "ai-bots",
        title: `${b.bot} (${b.role}) blocked in robots.txt`,
        detail: `Matched ${b.matchedAgent ?? "*"} (${b.robotsRule ?? "Disallow"}).`,
        fixHint: isCriticalRole
          ? `Allow ${b.bot} in /robots.txt so your site appears in AI search & citations.`
          : `Blocking ${b.bot} opts out of AI training (intentional if desired).`,
      });
    } else if (b.verdict === "waf-blocked") {
      findings.push({
        id: `waf-blocked-${b.bot.toLowerCase()}`,
        severity: isCriticalRole ? "critical" : "warning",
        category: "ai-bots",
        title: `${b.bot} (${b.role}) blocked by WAF/CDN (HTTP ${b.httpStatus})`,
        detail: `User-Agent "${b.bot}" received HTTP ${b.httpStatus} or a challenge.`,
        fixHint: `Allowlist ${b.bot} in your Cloudflare/WAF bot rules.`,
      });
    } else if (b.verdict === "unreachable" || b.verdict === "http-error") {
      findings.push({
        id: `bot-error-${b.bot.toLowerCase()}`,
        severity: "warning",
        category: "ai-bots",
        title: `${b.bot} (${b.role}) returned HTTP ${b.httpStatus || "error"}`,
        detail: b.error ?? `HTTP ${b.httpStatus}`,
      });
    }
  }

  const allCriticalAllowed = bots
    .filter((b) => b.role === "ai-search" || b.role === "ai-user" || b.role === "search-engine")
    .every((b) => b.verdict === "allowed");

  if (allCriticalAllowed) {
    findings.push({
      id: "ai-bots-ok",
      severity: "pass",
      category: "ai-bots",
      title: "All AI search & user bots allowed",
      detail: "OAI-SearchBot, PerplexityBot, Claude-SearchBot, ChatGPT-User, and Googlebot can crawl.",
    });
  }

  // Deterministic 0-100 GEO score
  const searchBots = bots.filter((b) => b.role === "ai-search" || b.role === "ai-user");
  const allowedSearchCount = searchBots.filter((b) => b.verdict === "allowed").length;
  const aiSearchAccess = Math.round((allowedSearchCount / searchBots.length) * 45);

  let llmsTxtQualityScore = 0;
  if (llmsValid) {
    llmsTxtQualityScore = 10;
    if (llmsQuality.hasH1) llmsTxtQualityScore += 4;
    if (llmsQuality.hasBlockquote) llmsTxtQualityScore += 4;
    if (llmsQuality.sectionCount > 0) llmsTxtQualityScore += 4;
    if (llmsQuality.linkCount > 0) llmsTxtQualityScore += 3;
  }

  let robotsHygiene = 0;
  if (robotsFound) {
    robotsHygiene += 12;
    if (parsedRobots.sitemaps.length > 0) robotsHygiene += 8;
  }

  const anyWaf = bots.some((b) => b.wafBlocked);
  const avgTtfb =
    bots.reduce((acc, b) => acc + (b.ttfbMs || 0), 0) / Math.max(1, bots.length);
  const wafAndLatency = (anyWaf ? 0 : 6) + (avgTtfb < 1000 ? 4 : 0);

  const geoTotal = clampScore(
    aiSearchAccess + llmsTxtQualityScore + robotsHygiene + wafAndLatency
  );
  const geoScore: GeoScore = {
    score: geoTotal,
    grade: gradeFromScore(geoTotal),
    breakdown: {
      aiSearchAccess,
      llmsTxtQuality: llmsTxtQualityScore,
      robotsHygiene,
      wafAndLatency,
    },
  };

  const summary = summarizeFindings(findings);
  summary.score = geoTotal;

  const matrixLines = [
    "",
    "Bot | Role | robots.txt | HTTP | TTFB | Verdict",
    "--- | --- | --- | --- | --- | ---",
    ...bots.map(
      (b) =>
        `${b.bot} | ${b.role} | ${b.robotsAllowed ? "allow" : "block"} | ${b.httpStatus} | ${b.ttfbMs}ms | ${b.verdict}`
    ),
  ];

  const text = [
    formatFindingsText(
      `AI-Bot & GEO Check: ${origin} (GEO ${geoScore.score}/100, Grade ${geoScore.grade})`,
      findings,
      summary
    ),
    ...matrixLines,
  ].join("\n");

  return {
    text,
    structuredContent: {
      tool: "check_ai_bots",
      score: geoScore.score,
      geoScore,
      url: rawUrl,
      origin,
      robotsTxt: {
        found: robotsFound,
        status: robotsTrace.status,
        sitemaps: parsedRobots.sitemaps,
      },
      llmsTxt: {
        found: llmsFound,
        status: llmsTrace.status,
        valid: llmsValid,
        bytes: llmsTrace.bodyBytes,
        preview: llmsTrace.body.slice(0, 300),
        quality: llmsQuality,
      },
      bots,
      summary,
      findings,
    },
  };
}
