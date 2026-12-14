import * as cheerio from "cheerio";
import { fetchWithTrace } from "../lib/http.js";
import {
  Finding,
  SummaryCounts,
  clampScore,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface SchemaItemSummary {
  index: number;
  blockIndex: number;
  nodeIndex: number;
  fromGraph: boolean;
  nodeId?: string;
  types: string[];
  validJson: boolean;
  hasContext: boolean;
  recognizedRule: boolean;
  missingRequired: string[];
  missingRecommended: string[];
}

export interface ValidateSchemaResult {
  tool: "validate_schema";
  score: number;
  url: string;
  finalUrl: string;
  blockCount: number;
  nodeCount: number;
  hasGraph: boolean;
  detectedTypes: string[];
  missingFields: string[];
  schemas: SchemaItemSummary[];
  summary: SummaryCounts;
  findings: Finding[];
}

interface SchemaRule {
  required: string[];
  recommended: string[];
}

const SCHEMA_RULES: Record<string, SchemaRule> = {
  Organization: {
    required: ["name", "url"],
    recommended: ["logo", "sameAs"],
  },
  LocalBusiness: {
    required: ["name", "address"],
    recommended: ["telephone", "url"],
  },
  WebSite: {
    required: ["name", "url"],
    recommended: ["potentialAction"],
  },
  WebPage: {
    required: ["name", "url"],
    recommended: ["description"],
  },
  Person: {
    required: ["name"],
    recommended: ["url", "sameAs"],
  },
  Article: {
    required: ["headline", "author", "datePublished"],
    recommended: ["image", "publisher"],
  },
  NewsArticle: {
    required: ["headline", "author", "datePublished"],
    recommended: ["image", "publisher"],
  },
  BlogPosting: {
    required: ["headline", "author", "datePublished"],
    recommended: ["image", "publisher"],
  },
  Product: {
    required: ["name"],
    recommended: ["image", "description", "offers"],
  },
  FAQPage: {
    required: ["mainEntity"],
    recommended: [],
  },
  BreadcrumbList: {
    required: ["itemListElement"],
    recommended: [],
  },
};

function hasValue(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === "string") return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === "object") return Object.keys(val as object).length > 0;
  return true;
}

function isValidSchemaOrgContext(ctx: unknown): boolean {
  if (typeof ctx === "string") {
    return /schema\.org/i.test(ctx);
  }
  if (Array.isArray(ctx)) {
    return ctx.some((item) => isValidSchemaOrgContext(item));
  }
  if (ctx && typeof ctx === "object") {
    const obj = ctx as Record<string, unknown>;
    return Object.values(obj).some(
      (v) => typeof v === "string" && /schema\.org/i.test(v)
    );
  }
  return false;
}

function normalizeTypes(rawType: unknown): string[] {
  if (typeof rawType === "string") return [rawType];
  if (Array.isArray(rawType)) {
    return rawType.filter((t): t is string => typeof t === "string");
  }
  return [];
}

function unwrapNodes(parsed: unknown): {
  nodes: Array<{ node: Record<string, unknown>; fromGraph: boolean }>;
  emptyGraph: boolean;
  nonObjectRoot: boolean;
} {
  const nodes: Array<{ node: Record<string, unknown>; fromGraph: boolean }> = [];
  let emptyGraph = false;
  let nonObjectRoot = false;

  const visit = (item: unknown, inheritedContext?: unknown, fromGraph = false) => {
    if (Array.isArray(item)) {
      if (item.length === 0 && !fromGraph) nonObjectRoot = true;
      for (const el of item) visit(el, inheritedContext, fromGraph);
      return;
    }
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const ctx = obj["@context"] ?? inheritedContext;
      if ("@graph" in obj) {
        if (Array.isArray(obj["@graph"])) {
          if (obj["@graph"].length === 0) {
            emptyGraph = true;
          } else {
            for (const g of obj["@graph"]) {
              visit(g, ctx, true);
            }
          }
        } else {
          emptyGraph = true;
        }
      } else {
        nodes.push({
          node: ctx && !obj["@context"] ? { ...obj, "@context": ctx } : obj,
          fromGraph,
        });
      }
      return;
    }
    nonObjectRoot = true;
  };

  visit(parsed);
  return { nodes, emptyGraph, nonObjectRoot };
}

