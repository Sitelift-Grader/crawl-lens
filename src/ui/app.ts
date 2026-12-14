import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type Severity = "critical" | "warning" | "pass";
type TabId = "overview" | "ai-bots" | "schema" | "assets";

interface Finding {
  id: string;
  severity: Severity;
  category: TabId;
  title: string;
  detail: string;
  fixHint?: string;
}

interface SummaryCounts {
  critical: number;
  warning: number;
  pass: number;
}

interface ToolPayload {
  tool: "scan_page" | "check_ai_bots" | "validate_schema" | "check_assets";
  mode?: "empty";
  url: string;
  finalUrl?: string;
  status?: number;
  ttfbMs?: number;
  summary: SummaryCounts;
  findings: Finding[];
}

const TOOL_FOR_TAB: Record<TabId, ToolPayload["tool"]> = {
  overview: "scan_page",
  "ai-bots": "check_ai_bots",
  schema: "validate_schema",
  assets: "check_assets",
};

const TAB_FOR_TOOL: Record<ToolPayload["tool"], TabId> = {
  scan_page: "overview",
  check_ai_bots: "ai-bots",
  validate_schema: "schema",
  check_assets: "assets",
};

function boot() {
  const urlInput = document.getElementById("url-input") as HTMLInputElement | null;
  const scanBtn = document.getElementById("scan-btn") as HTMLButtonElement | null;
  const statusPill = document.getElementById("status-pill");
  const ttfbPill = document.getElementById("ttfb-pill");
  const countCritical = document.getElementById("count-critical");
  const countWarning = document.getElementById("count-warning");
  const countPass = document.getElementById("count-pass");
  const contentEl = document.getElementById("content");
  const tabButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".tab"));

  if (
    !urlInput ||
    !scanBtn ||
    !statusPill ||
    !ttfbPill ||
    !countCritical ||
    !countWarning ||
    !countPass ||
    !contentEl
  ) {
    return;
  }

  const app = new App({ name: "Crawl Lens", version: "0.1.0" }, {});

  let activeTab: TabId = "overview";
  let currentUrl = "";
  let loading = false;
  let errorMessage = "";
  let connected = false;
  const cache = new Map<TabId, ToolPayload>();

  function setActiveTab(tab: TabId) {
    activeTab = tab;
    for (const btn of tabButtons) {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    }
  }

  function updateTopbar() {
    const overview = cache.get("overview");
    const active = cache.get(activeTab) ?? overview;

    statusPill!.textContent = overview?.status ? `HTTP ${overview.status}` : "HTTP -";
    ttfbPill!.textContent =
      typeof overview?.ttfbMs === "number" && overview.ttfbMs > 0
        ? `${overview.ttfbMs} ms`
        : "- ms";

    const sum = active?.summary ?? { critical: 0, warning: 0, pass: 0 };
    countCritical!.textContent = `${sum.critical} kritiek`;
    countWarning!.textContent = `${sum.warning} waarschuwing`;
    countPass!.textContent = `${sum.pass} ok`;
  }

  function renderEmptyState() {
    contentEl!.innerHTML = "";
    const box = document.createElement("div");
    box.className = "empty-state";

    const p = document.createElement("p");
    p.textContent = "Vul hierboven een website in (bijv. rijcoach.com) en klik op Scan, of kies een snelle check:";
    box.appendChild(p);

    const row = document.createElement("div");
    row.className = "quick-urls";
    for (const preset of ["http://localhost:3000", "http://localhost:5173", "https://rijcoach.com"]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.textContent = preset;
      btn.addEventListener("click", () => {
        urlInput!.value = preset;
        void runToolForTab("overview", preset);
      });
      row.appendChild(btn);
    }
    box.appendChild(row);
    contentEl!.appendChild(box);
  }

  function renderFindings(payload: ToolPayload) {
    contentEl!.innerHTML = "";

    if (payload.findings.length === 0) {
      renderEmptyState();
      return;
    }

    const caps = app.getHostCapabilities();
    const canMessage = Boolean(caps?.message);

    for (const f of payload.findings) {
      const card = document.createElement("div");
      card.className = "card";

      const head = document.createElement("div");
      head.className = "card-head";

      const title = document.createElement("span");
      title.className = "card-title";
      title.textContent = f.title;

      const badge = document.createElement("span");
      badge.className = `badge badge-${f.severity}`;
      badge.textContent =
        f.severity === "critical" ? "Kritiek" : f.severity === "warning" ? "Waarschuwing" : "OK";

      head.appendChild(title);
      head.appendChild(badge);
      card.appendChild(head);

      const detail = document.createElement("div");
      detail.className = "card-detail";
      detail.textContent = f.detail;
      card.appendChild(detail);

      if (f.fixHint && f.severity !== "pass" && canMessage) {
        const actions = document.createElement("div");
        actions.className = "card-actions";

        const fixBtn = document.createElement("button");
        fixBtn.type = "button";
        fixBtn.className = "btn";
        fixBtn.textContent = "Fix in code";
        fixBtn.addEventListener("click", async () => {
          fixBtn.disabled = true;
          try {
            await app.sendMessage({
              role: "user",
              content: [
                {
                  type: "text",
                  text: `Los dit Crawl Lens probleem op voor ${currentUrl || payload.url}:\n- Probleem: ${f.title}\n- Detail: ${f.detail}\n- Advies: ${f.fixHint}`,
                },
              ],
            });
          } finally {
            fixBtn.disabled = false;
          }
        });

        actions.appendChild(fixBtn);
        card.appendChild(actions);
      }

      contentEl!.appendChild(card);
    }
  }

  function render() {
    updateTopbar();
    if (loading) {
      contentEl!.innerHTML = "";
      const msg = document.createElement("div");
      msg.className = "empty-state";
      msg.textContent = `Bezig met scannen van ${currentUrl || urlInput!.value}...`;
      contentEl!.appendChild(msg);
      return;
    }

    if (errorMessage) {
      contentEl!.innerHTML = "";
      const card = document.createElement("div");
      card.className = "card";
      const title = document.createElement("div");
      title.className = "card-title";
      title.textContent = "Scan kon niet worden uitgevoerd";
      const detail = document.createElement("div");
      detail.className = "card-detail";
      detail.textContent = errorMessage;
      card.appendChild(title);
      card.appendChild(detail);
      contentEl!.appendChild(card);
      return;
    }

    const data = cache.get(activeTab);
    if (!data || data.mode === "empty") {
      renderEmptyState();
      return;
    }

    renderFindings(data);
  }

  async function runToolForTab(tab: TabId, url: string) {
    const trimmed = url.trim();
    if (!trimmed) return;

    if (!connected) {
      errorMessage = "Verbinding met Antigravity MCP-server wordt nog opgezet. Probeer over 1 seconde opnieuw.";
      render();
      return;
    }

    if (trimmed !== currentUrl) {
      cache.clear();
      currentUrl = trimmed;
    }

    errorMessage = "";
    setActiveTab(tab);
    loading = true;
    render();

    try {
      const res = await app.callServerTool({
        name: TOOL_FOR_TAB[tab],
        arguments: { url: trimmed },
      });
      const sc = res.structuredContent as unknown as ToolPayload | undefined;
      if (sc && sc.tool) {
        cache.set(tab, sc);
        if (sc.finalUrl || sc.url) {
          currentUrl = sc.finalUrl || sc.url;
          urlInput!.value = currentUrl;
        }
      } else {
        errorMessage = "Geen gestructureerd resultaat ontvangen van de server.";
      }
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      loading = false;
      render();
    }
  }

  for (const btn of tabButtons) {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.tab as TabId;
      setActiveTab(tab);
      if (!cache.has(tab) && currentUrl) {
        void runToolForTab(tab, currentUrl);
      } else {
        render();
      }
    });
  }

  scanBtn.addEventListener("click", () => {
    const target = urlInput.value.trim();
    if (!target) return;
    void runToolForTab(activeTab, target);
  });

  urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const target = urlInput.value.trim();
      if (!target) return;
      void runToolForTab(activeTab, target);
    }
  });

  app.ontoolinput = ({ arguments: args }) => {
    const url = typeof args?.url === "string" ? args.url : "";
    if (url) {
      errorMessage = "";
      currentUrl = url;
      urlInput.value = url;
      loading = true;
      render();
    }
  };

  app.ontoolresult = (result) => {
    loading = false;
    errorMessage = "";
    const sc = result.structuredContent as unknown as ToolPayload | undefined;
    if (sc && sc.tool) {
      const tab = TAB_FOR_TOOL[sc.tool];
      if (sc.url && sc.url !== currentUrl && sc.mode !== "empty") {
        cache.clear();
        currentUrl = sc.finalUrl || sc.url;
        urlInput.value = currentUrl;
      }
      cache.set(tab, sc);
      setActiveTab(tab);
    }
    render();
  };

  app.ontoolcancelled = () => {
    loading = false;
    render();
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  // Render initial UI immediately so the pane is never blank
  render();

  void app
    .connect()
    .then(() => {
      connected = true;
      const ctx = app.getHostContext();
      if (ctx?.theme) applyDocumentTheme(ctx.theme);
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      render();
    })
    .catch((err) => {
      errorMessage = `Kan geen verbinding maken met Antigravity host: ${err instanceof Error ? err.message : String(err)}`;
      render();
    });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot, { once: true });
} else {
  boot();
}
