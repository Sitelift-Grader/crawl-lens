export interface RobotsRule {
  type: "allow" | "disallow";
  pattern: string;
}

export interface RobotsGroup {
  userAgents: string[];
  rules: RobotsRule[];
}

export interface ParsedRobots {
  groups: RobotsGroup[];
  sitemaps: string[];
}

export interface RobotsEvaluation {
  allowed: boolean;
  matchedAgent: string | null;
  matchedRule: RobotsRule | null;
}

export function parseRobotsTxt(content: string): ParsedRobots {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];

  let currentAgents: string[] = [];
  let currentRules: RobotsRule[] = [];
  let seenRuleInGroup = false;

  const flushGroup = () => {
    if (currentAgents.length > 0) {
      groups.push({ userAgents: currentAgents, rules: currentRules });
    }
    currentAgents = [];
    currentRules = [];
    seenRuleInGroup = false;
  };

  const lines = content.replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf("#");
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!line) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;

    const directive = line.slice(0, colonIdx).trim().toLowerCase();
    const value = line.slice(colonIdx + 1).trim();

    if (directive === "user-agent") {
      if (seenRuleInGroup) {
        flushGroup();
      }
      if (value) {
        currentAgents.push(value.toLowerCase());
      }
    } else if (directive === "allow" || directive === "disallow") {
      if (currentAgents.length > 0) {
        seenRuleInGroup = true;
        currentRules.push({ type: directive, pattern: value });
      }
    } else if (directive === "sitemap" && value) {
      sitemaps.push(value);
    }
  }

  flushGroup();
  return { groups, sitemaps };
}

function patternToRegex(pattern: string): RegExp {
  let regexStr = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      regexStr += ".*";
    } else if (ch === "$" && i === pattern.length - 1) {
      regexStr += "$";
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(regexStr);
}

export function evaluateRobots(
  content: string,
  userAgent: string,
  pathWithQuery: string
): RobotsEvaluation {
  const parsed = parseRobotsTxt(content);
  const targetAgent = userAgent.toLowerCase();
  const targetPath = pathWithQuery.startsWith("/")
    ? pathWithQuery
    : `/${pathWithQuery}`;

  // Specific product-token match takes priority over wildcard '*'
  let matchedAgent: string | null = null;
  let rules: RobotsRule[] = [];

  for (const group of parsed.groups) {
    for (const ua of group.userAgents) {
      if (ua !== "*" && targetAgent.includes(ua)) {
        if (!matchedAgent || ua.length > matchedAgent.length) {
          matchedAgent = ua;
          rules = [...group.rules];
        } else if (ua === matchedAgent) {
          rules.push(...group.rules);
        }
      }
    }
  }

  if (!matchedAgent) {
    const wildcardRules: RobotsRule[] = [];
    for (const group of parsed.groups) {
      if (group.userAgents.includes("*")) {
        matchedAgent = "*";
        wildcardRules.push(...group.rules);
      }
    }
    rules = wildcardRules;
  }

  if (!matchedAgent || rules.length === 0) {
    return { allowed: true, matchedAgent, matchedRule: null };
  }

  let bestRule: RobotsRule | null = null;
  let bestScore = -1;

  for (const rule of rules) {
    if (rule.pattern === "") {
      continue;
    }
    const re = patternToRegex(rule.pattern);
    if (!re.test(targetPath)) continue;

    const score = rule.pattern.length;
    if (
      score > bestScore ||
      (score === bestScore && rule.type === "allow" && bestRule?.type === "disallow")
    ) {
      bestScore = score;
      bestRule = rule;
    }
  }

  if (!bestRule) {
    return { allowed: true, matchedAgent, matchedRule: null };
  }

  return {
    allowed: bestRule.type === "allow",
    matchedAgent,
    matchedRule: bestRule,
  };
}
