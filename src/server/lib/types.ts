export type Severity = "critical" | "warning" | "pass";

export type Category = "overview" | "ai-bots" | "schema" | "assets";

export interface Finding {
  id: string;
  severity: Severity;
  category: Category;
  title: string;
  detail: string;
  fixHint?: string;
}

export interface SummaryCounts {
  critical: number;
  warning: number;
  pass: number;
  score: number;
}

export interface ScoreOptions {
  fatal?: boolean;
  cap?: number;
}

export function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function summarizeFindings(
  findings: Finding[],
  options?: ScoreOptions
): SummaryCounts {
  let critical = 0;
  let warning = 0;
  let pass = 0;
  for (const f of findings) {
    if (f.severity === "critical") critical++;
    else if (f.severity === "warning") warning++;
    else pass++;
  }

  let score = options?.fatal ? 0 : clampScore(100 - critical * 20 - warning * 7);
  if (options?.cap !== undefined) {
    score = Math.min(score, clampScore(options.cap));
  }

  return { critical, warning, pass, score };
}

// Strip ANSI escape sequences and C0/DEL control characters for safe CLI output.
// eslint-disable-next-line no-control-regex
const ANSI_AND_CTRL_RE = /\x1B\[[0-?]*[ -/]*[@-~]|[\x00-\x1F\x7F]/g;

export function sanitizeText(input: string): string {
  return input.replace(ANSI_AND_CTRL_RE, " ").replace(/\s+/g, " ").trim();
}

export function formatFindingsText(
  header: string,
  findings: Finding[],
  summary: SummaryCounts
): string {
  const lines: string[] = [
    sanitizeText(header),
    `Score: ${summary.score}/100 | Summary: ${summary.critical} critical | ${summary.warning} warning(s) | ${summary.pass} passed`,
    "",
  ];

  const order: Severity[] = ["critical", "warning", "pass"];
  const labels: Record<Severity, string> = {
    critical: "[CRITICAL]",
    warning: "[WARNING]",
    pass: "[OK]",
  };

  for (const sev of order) {
    const group = findings.filter((f) => f.severity === sev);
    for (const item of group) {
      lines.push(`${labels[sev]} ${sanitizeText(item.title)}: ${sanitizeText(item.detail)}`);
      if (item.fixHint && sev !== "pass") {
        lines.push(`  -> Fix: ${sanitizeText(item.fixHint)}`);
      }
    }
  }

  return lines.join("\n").trim();
}
