import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";

type TabId = "overview" | "ai-bots" | "schema" | "assets";
type Lang = "en" | "nl";

interface Finding {
  id: string;
  severity: "critical" | "warning" | "pass";
  category: TabId;
  title: string;
  detail: string;
  fixHint?: string;
}

interface SummaryCounts {
  critical: number;
  warning: number;
  pass: number;
  score?: number;
}

interface ToolPayload {
  tool?: string;
  mode?: "empty";
  score?: number;
  url?: string;
  finalUrl?: string;
  status?: number;
  ttfbMs?: number;
  meta?: {
    title?: string;
    description?: string;
    canonical?: string;
    robots?: string;
    xRobotsTag?: string;
    viewport?: string;
    h1Count?: number;
    lang?: string;
    jsonLdCount?: number;
  };
  ssr?: {
    wordCount?: number;
    htmlBytes?: number;
    textToHtmlRatio?: number;
    suspectedClientOnlySpa?: boolean;
  };
  geoScore?: { score: number; grade: string };
  bots?: Array<{
    bot: string;
    role: string;
    robotsAllowed: boolean;
    httpStatus: number;
    ttfbMs: number;
    verdict: string;
  }>;
  schemas?: Array<{
    index: number;
    types: string[];
    validJson: boolean;
    hasContext: boolean;
    missingRequired: string[];
    missingRecommended: string[];
  }>;
  assets?: Array<{
    kind: string;
    filename: string;
    url: string;
    status: number;
    sizeKb: number | null;
    renderBlocking?: boolean;
  }>;
  summary?: SummaryCounts;
  findings?: Finding[];
}

const I18N = {
  en: {
    scan: "Scan",
    scanning: "Scanning...",
    placeholder: "https://example.com or http://localhost:3000",
    tabs: {
      overview: "Overview",
      "ai-bots": "AI Bots",
      schema: "Schema",
      assets: "Assets",
    },
    critical: "critical",
    warning: "warning",
    passed: "passed",
    emptyTitle: "Crawl Lens is ready",
    emptySub:
      "Enter a URL (e.g. http://localhost:3000) and click Scan to audit SEO/SSR, AI Bots/GEO, Schema, and Assets in parallel.",
    fixInCode: "Fix in code",
    retry: "Retry",
    noFindings: "No findings for this tab yet.",
    loadingTab: "Running audit...",
    detailsSection: "Details",
    findingsSection: "Findings",
    verdictGood: "Healthy — ready for search & AI crawlers",
    verdictWarn: "Needs attention — fix warnings before deploy",
    verdictBad: "Critical issues — blocked or broken for crawlers",
  },
  nl: {
    scan: "Scan",
    scanning: "Scannen...",
    placeholder: "https://example.com of http://localhost:3000",
    tabs: {
      overview: "Overzicht",
      "ai-bots": "AI-bots",
      schema: "Schema",
      assets: "Assets",
    },
    critical: "kritiek",
    warning: "waarschuwing",
    passed: "geslaagd",
    emptyTitle: "Crawl Lens is klaar",
    emptySub:
      "Vul een URL in (bijv. http://localhost:3000) en klik op Scan om SEO/SSR, AI-bots/GEO, Schema en Assets parallel te auditen.",
    fixInCode: "Fix in code",
    retry: "Opnieuw",
    noFindings: "Nog geen bevindingen voor dit tabblad.",
    loadingTab: "Audit uitvoeren...",
    detailsSection: "Details",
    findingsSection: "Bevindingen",
    verdictGood: "Gezond — klaar voor zoekmachines & AI-crawlers",
    verdictWarn: "Aandacht nodig — los waarschuwingen op voor deploy",
    verdictBad: "Kritieke fouten — geblokkeerd of stuk voor crawlers",
  },
} as const;

const TAB_TO_TOOL: Record<TabId, string> = {
  overview: "scan_page",
  "ai-bots": "check_ai_bots",
  schema: "validate_schema",
  assets: "check_assets",
};

const ALL_TABS: TabId[] = ["overview", "ai-bots", "schema", "assets"];

