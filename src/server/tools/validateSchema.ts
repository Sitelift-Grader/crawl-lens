import * as cheerio from "cheerio";
import { fetchWithTrace } from "../lib/http.js";
import {
  Finding,
  SummaryCounts,
  formatFindingsText,
  summarizeFindings,
} from "../lib/types.js";

export interface SchemaItemSummary {
  index: number;
  types: string[];
  validJson: boolean;
  hasContext: boolean;
  missingRequired: string[];
  missingRecommended: string[];
}

export interface ValidateSchemaResult {
  tool: "validate_schema";
  url: string;
  finalUrl: string;
  blockCount: number;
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
    recommended: ["image", "description"],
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

function normalizeTypes(rawType: unknown): string[] {
  if (typeof rawType === "string") return [rawType];
  if (Array.isArray(rawType)) {
    return rawType.filter((t): t is string => typeof t === "string");
  }
  return [];
}

function unwrapNodes(parsed: unknown): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  const visit = (item: unknown, inheritedContext?: unknown) => {
    if (Array.isArray(item)) {
      for (const el of item) visit(el, inheritedContext);
      return;
    }
    if (item && typeof item === "object") {
      const obj = item as Record<string, unknown>;
      const ctx = obj["@context"] ?? inheritedContext;
      if (Array.isArray(obj["@graph"])) {
        for (const g of obj["@graph"]) {
          visit(g, ctx);
        }
      } else {
        nodes.push(ctx && !obj["@context"] ? { ...obj, "@context": ctx } : obj);
      }
    }
  };
  visit(parsed);
  return nodes;
}

