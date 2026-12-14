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
}

export function summarizeFindings(findings: Finding[]): SummaryCounts {
  let critical = 0;
  let warning = 0;
  let pass = 0;
  for (const f of findings) {
    if (f.severity === "critical") critical++;
    else if (f.severity === "warning") warning++;
    else pass++;
  }
  return { critical, warning, pass };
}

export function formatFindingsText(
  header: string,
  findings: Finding[],
  summary: SummaryCounts
): string {
  const lines: string[] = [
    header,
    `Samenvatting: ${summary.critical} kritiek | ${summary.warning} waarschuwing(en) | ${summary.pass} geslaagd`,
    "",
  ];

  const order: Severity[] = ["critical", "warning", "pass"];
  const labels: Record<Severity, string> = {
    critical: "[KRITIEK]",
    warning: "[WAARSCHUWING]",
    pass: "[OK]",
  };

  for (const sev of order) {
    const group = findings.filter((f) => f.severity === sev);
    for (const item of group) {
      lines.push(`${labels[sev]} ${item.title}: ${item.detail}`);
      if (item.fixHint && sev !== "pass") {
        lines.push(`  -> Fix: ${item.fixHint}`);
      }
    }
  }

  return lines.join("\n").trim();
}