function checkNestedFields(
  node: Record<string, unknown>,
  types: string[],
  missingReq: Set<string>,
  missingRec: Set<string>
): void {
  const isArticle = types.some((t) =>
    ["Article", "NewsArticle", "BlogPosting"].includes(t)
  );
  if (isArticle && hasValue(node.author)) {
    const authors = Array.isArray(node.author) ? node.author : [node.author];
    for (const a of authors) {
      if (a && typeof a === "object") {
        const aObj = a as Record<string, unknown>;
        if (!hasValue(aObj.name) && !hasValue(aObj["@id"])) {
          missingReq.add("author.name");
        }
      }
    }
  }

  if (types.includes("Product")) {
    if (hasValue(node.offers)) {
      const offers = Array.isArray(node.offers) ? node.offers : [node.offers];
      const firstOffer = offers[0];
      if (firstOffer && typeof firstOffer === "object") {
        const oObj = firstOffer as Record<string, unknown>;
        if (!hasValue(oObj.price) && !hasValue(oObj.lowPrice)) {
          missingRec.add("offers.price");
        }
        if (!hasValue(oObj.priceCurrency)) {
          missingRec.add("offers.priceCurrency");
        }
      }
    }
    if (hasValue(node.aggregateRating) && typeof node.aggregateRating === "object") {
      const ar = node.aggregateRating as Record<string, unknown>;
      if (!hasValue(ar.ratingValue)) {
        missingRec.add("aggregateRating.ratingValue");
      }
    }
  }

  if (types.includes("FAQPage") && Array.isArray(node.mainEntity)) {
    node.mainEntity.forEach((q, i) => {
      if (!q || typeof q !== "object") return;
      const qObj = q as Record<string, unknown>;
      if (!hasValue(qObj.name)) missingReq.add(`mainEntity[${i}].name`);
      const ans = qObj.acceptedAnswer;
      if (!ans || typeof ans !== "object") {
        missingReq.add(`mainEntity[${i}].acceptedAnswer`);
      } else if (!hasValue((ans as Record<string, unknown>).text)) {
        missingReq.add(`mainEntity[${i}].acceptedAnswer.text`);
      }
    });
  }

  if (types.includes("BreadcrumbList") && Array.isArray(node.itemListElement)) {
    node.itemListElement.forEach((el, i) => {
      if (!el || typeof el !== "object") return;
      const eObj = el as Record<string, unknown>;
      if (!hasValue(eObj.position)) missingReq.add(`itemListElement[${i}].position`);
      if (!hasValue(eObj.name) && !hasValue(eObj.item)) {
        missingReq.add(`itemListElement[${i}].name`);
      }
    });
  }
}