function scoreClass(score: number): string {
  if (score >= 80) return "score-pass";
  if (score >= 50) return "score-warn";
  return "score-critical";
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function boot() {
  const urlInput = document.getElementById("url-input") as HTMLInputElement;
  const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement;
  const overallScoreEl = document.getElementById("overall-score") as HTMLSpanElement;
  const langToggleBtn = document.getElementById("lang-toggle") as HTMLButtonElement;
  const summaryBar = document.getElementById("summary-bar") as HTMLElement;
  const badgeCritical = document.getElementById("badge-critical") as HTMLElement;
  const badgeWarning = document.getElementById("badge-warning") as HTMLElement;
  const badgePass = document.getElementById("badge-pass") as HTMLElement;
  const verdictText = document.getElementById("verdict-text") as HTMLElement;
  const contentEl = document.getElementById("content") as HTMLElement;
  const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab"));
  const quickChips = Array.from(document.querySelectorAll<HTMLButtonElement>(".chip"));

  let activeTab: TabId = "overview";
  let currentUrl = "";
  let lang: Lang = "en";
  let manualLangOverride = false;
  let isScanning = false;

  const cache = new Map<TabId, ToolPayload>();
  const errors = new Map<TabId, string>();
  const loadingTabs = new Set<TabId>();

  const app = new App({ name: "Crawl Lens", version: "0.2.0" });

  function applyLanguageUI() {
    const t = I18N[lang];
    document.documentElement.lang = lang;
    langToggleBtn.textContent = lang.toUpperCase();
    urlInput.placeholder = t.placeholder;
    scanBtn.textContent = isScanning ? t.scanning : t.scan;
    tabButtons.forEach((btn) => {
      const tab = btn.dataset.tab as TabId;
      const lbl = btn.querySelector(".tab-label");
      if (lbl && tab) lbl.textContent = t.tabs[tab];
    });
    renderActiveTab();
  }

  function applyHostContext(ctx?: McpUiHostContext) {
    if (!ctx) return;
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
    if (!manualLangOverride && ctx.locale) {
      const detected: Lang = /^nl/i.test(ctx.locale) ? "nl" : "en";
      if (detected !== lang) {
        lang = detected;
        applyLanguageUI();
      }
    }
  }

  function updateScoresUI() {
    const settledScores: number[] = [];
    for (const tab of ALL_TABS) {
      const chip = document.querySelector<HTMLElement>(`[data-tab-score="${tab}"]`);
      const data = cache.get(tab);
      const s = data?.score ?? data?.summary?.score;
      if (typeof s === "number" && data?.mode !== "empty") {
        settledScores.push(s);
        if (chip) {
          chip.hidden = false;
          chip.textContent = String(s);
          chip.className = `tab-score ${scoreClass(s)}`;
        }
      } else if (chip) {
        chip.hidden = true;
      }
    }

    if (settledScores.length > 0) {
      const avg = Math.round(
        settledScores.reduce((a, b) => a + b, 0) / settledScores.length
      );
      overallScoreEl.hidden = false;
      overallScoreEl.textContent = `${avg}/100`;
      overallScoreEl.className = `score-pill ${scoreClass(avg)}`;
    } else {
      overallScoreEl.hidden = true;
    }
  }

  function buildTable(headers: string[], rows: Array<Array<string | HTMLElement>>): HTMLElement {
    const wrap = el("div", "table-wrap");
    const table = el("table", "data-table");
    const thead = el("thead");
    const headRow = el("tr");
    for (const h of headers) {
      headRow.appendChild(el("th", undefined, h));
    }
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = el("tbody");
    for (const row of rows) {
      const tr = el("tr");
      for (const cell of row) {
        const td = el("td");
        if (typeof cell === "string") td.textContent = cell;
        else td.appendChild(cell);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    return wrap;
  }

  function renderStructuredDetails(tab: TabId, data: ToolPayload): HTMLElement | null {
    if (tab === "overview" && data.meta && data.ssr) {
      const rows: Array<Array<string | HTMLElement>> = [
        ["HTTP / TTFB", `${data.status ?? 0} / ${data.ttfbMs ?? 0} ms`],
        ["Title", data.meta.title || "-"],
        ["Canonical", data.meta.canonical || "-"],
        ["Robots", data.meta.robots || data.meta.xRobotsTag || "index, follow"],
        [
          "SSR Words",
          `${data.ssr.wordCount ?? 0} (${((data.ssr.textToHtmlRatio ?? 0) * 100).toFixed(1)}%)`,
        ],
      ];
      return buildTable(["Metric", "Value"], rows);
    }

    if (tab === "ai-bots" && data.bots && data.bots.length > 0) {
      const rows = data.bots.map((b) => [
        b.bot,
        b.role,
        b.robotsAllowed ? "allow" : "block",
        el("span", "mono-num", String(b.httpStatus)),
        el("span", "mono-num", `${b.ttfbMs}ms`),
        b.verdict,
      ]);
      return buildTable(["Bot", "Role", "robots.txt", "HTTP", "TTFB", "Verdict"], rows);
    }

    if (tab === "schema" && data.schemas && data.schemas.length > 0) {
      const rows = data.schemas.map((s) => [
        `#${s.index + 1}`,
        s.types.join(", ") || "Unknown",
        s.validJson ? (s.hasContext ? "valid" : "no @context") : "invalid JSON",
        [...s.missingRequired, ...s.missingRecommended].join(", ") || "-",
      ]);
      return buildTable(["#", "@type", "Status", "Missing"], rows);
    }

    if (tab === "assets" && data.assets && data.assets.length > 0) {
      const rows = data.assets.map((a) => {
        const nameSpan = el("span", "ellipsis-cell", a.filename);
        nameSpan.title = a.url;
        return [
          a.kind,
          nameSpan,
          el("span", "mono-num", String(a.status)),
          el("span", "mono-num", a.sizeKb !== null ? `${a.sizeKb} KB` : "-"),
        ];
      });
      return buildTable(["Kind", "File", "HTTP", "Size"], rows);
    }

    return null;
  }

  function renderFindings(findings: Finding[]): HTMLElement {
    const t = I18N[lang];
    const frag = document.createDocumentFragment();
    const order: Array<Finding["severity"]> = ["critical", "warning", "pass"];

    for (const sev of order) {
      for (const f of findings.filter((item) => item.severity === sev)) {
        const card = el("details", `finding finding-${f.severity}`);
        if (sev !== "pass") card.open = true;

        const summary = el("summary", "finding-summary");
        summary.appendChild(el("span", "finding-title", f.title));

        if (f.severity !== "pass") {
          const fixBtn = el("button", "btn-fix", t.fixInCode);
          fixBtn.type = "button";
          fixBtn.addEventListener("click", async (e) => {
            e.preventDefault();
            e.stopPropagation();
            const prompt =
              lang === "nl"
                ? `Los dit Crawl Lens probleem op voor ${currentUrl}:\n- [${f.severity.toUpperCase()}] ${f.title}\n- Detail: ${f.detail}${f.fixHint ? `\n- Hint: ${f.fixHint}` : ""}`
                : `Fix this Crawl Lens issue for ${currentUrl}:\n- [${f.severity.toUpperCase()}] ${f.title}\n- Detail: ${f.detail}${f.fixHint ? `\n- Hint: ${f.fixHint}` : ""}`;
            try {
              await app.sendMessage({
                role: "user",
                content: [{ type: "text", text: prompt }],
              });
            } catch {
              // ignore if host does not support sendMessage
            }
          });
          summary.appendChild(fixBtn);
        }

        card.appendChild(summary);

        const body = el("div", "finding-body");
        body.appendChild(el("div", "finding-detail", f.detail));
        if (f.fixHint && f.severity !== "pass") {
          body.appendChild(el("div", "finding-hint", `Fix: ${f.fixHint}`));
        }
        card.appendChild(body);
        frag.appendChild(card);
      }
    }

    const container = el("div");
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.gap = "8px";
    container.appendChild(frag);
    return container;
  }

  function renderActiveTab() {
    const t = I18N[lang];
    updateScoresUI();

    if (loadingTabs.has(activeTab)) {
      summaryBar.hidden = true;
      contentEl.replaceChildren(el("div", "loading", t.loadingTab));
      return;
    }

    const errMsg = errors.get(activeTab);
    if (errMsg) {
      summaryBar.hidden = true;
      const box = el("div", "error-box");
      box.appendChild(el("span", undefined, errMsg));
      const retryBtn = el("button", "btn-fix", t.retry);
      retryBtn.type = "button";
      retryBtn.addEventListener("click", () => runSingleTab(activeTab, currentUrl));
      box.appendChild(retryBtn);
      contentEl.replaceChildren(box);
      return;
    }

    const data = cache.get(activeTab);
    if (!data || data.mode === "empty") {
      summaryBar.hidden = true;
      const empty = el("div", "empty-state");
      empty.appendChild(el("p", "empty-title", t.emptyTitle));
      empty.appendChild(el("p", "empty-sub", t.emptySub));
      const chipsWrap = el("div", "quick-urls");
      for (const chipUrl of ["http://localhost:3000", "http://localhost:5173", "https://example.com"]) {
        const b = el("button", "chip", chipUrl.replace(/^https?:\/\//, ""));
        b.type = "button";
        b.addEventListener("click", () => {
          urlInput.value = chipUrl;
          runFullAudit(chipUrl);
        });
        chipsWrap.appendChild(b);
      }
      empty.appendChild(chipsWrap);
      contentEl.replaceChildren(empty);
      return;
    }

    const summary = data.summary ?? { critical: 0, warning: 0, pass: 0 };
    summaryBar.hidden = false;
    badgeCritical.textContent = `${summary.critical} ${t.critical}`;
    badgeWarning.textContent = `${summary.warning} ${t.warning}`;
    badgePass.textContent = `${summary.pass} ${t.passed}`;

    const tabScore = data.score ?? summary.score ?? 0;
    verdictText.textContent =
      tabScore >= 80 ? t.verdictGood : tabScore >= 50 ? t.verdictWarn : t.verdictBad;

    const nodes: HTMLElement[] = [];
    const detailsTable = renderStructuredDetails(activeTab, data);
    if (detailsTable) {
      nodes.push(el("div", "section-heading", t.detailsSection));
      nodes.push(detailsTable);
    }

    const findings = data.findings ?? [];
    if (findings.length > 0) {
      nodes.push(el("div", "section-heading", t.findingsSection));
      nodes.push(renderFindings(findings));
    } else if (!detailsTable) {
      nodes.push(el("div", "empty-state", t.noFindings));
    }

    contentEl.replaceChildren(...nodes);
  }

  async function runSingleTab(tab: TabId, url: string) {
    if (!url.trim()) return;
    loadingTabs.add(tab);
    errors.delete(tab);
    if (tab === activeTab) renderActiveTab();

    try {
      const res = await app.callServerTool({
        name: TAB_TO_TOOL[tab],
        arguments: { url: url.trim() },
      });
      const payload = (res.structuredContent ?? {}) as ToolPayload;
      if (res.isError && !payload.findings) {
        const textMsg = res.content?.find((c) => c.type === "text")?.text ?? "Tool error";
        errors.set(tab, textMsg);
      } else {
        cache.set(tab, payload);
      }
    } catch (err) {
      errors.set(tab, err instanceof Error ? err.message : String(err));
    } finally {
      loadingTabs.delete(tab);
      updateScoresUI();
      if (tab === activeTab) renderActiveTab();
    }
  }

  async function runFullAudit(url: string) {
    const trimmed = url.trim();
    if (!trimmed) return;
    currentUrl = trimmed;
    urlInput.value = trimmed;
    cache.clear();
    errors.clear();
    isScanning = true;
    scanBtn.disabled = true;
    scanBtn.textContent = I18N[lang].scanning;

    await Promise.allSettled(ALL_TABS.map((tab) => runSingleTab(tab, trimmed)));

    isScanning = false;
    scanBtn.disabled = false;
    scanBtn.textContent = I18N[lang].scan;
  }

  scanBtn.addEventListener("click", () => runFullAudit(urlInput.value));
  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runFullAudit(urlInput.value);
    }
  });

  langToggleBtn.addEventListener("click", () => {
    manualLangOverride = true;
    lang = lang === "en" ? "nl" : "en";
    applyLanguageUI();
  });

  tabButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab as TabId;
      if (!tab) return;
      activeTab = tab;
      tabButtons.forEach((b) => {
        const isAct = b === btn;
        b.classList.toggle("active", isAct);
        b.setAttribute("aria-selected", String(isAct));
      });
      renderActiveTab();
    });
  });

  quickChips.forEach((chip) => {
    chip.addEventListener("click", () => {
      const u = chip.dataset.url;
      if (u) runFullAudit(u);
    });
  });

  app.ontoolresult = (result) => {
    const payload = (result.structuredContent ?? {}) as ToolPayload;
    if (payload.url) {
      currentUrl = payload.url;
      urlInput.value = payload.url;
    }
    const toolToTab: Record<string, TabId> = {
      scan_page: "overview",
      check_ai_bots: "ai-bots",
      validate_schema: "schema",
      check_assets: "assets",
    };
    const tab = (payload.tool && toolToTab[payload.tool]) || "overview";
    cache.set(tab, payload);
    activeTab = tab;
    tabButtons.forEach((b) => {
      const isAct = b.dataset.tab === tab;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-selected", String(isAct));
    });
    renderActiveTab();
  };

  app.onhostcontextchanged = (ctx) => applyHostContext(ctx);

  app
    .connect()
    .then(() => applyHostContext(app.getHostContext()))
    .catch(() => {});

  applyLanguageUI();
}

document.addEventListener("DOMContentLoaded", boot);
