export interface RedirectHop {
  url: string;
  status: number;
  location?: string;
}

export type FetchErrorCode =
  | "timeout"
  | "dns"
  | "tls"
  | "connection_refused"
  | "too_many_redirects"
  | "invalid_url"
  | "network";

export interface FetchTraceError {
  code: FetchErrorCode;
  message: string;
}

export interface FetchTraceResult {
  ok: boolean;
  requestedUrl: string;
  finalUrl: string;
  status: number;
  headers: Record<string, string>;
  redirectChain: RedirectHop[];
  ttfbMs: number;
  body: string;
  bodyBytes: number;
  truncated: boolean;
  error?: FetchTraceError;
}

export interface FetchTraceOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  maxBodyBytes?: number;
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  skipBody?: boolean;
  countBytesOnly?: boolean;
}

const DEFAULT_UA =
  "CrawlLens/0.2 (+https://github.com/Sitelift-Grader/crawl-lens)";

function isLoopbackOrPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0.0.0.0") {
    return true;
  }
  if (/^127\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(h)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)) return true;
  return false;
}

function isBlockedMetadataOrLinkLocal(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "metadata.google.internal" || h === "metadata.goog" || h === "fd00:ec2::254") {
    return true;
  }
  if (/^169\.254\.\d+\.\d+$/.test(h)) return true;
  if (h.startsWith("fe80:")) return true;
  return false;
}

export function assertSafeUrl(raw: string, initialWasLocal?: boolean): URL {
  const parsed = new URL(raw);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Only http:// and https:// are supported (got ${parsed.protocol}).`);
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs with embedded credentials are not allowed.");
  }
  if (isBlockedMetadataOrLinkLocal(parsed.hostname)) {
    throw new Error(`Blocked link-local or metadata host: ${parsed.hostname}`);
  }
  if (initialWasLocal === false && isLoopbackOrPrivateHost(parsed.hostname)) {
    throw new Error(`Redirect from public URL to private/loopback host is blocked: ${parsed.hostname}`);
  }
  return parsed;
}

export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("URL cannot be empty.");
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(candidate);
    candidate = `${isLocal ? "http" : "https"}://${candidate}`;
  }

  const parsed = assertSafeUrl(candidate);
  return parsed.toString();
}

function classifyError(err: unknown): FetchTraceError {
  const msg = err instanceof Error ? err.message : String(err);
  const cause =
    err instanceof Error && "cause" in err && err.cause
      ? String((err.cause as { code?: string; message?: string }).code ?? (err.cause as Error).message ?? "")
      : "";
  const combined = `${msg} ${cause}`.toLowerCase();

  if (
    (err instanceof Error && err.name === "AbortError") ||
    combined.includes("abort") ||
    combined.includes("timeout")
  ) {
    return { code: "timeout", message: "Request timeout overschreden." };
  }
  if (combined.includes("econnrefused")) {
    return { code: "connection_refused", message: "Verbinding geweigerd (draait de server?)." };
  }
  if (combined.includes("enotfound") || combined.includes("eai_again")) {
    return { code: "dns", message: "Domeinnaam niet gevonden (DNS-fout)." };
  }
  if (
    combined.includes("cert") ||
    combined.includes("ssl") ||
    combined.includes("tls") ||
    combined.includes("self-signed") ||
    combined.includes("unable_to_verify")
  ) {
    return { code: "tls", message: `SSL/TLS-certificaatfout: ${msg}` };
  }
  return { code: "network", message: msg };
}

