import { fetchWithTrace, normalizeUrl } from "../lib/http.js";
import { evaluateRobots, parseRobotsTxt } from "../lib/robots.js";
import {
  Finding,
  SummaryCounts,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface BotProbeResult {
  bot: string;
  userAgent: string;
  robotsAllowed: boolean;
  robotsMatchedRule: string | null;
  httpStatus: number;
  ttfbMs: number;
  wafBlocked: boolean;
  error?: string;
}

export interface CheckAiBotsResult {
  tool: "check_ai_bots";
  url: string;
  origin: string;
  robotsTxt: {
    found: boolean;
    status: number;
    sitemaps: string[];
  };
  llmsTxt: {
    found: boolean;
    valid: boolean;
    status: number;
    preview: string;
  };
  bots: BotProbeResult[];
  summary: SummaryCounts;
  findings: Finding[];
}

const AI_BOTS: Array<{ name: string; userAgent: string }> = [
  {
    name: "GPTBot",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
  },
  {
    name: "OAI-SearchBot",
    userAgent: "OAI-SearchBot/1.0; +https://openai.com/searchbot",
  },
  {
    name: "ClaudeBot",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
  },
  {
    name: "PerplexityBot",
    userAgent: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)",
  },
  {
    name: "Googlebot",
    userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  },
];