export async function runValidateSchema(rawUrl: string): Promise<{
  text: string;
  structuredContent: ValidateSchemaResult;
}> {
  const trace = await fetchWithTrace(rawUrl, {
    timeoutMs: 8000,
    maxBodyBytes: 2 * 1024 * 1024,
  });

  const findings: Finding[] = [];
  if (trace.error) {
    findings.push({
      id: "schema-fetch-error",
      severity: "critical",
      category: "schema",
      title: `Kan pagina niet ophalen (${trace.error.code})`,
      detail: trace.error.message,
    });
    const summary = summarizeFindings(findings);
    return {
      text: formatFindingsText(`Schema-validatie mislukt voor ${rawUrl}`, findings, summary),
      structuredContent: {
        tool: "validate_schema",
        url: rawUrl,
        finalUrl: trace.finalUrl,
        blockCount: 0,
        schemas: [],
        summary,
        findings,
      },
    };
  }

  const $ = cheerio.load(trace.body);
  const scripts = $('script[type="application/ld+json"]');
  const blockCount = scripts.length;

  if (blockCount === 0) {
    findings.push({
      id: "no-json-ld",
      severity: "critical",
      category: "schema",
      title: "Geen JSON-LD structured data gevonden",
      detail: 'Er zijn geen <script type="application/ld+json">-blokken gevonden in de ruwe HTML.',
      fixHint: "Voeg minimaal Organization, WebSite of Article/Product JSON-LD toe in <head> of SSR-output.",
    });
    const summary = summarizeFindings(findings);
    return {
      text: formatFindingsText(`Schema-validatie voor ${trace.finalUrl}`, findings, summary),
      structuredContent: {
        tool: "validate_schema",
        url: rawUrl,
        finalUrl: trace.finalUrl,
        blockCount: 0,
        schemas: [],
        summary,
        findings,
      },
    };
  }

  const schemas: SchemaItemSummary[] = [];

  scripts.each((idx, el) => {
    const raw = $(el).html()?.trim() ?? "";
    if (!raw) {
      findings.push({
        id: `empty-json-ld-${idx}`,
        severity: "critical",
        category: "schema",
        title: `Leeg JSON-LD blok (#${idx + 1})`,
        detail: "Het <script type=\"application/ld+json\">-blok bevat geen JSON.",
        fixHint: "Vul het JSON-LD blok of verwijder de lege script-tag.",
      });
      schemas.push({
        index: idx + 1,
        types: [],
        validJson: false,
        hasContext: false,
        missingRequired: [],
        missingRecommended: [],
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      findings.push({
        id: `invalid-json-ld-${idx}`,
        severity: "critical",
        category: "schema",
        title: `Ongeldige JSON in JSON-LD blok (#${idx + 1})`,
        detail: err instanceof Error ? err.message : "JSON parse error",
        fixHint: "Herstel de JSON-syntaxfout (bijv. ontbrekende komma of aanhalingsteken) in het JSON-LD blok.",
      });
      schemas.push({
        index: idx + 1,
        types: [],
        validJson: false,
        hasContext: false,
        missingRequired: [],
        missingRecommended: [],
      });
      return;
    }

    const nodes = unwrapNodes(parsed);
    for (const node of nodes) {
      const ctx = node["@context"];
      const hasContext =
        typeof ctx === "string"
          ? ctx.toLowerCase().includes("schema.org")
          : Boolean(ctx);
      const types = normalizeTypes(node["@type"]);

      if (!hasContext) {
        findings.push({
          id: `missing-context-${idx}-${types.join(",")}`,
          severity: "critical",
          category: "schema",
          title: `Ontbrekende @context in ${types[0] ?? `blok #${idx + 1}`}`,
          detail: 'JSON-LD mist "@context": "https://schema.org".',
          fixHint: 'Voeg "@context": "https://schema.org" toe aan het root-object.',
        });
      }

      if (types.length === 0) {
        findings.push({
          id: `missing-type-${idx}`,
          severity: "critical",
          category: "schema",
          title: `Ontbrekend @type in JSON-LD blok (#${idx + 1})`,
          detail: "Elk JSON-LD object moet een @type hebben.",
          fixHint: 'Voeg "@type" toe (bijv. "Organization", "Article" of "Product").',
        });
      }

      const missingRequired: string[] = [];
      const missingRecommended: string[] = [];

      for (const t of types) {
        const rule = SCHEMA_RULES[t];
        if (!rule) continue;

        for (const reqField of rule.required) {
          if (!hasValue(node[reqField])) {
            missingRequired.push(reqField);
          }
        }
        for (const recField of rule.recommended) {
          if (!hasValue(node[recField])) {
            missingRecommended.push(recField);
          }
        }

        if (t === "Product") {
          const hasOfferOrRating =
            hasValue(node["offers"]) ||
            hasValue(node["aggregateRating"]) ||
            hasValue(node["review"]);
          if (!hasOfferOrRating) {
            missingRequired.push("offers|aggregateRating|review");
          }
        }

        if (t === "FAQPage" && Array.isArray(node["mainEntity"])) {
          const invalidQ = (node["mainEntity"] as Array<Record<string, unknown>>).some(
            (q) =>
              !hasValue(q?.["name"]) ||
              !hasValue((q?.["acceptedAnswer"] as Record<string, unknown> | undefined)?.["text"])
          );
          if (invalidQ) {
            missingRequired.push("mainEntity[].name/acceptedAnswer.text");
          }
        }

        if (t === "BreadcrumbList" && Array.isArray(node["itemListElement"])) {
          const invalidItem = (node["itemListElement"] as Array<Record<string, unknown>>).some(
            (item) => item?.["position"] === undefined || (!hasValue(item?.["name"]) && !hasValue(item?.["item"]))
          );
          if (invalidItem) {
            missingRequired.push("itemListElement[].position/name");
          }
        }
      }

      if (missingRequired.length > 0) {
        findings.push({
          id: `schema-req-${idx}-${types.join(",")}`,
          severity: "critical",
          category: "schema",
          title: `${types.join(", ") || "Schema"} mist verplichte velden`,
          detail: `Ontbrekend/leeg: ${missingRequired.join(", ")}.`,
          fixHint: `Vul ${missingRequired.join(", ")} in voor ${types.join(", ")} JSON-LD.`,
        });
      } else if (missingRecommended.length > 0) {
        findings.push({
          id: `schema-rec-${idx}-${types.join(",")}`,
          severity: "warning",
          category: "schema",
          title: `${types.join(", ")} mist aanbevolen velden`,
          detail: `Aanbevolen: ${missingRecommended.join(", ")}.`,
          fixHint: `Voeg ${missingRecommended.join(", ")} toe voor rijkere zoekresultaten.`,
        });
      } else if (hasContext && types.length > 0) {
        findings.push({
          id: `schema-ok-${idx}-${types.join(",")}`,
          severity: "pass",
          category: "schema",
          title: `${types.join(", ")} geldig`,
          detail: "Alle verplichte en aanbevolen kernvelden zijn aanwezig.",
        });
      }

      schemas.push({
        index: idx + 1,
        types,
        validJson: true,
        hasContext,
        missingRequired,
        missingRecommended,
      });
    }
  });

  const summary = summarizeFindings(findings);
  const structuredContent: ValidateSchemaResult = {
    tool: "validate_schema",
    url: rawUrl,
    finalUrl: trace.finalUrl,
    blockCount,
    schemas,
    summary,
    findings,
  };

  return {
    text: formatFindingsText(
      `Schema-validatie voor ${trace.finalUrl} (${blockCount} blok(ken))`,
      findings,
      summary
    ),
    structuredContent,
  };
}