export async function fetchWithTrace(
  rawUrl: string,
  opts: FetchTraceOptions = {}
): Promise<FetchTraceResult> {
  let currentUrl: string;
  try {
    currentUrl = normalizeUrl(rawUrl);
  } catch (err) {
    return {
      ok: false,
      requestedUrl: rawUrl,
      finalUrl: rawUrl,
      status: 0,
      headers: {},
      redirectChain: [],
      ttfbMs: 0,
      body: "",
      bodyBytes: 0,
      truncated: false,
      error: {
        code: "invalid_url",
        message: err instanceof Error ? err.message : "Ongeldige URL.",
      },
    };
  }

  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxRedirects = opts.maxRedirects ?? 10;
  const maxBodyBytes = opts.maxBodyBytes ?? 2 * 1024 * 1024;
  const method = opts.method ?? "GET";
  const skipBody = opts.skipBody ?? method === "HEAD";
  const countBytesOnly = opts.countBytesOnly ?? false;
  const initialWasLocal = isLoopbackOrPrivateHost(new URL(currentUrl).hostname);

  const redirectChain: RedirectHop[] = [];
  const start = performance.now();
  const deadline = start + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remainingMs = Math.max(1, Math.round(deadline - performance.now()));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remainingMs);

    try {
      const res = await fetch(currentUrl, {
        method,
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "user-agent": DEFAULT_UA,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          ...opts.headers,
        },
      });

      const ttfbMs = Math.round(performance.now() - start);
      const headers: Record<string, string> = {};
      res.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });

      const isRedirect =
        res.status >= 300 && res.status < 400 && Boolean(headers["location"]);

      if (isRedirect) {
        await res.body?.cancel().catch(() => {});
        clearTimeout(timer);

        if (hop === maxRedirects) {
          return {
            ok: false,
            requestedUrl: rawUrl,
            finalUrl: currentUrl,
            status: res.status,
            headers,
            redirectChain,
            ttfbMs,
            body: "",
            bodyBytes: 0,
            truncated: false,
            error: {
              code: "too_many_redirects",
              message: `Te veel redirects (>${maxRedirects}).`,
            },
          };
        }

        let nextUrl: string;
        try {
          nextUrl = assertSafeUrl(
            new URL(headers["location"], currentUrl).toString(),
            initialWasLocal
          ).toString();
        } catch (err) {
          return {
            ok: false,
            requestedUrl: rawUrl,
            finalUrl: currentUrl,
            status: res.status,
            headers,
            redirectChain,
            ttfbMs,
            body: "",
            bodyBytes: 0,
            truncated: false,
            error: {
              code: "invalid_url",
              message: err instanceof Error ? err.message : "Blocked redirect target.",
            },
          };
        }
        redirectChain.push({
          url: currentUrl,
          status: res.status,
          location: nextUrl,
        });
        currentUrl = nextUrl;
        continue;
      }

      if (skipBody || !res.body) {
        await res.body?.cancel().catch(() => {});
        clearTimeout(timer);
        return {
          ok: res.status >= 200 && res.status < 400,
          requestedUrl: rawUrl,
          finalUrl: currentUrl,
          status: res.status,
          headers,
          redirectChain,
          ttfbMs,
          body: "",
          bodyBytes: 0,
          truncated: false,
        };
      }

      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      let truncated = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        if (totalBytes + value.byteLength > maxBodyBytes) {
          const remaining = maxBodyBytes - totalBytes;
          if (remaining > 0) {
            chunks.push(value.subarray(0, remaining));
            totalBytes += remaining;
          }
          truncated = true;
          await reader.cancel().catch(() => {});
          break;
        }
        if (!countBytesOnly) {
          chunks.push(value);
        }
        totalBytes += value.byteLength;
      }

      clearTimeout(timer);

      let body = "";
      if (!countBytesOnly) {
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        body = new TextDecoder("utf-8", { fatal: false }).decode(merged);
      }

      return {
        ok: res.status >= 200 && res.status < 400,
        requestedUrl: rawUrl,
        finalUrl: currentUrl,
        status: res.status,
        headers,
        redirectChain,
        ttfbMs,
        body,
        bodyBytes: totalBytes,
        truncated,
      };
    } catch (err) {
      clearTimeout(timer);
      return {
        ok: false,
        requestedUrl: rawUrl,
        finalUrl: currentUrl,
        status: 0,
        headers: {},
        redirectChain,
        ttfbMs: Math.round(performance.now() - start),
        body: "",
        bodyBytes: 0,
        truncated: false,
        error: classifyError(err),
      };
    }
  }

  return {
    ok: false,
    requestedUrl: rawUrl,
    finalUrl: currentUrl,
    status: 0,
    headers: {},
    redirectChain,
    ttfbMs: Math.round(performance.now() - start),
    body: "",
    bodyBytes: 0,
    truncated: false,
    error: {
      code: "too_many_redirects",
      message: `Te veel redirects (>${maxRedirects}).`,
    },
  };
}