export async function runValidateSchema(
  rawUrl: string,
  opts?: { timeoutMs?: number }
): Promise<{
  text: string;
  structuredContent: ValidateSchemaResult;
}> {
  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: opts?.timeoutMs ?? 8000,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];

  if (trace.error || trace.status >= 400) {
    findings.push({
      id: "schema-fetch-error",
      severity: "critical",
      category: "schema",
      title: trace.error
        ? `Could not fetch page (${trace.error.code})`
        : `HTTP ${trace.status}`,
      detail: trace.error?.message ?? `Page returned HTTP ${trace.status}.`,
    });
    const summary = summarizeFindings(findings, { fatal: true });
    return {
      text: formatFindingsText(
        `Schema Validation failed for ${rawUrl} (Schema-score: 0/100)`,
        findings,
        summary
      ),
      structuredContent: {
        tool: "validate_schema",
        score: 0,
        url: rawUrl,
        finalUrl: trace.finalUrl,
        blockCount: 0,
        nodeCount: 0,
        hasGraph: false,
        detectedTypes: [],
        missingFields: [],
        schemas: [],
        summary,
        findings,
      },
    };
  }

  const $ = cheerio.load(trace.body);
  const scripts = $("script[type]")
    .filter((_, el) =>
      ($(el).attr("type") ?? "").toLowerCase().includes("application/ld+json")
    )
    .toArray();

  if (scripts.length === 0) {
    findings.push({
      id: "no-json-ld",
      severity: "warning",
      category: "schema",
      title: "No JSON-LD structured data found",
      detail: 'No <script type="application/ld+json"> blocks found in the raw HTML.',
      fixHint: "Add Schema.org JSON-LD (e.g. Organization, WebSite, Product, or Article) in <head>.",
    });
    const summary = summarizeFindings(findings, { fatal: true });
    return {
      text: formatFindingsText(
        `Schema Validation: ${trace.finalUrl} (Schema-score: 0/100)`,
        findings,
        summary
      ),
      structuredContent: {
        tool: "validate_schema",
        score: 0,
        url: rawUrl,
        finalUrl: trace.finalUrl,
        blockCount: 0,
        nodeCount: 0,
        hasGraph: false,
        detectedTypes: [],
        missingFields: [],
        schemas: [],
        summary,
        findings,
      },
    };
  }

  const schemas: SchemaItemSummary[] = [];
  const detectedTypesSet = new Set<string>();
  const allMissingSet = new Set<string>();
  let hasGraph = false;
  let globalIdx = 0;
  let invalidBlockCount = 0;

  scripts.forEach((el, blockIdx) => {
    const rawJson = $(el).text().trim();
    if (!rawJson) {
      invalidBlockCount++;
      findings.push({
        id: `empty-jsonld-${blockIdx}`,
        severity: "critical",
        category: "schema",
        title: `JSON-LD block #${blockIdx + 1} is empty`,
        detail: "Empty <script type=\"application/ld+json\"> tag.",
        fixHint: "Remove the empty script tag or populate it with valid JSON-LD.",
      });
      schemas.push({
        index: globalIdx++,
        blockIndex: blockIdx,
        nodeIndex: 0,
        fromGraph: false,
        types: [],
        validJson: false,
        hasContext: false,
        recognizedRule: false,
        missingRequired: [],
        missingRecommended: [],
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch (err) {
      invalidBlockCount++;
      findings.push({
        id: `invalid-json-ld-${blockIdx}`,
        severity: "critical",
        category: "schema",
        title: `JSON-LD block #${blockIdx + 1} has invalid JSON`,
        detail: err instanceof Error ? err.message : "JSON parse error",
        fixHint: "Fix the JSON syntax error (trailing commas, unquoted keys, etc.).",
      });
      schemas.push({
        index: globalIdx++,
        blockIndex: blockIdx,
        nodeIndex: 0,
        fromGraph: false,
        types: [],
        validJson: false,
        hasContext: false,
        recognizedRule: false,
        missingRequired: [],
        missingRecommended: [],
      });
      return;
    }

    const { nodes, emptyGraph, nonObjectRoot } = unwrapNodes(parsed);
    if (emptyGraph) {
      hasGraph = true;
      invalidBlockCount++;
      findings.push({
        id: `empty-graph-${blockIdx}`,
        severity: "warning",
        category: "schema",
        title: `JSON-LD block #${blockIdx + 1} has empty @graph`,
        detail: "@graph is empty ([]).",
        fixHint: "Populate @graph with Schema.org entities or remove the empty block.",
      });
    }
    if (nonObjectRoot && nodes.length === 0) {
      invalidBlockCount++;
      findings.push({
        id: `non-object-jsonld-${blockIdx}`,
        severity: "critical",
        category: "schema",
        title: `JSON-LD block #${blockIdx + 1} is not a JSON object`,
        detail: "Expected an object or array of objects.",
      });
    }

    nodes.forEach(({ node, fromGraph }, nodeIdx) => {
      if (fromGraph) hasGraph = true;
      const types = normalizeTypes(node["@type"]);
      for (const t of types) detectedTypesSet.add(t);

      const hasContext = isValidSchemaOrgContext(node["@context"]);
      const missingReqSet = new Set<string>();
      const missingRecSet = new Set<string>();
      let recognizedRule = false;

      for (const t of types) {
        const rule = SCHEMA_RULES[t];
        if (!rule) continue;
        recognizedRule = true;
        for (const req of rule.required) {
          if (!hasValue(node[req])) missingReqSet.add(req);
        }
        for (const rec of rule.recommended) {
          if (!hasValue(node[rec])) missingRecSet.add(rec);
        }
      }

      checkNestedFields(node, types, missingReqSet, missingRecSet);

      const missingReq = [...missingReqSet];
      const missingRec = [...missingRecSet];
      for (const f of [...missingReq, ...missingRec]) allMissingSet.add(f);

      const item: SchemaItemSummary = {
        index: globalIdx++,
        blockIndex: blockIdx,
        nodeIndex: nodeIdx,
        fromGraph,
        nodeId: typeof node["@id"] === "string" ? node["@id"] : undefined,
        types,
        validJson: true,
        hasContext,
        recognizedRule,
        missingRequired: missingReq,
        missingRecommended: missingRec,
      };
      schemas.push(item);

      const label = types.length > 0 ? types.join(", ") : "Unknown @type";
      const idSuffix = `${blockIdx}-${nodeIdx}`;

      if (!hasContext) {
        findings.push({
          id: `missing-context-${idSuffix}`,
          severity: "warning",
          category: "schema",
          title: `${label}: missing or invalid @context`,
          detail: 'Expected "@context": "https://schema.org" (or array/object containing schema.org).',
          fixHint: 'Add "@context": "https://schema.org" to the JSON-LD object.',
        });
      }

      if (types.length === 0) {
        findings.push({
          id: `missing-type-${idSuffix}`,
          severity: "critical",
          category: "schema",
          title: `JSON-LD node #${blockIdx + 1}.${nodeIdx + 1} missing @type`,
          detail: "No @type property found.",
          fixHint: 'Add "@type" (e.g. "Organization", "Article", "Product").',
        });
      } else if (missingReq.length > 0) {
        findings.push({
          id: `missing-required-${idSuffix}`,
          severity: "critical",
          category: "schema",
          title: `${label}: missing required field(s)`,
          detail: `Missing: ${missingReq.join(", ")}`,
          fixHint: `Add ${missingReq.join(", ")} to the ${label} JSON-LD.`,
        });
      } else if (missingRec.length > 0) {
        findings.push({
          id: `missing-recommended-${idSuffix}`,
          severity: "warning",
          category: "schema",
          title: `${label}: missing recommended field(s)`,
          detail: `Missing: ${missingRec.join(", ")}`,
          fixHint: `Consider adding ${missingRec.join(", ")} for richer search snippets.`,
        });
      } else if (recognizedRule) {
        findings.push({
          id: `schema-ok-${idSuffix}`,
          severity: "pass",
          category: "schema",
          title: `${label} valid`,
          detail: "All required and recommended fields are present.",
        });
      } else {
        findings.push({
          id: `schema-unrecognized-${idSuffix}`,
          severity: "pass",
          category: "schema",
          title: `${label} parsed (no built-in rule)`,
          detail: "Valid JSON-LD syntax; no specific field rule defined for this @type.",
        });
      }
    });
  });

  // Deterministic 0-100 schema score
  const validNodes = schemas.filter((s) => s.validJson && s.types.length > 0);
  let score = 0;
  if (validNodes.length > 0) {
    let rawScore = 100;
    rawScore -= invalidBlockCount * 25;
    for (const s of schemas) {
      if (!s.validJson) continue;
      if (!s.hasContext) rawScore -= 10;
      if (s.types.length === 0) rawScore -= 20;
      rawScore -= s.missingRequired.length * 15;
      rawScore -= s.missingRecommended.length * 5;
    }
    score = clampScore(rawScore);
  }

  const summary = summarizeFindings(findings);
  summary.score = score;

  return {
    text: formatFindingsText(
      `Schema Validation: ${trace.finalUrl} (${scripts.length} block(s), ${schemas.length} node(s), Schema-score: ${score}/100)`,
      findings,
      summary
    ),
    structuredContent: {
      tool: "validate_schema",
      score,
      url: rawUrl,
      finalUrl: trace.finalUrl,
      blockCount: scripts.length,
      nodeCount: schemas.length,
      hasGraph,
      detectedTypes: [...detectedTypesSet],
      missingFields: [...allMissingSet],
      schemas,
      summary,
      findings,
    },
  };
}