export async function runCheckAiBots(rawUrl: string): Promise<{
  text: string;
  structuredContent: CheckAiBotsResult;
}> {
  let parsed: URL;
  try {
    parsed = new URL(normalizeUrl(rawUrl));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Ongeldige URL.";
    const findings: Finding[] = [
      {
        id: "invalid-url",
        severity: "critical",
        category: "ai-bots",
        title: "Ongeldige URL",
        detail: msg,
      },
    ];
    const summary = summarizeFindings(findings);
    return {
      text: formatFindingsText(`AI-bot check mislukt voor ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "check_ai_bots",
        url: rawUrl,
        origin: rawUrl,
        robotsTxt: { found: false, status: 0, sitemaps: [] },
        llmsTxt: { found: false, valid: false, status: 0, preview: "" },
        bots: [],
        summary,
        findings,
      },
    };
  }

  const origin = parsed.origin;
  const pathWithQuery = `${parsed.pathname}${parsed.search}`;

  const [robotsTrace, llmsTrace, ...botTraces] = await Promise.all([
    fetchWithTrace(`${origin}/robots.txt`, { timeoutMs: 4000, maxBodyBytes: 256 * 1024 }),
    fetchWithTrace(`${origin}/llms.txt`, { timeoutMs: 4000, maxBodyBytes: 256 * 1024 }),
    ...AI_BOTS.map((bot) =>
      fetchWithTrace(parsed.toString(), {
        timeoutMs: 4000,
        skipBody: true,
        headers: { "user-agent": bot.userAgent },
      })
    ),
  ]);

  const findings: Finding[] = [];

  const robotsFound = robotsTrace.ok && robotsTrace.status === 200;
  const robotsContent = robotsFound ? robotsTrace.body : "";
  const parsedRobots = robotsFound ? parseRobotsTxt(robotsContent) : { groups: [], sitemaps: [] };

  if (!robotsFound) {
    findings.push({
      id: "missing-robots-txt",
      severity: "warning",
      category: "ai-bots",
      title: "Geen /robots.txt gevonden",
      detail: `HTTP ${robotsTrace.status || 0} op ${origin}/robots.txt.`,
      fixHint: "Voeg een /robots.txt toe met duidelijke regels voor zoekmachines en AI-crawlers.",
    });
  } else {
    findings.push({
      id: "robots-txt-ok",
      severity: "pass",
      category: "ai-bots",
      title: "/robots.txt aanwezig",
      detail: `${parsedRobots.sitemaps.length} sitemap(s) gevonden.`,
    });
  }

  // llms.txt check (must be 200 and NOT an HTML fallback page)
  const llmsContentType = (llmsTrace.headers["content-type"] ?? "").toLowerCase();
  const llmsBodyTrimmed = llmsTrace.body.trim();
  const looksLikeHtml =
    llmsContentType.includes("text/html") ||
    /^<!doctype\s+html/i.test(llmsBodyTrimmed) ||
    /^<html/i.test(llmsBodyTrimmed);
  const llmsFound = llmsTrace.status === 200;
  const llmsValid = llmsFound && !looksLikeHtml && llmsBodyTrimmed.length > 0;

  if (!llmsValid) {
    findings.push({
      id: "missing-llms-txt",
      severity: "warning",
      category: "ai-bots",
      title: "Geen geldig /llms.txt bestand",
      detail: llmsFound
        ? "/llms.txt gaf HTML terug (waarschijnlijk een SPA fallback) in plaats van platte tekst/Markdown."
        : `HTTP ${llmsTrace.status || 0} op ${origin}/llms.txt.`,
      fixHint: "Voeg een /llms.txt (Markdown) toe in public/ om AI-agents te helpen je site te begrijpen.",
    });
  } else {
    findings.push({
      id: "llms-txt-ok",
      severity: "pass",
      category: "ai-bots",
      title: "/llms.txt aanwezig",
      detail: `${llmsBodyTrimmed.length} tekens beschikbaar voor AI-agents.`,
    });
  }

  const bots: BotProbeResult[] = AI_BOTS.map((bot, idx) => {
    const trace = botTraces[idx];
    const evalRes = robotsFound
      ? evaluateRobots(robotsContent, bot.name, pathWithQuery)
      : { allowed: true, matchedAgent: null, matchedRule: null };

    const wafBlocked = trace.status === 403 || trace.status === 429;
    const ruleLabel = evalRes.matchedRule
      ? `${evalRes.matchedRule.type}: ${evalRes.matchedRule.pattern}`
      : null;

    if (!evalRes.allowed) {
      findings.push({
        id: `robots-block-${bot.name.toLowerCase()}`,
        severity: "critical",
        category: "ai-bots",
        title: `${bot.name} geblokkeerd in robots.txt`,
        detail: `Regel '${ruleLabel}' blokkeert ${pathWithQuery}.`,
        fixHint: `Sta ${bot.name} toe in /robots.txt als je zichtbaar wilt zijn in AI-zoekmachines.`,
      });
    }

    if (wafBlocked) {
      findings.push({
        id: `waf-block-${bot.name.toLowerCase()}`,
        severity: "critical",
        category: "ai-bots",
        title: `WAF/Firewall blokkeert ${bot.name} (HTTP ${trace.status})`,
        detail: `Live HTTP-verzoek met User-Agent ${bot.name} kreeg HTTP ${trace.status}.`,
        fixHint: `Controleer Cloudflare Bot Fight Mode of WAF-regels en whitelist ${bot.name}.`,
      });
    } else if (trace.error) {
      findings.push({
        id: `probe-err-${bot.name.toLowerCase()}`,
        severity: "warning",
        category: "ai-bots",
        title: `${bot.name} probe mislukt (${trace.error.code})`,
        detail: trace.error.message,
      });
    } else if (evalRes.allowed && trace.status >= 200 && trace.status < 400) {
      findings.push({
        id: `bot-ok-${bot.name.toLowerCase()}`,
        severity: "pass",
        category: "ai-bots",
        title: `${bot.name} toegestaan (HTTP ${trace.status})`,
        detail: `Zowel robots.txt als live HTTP-probe (${trace.ttfbMs} ms) zijn groen.`,
      });
    }

    return {
      bot: bot.name,
      userAgent: bot.userAgent,
      robotsAllowed: evalRes.allowed,
      robotsMatchedRule: ruleLabel,
      httpStatus: trace.status,
      ttfbMs: trace.ttfbMs,
      wafBlocked,
      error: trace.error?.message,
    };
  });

  const summary = summarizeFindings(findings);
  const structuredContent: CheckAiBotsResult = {
    tool: "check_ai_bots",
    url: parsed.toString(),
    origin,
    robotsTxt: {
      found: robotsFound,
      status: robotsTrace.status,
      sitemaps: parsedRobots.sitemaps,
    },
    llmsTxt: {
      found: llmsFound,
      valid: llmsValid,
      status: llmsTrace.status,
      preview: llmsValid ? llmsBodyTrimmed.slice(0, 300) : "",
    },
    bots,
    summary,
    findings,
  };

  return {
    text: formatFindingsText(`AI-bot & GEO check voor ${origin}`, findings, summary),
    structuredContent,
  };
}
