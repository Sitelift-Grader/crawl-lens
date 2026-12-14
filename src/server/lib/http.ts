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
}

const DEFAULT_UA =
  "CrawlLens/0.1 (+https://github.com/Sitelift-Grader/crawl-lens)";

export function normalizeUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error("URL mag niet leeg zijn.");
  }

  let candidate = trimmed;
  if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//.test(candidate)) {
    const isLocal =
      candidate.startsWith("localhost") ||
      candidate.startsWith("127.0.0.1") ||
      candidate.startsWith("[::1]");
    candidate = `${isLocal ? "http" : "https"}://${candidate}`;
  }

  const parsed = new URL(candidate);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Alleen http:// en https:// worden ondersteund (kreeg ${parsed.protocol}).`);
  }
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

  const redirectChain: RedirectHop[] = [];
  const start = performance.now();

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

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

        const nextUrl = new URL(headers["location"], currentUrl).toString();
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
        chunks.push(value);
        totalBytes += value.byteLength;
      }

      clearTimeout(timer);

      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      const body = new TextDecoder("utf-8", { fatal: false }).decode(merged);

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
