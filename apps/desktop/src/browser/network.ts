import type { Session, WebContents } from "electron";
import { once } from "node:events";
import { createServer } from "node:net";
import { destination } from "./address";

export async function sink() {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw Error("Browser unavailable");
  return { port: bound.port, close: () => server.close() };
}

export async function pin(partition: Session, origin: string, port: number) {
  const url = new URL(origin);
  const endpoint = "127.0.0.1:" + (url.port || (url.protocol === "https:" ? 443 : 80));
  const proxy = "127.0.0.1:" + port;
  if (partition.getPreloadScripts().length) throw Error("Browser unavailable");
  await partition.setProxy({
    mode: "fixed_servers",
    proxyRules: "http://" + proxy,
    proxyBypassRules:
      "<-loopback>," +
      url.protocol +
      "//" +
      endpoint +
      "," +
      url.protocol.replace("http", "ws") +
      "//" +
      endpoint,
  });
  await partition.forceReloadProxyConfig();
  for (const target of [
    origin,
    origin.replace("http", "ws"),
    "https://" + proxy,
    "http://" + proxy,
    origin.replace(/^https?/, url.protocol === "https:" ? "http" : "https"),
  ]) {
    const expected =
      target === origin || target === origin.replace("http", "ws") ? "DIRECT" : "PROXY " + proxy;
    if ((await partition.resolveProxy(target)) !== expected) throw Error("Browser unavailable");
  }
}

const replaced = new Set([
  "connection-allowlist",
  "connection-allowlist-report-only",
  "report-to",
  "reporting-endpoints",
  "nel",
  "content-security-policy-report-only",
  "x-dns-prefetch-control",
  "link",
  "alt-svc",
  "cache-control",
  "speculation-rules",
  "refresh",
  "origin-trial",
  "accept-ch",
  "clear-site-data",
]);
export function restrictHeaders(headers: Record<string, string[]> = {}, origin: string) {
  const result: Record<string, string[]> = {};
  const policies: string[] = [];
  for (const [key, values] of Object.entries(headers)) {
    const name = key.toLowerCase();
    if (name === "content-security-policy")
      policies.push(
        ...values.map((value) => value.replace(/(^|[;,])\s*report-(?:uri|to)\b[^;,]*/gi, "$1")),
      );
    else if (!replaced.has(name)) result[key] = values;
  }
  policies.push(
    `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src ${origin} ${origin.replace("http", "ws")}; form-action ${origin}; frame-src ${origin}; object-src 'none'; worker-src 'none'; base-uri 'self'`,
  );
  return {
    ...result,
    "Content-Security-Policy": policies,
    "Connection-Allowlist": ["(response-origin)"],
    "X-DNS-Prefetch-Control": ["off"],
    "Cache-Control": ["no-store"],
  };
}
export function requests(
  partition: Session,
  origin: string,
  live: () => boolean,
  blocked: () => void,
) {
  partition.webRequest.onBeforeRequest((details, done) => {
    const cancel =
      !live() || !destination(details.url, origin, details.resourceType === "webSocket");
    if (cancel && details.resourceType === "mainFrame") blocked();
    done({ cancel });
  });
  partition.webRequest.onHeadersReceived((details, done) => {
    if (!live() || !destination(details.url, origin, details.resourceType === "webSocket"))
      return done({ cancel: true });
    done({ responseHeaders: restrictHeaders(details.responseHeaders, origin) });
  });
}
export function guard(
  wc: WebContents,
  allowed: (url: string) => boolean,
  report: (state: "blocked" | "certificate" | "login") => void,
) {
  const check = (event: Electron.Event & { url: string; isMainFrame: boolean }) => {
    if (!allowed(event.url)) {
      event.preventDefault();
      if (event.isMainFrame) report("blocked");
    }
  };
  wc.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !allowed(event.url)) {
      report("blocked");
    }
  });
  wc.on("will-navigate", check);
  wc.on("will-frame-navigate", check);
  wc.on("will-redirect", check);
  wc.on("login", (event, _details, _info, callback) => {
    event.preventDefault();
    callback();
    report("login");
  });
  wc.on("certificate-error", (event, _url, _error, _cert, callback) => {
    event.preventDefault();
    callback(false);
    report("certificate");
  });
  wc.on("select-client-certificate", (event, _url, _list, callback) => {
    event.preventDefault();
    // Electron accepts an omitted certificate to cancel selection, although its declaration requires one.
    Reflect.apply(callback, undefined, []);
    report("certificate");
  });
}

// Chromium can commit a network error before will-navigate. Cancel in the
// isolated world as well, while the previous document is still active.
export function keepDocument(wc: WebContents, blocked: () => void) {
  void wc
    .executeJavaScriptInIsolatedWorld(1001, [
      {
        code: `
          new Promise(resolve => navigation.addEventListener("navigate", event => {
            const url = new URL(event.destination.url)
            if (url.origin !== location.origin || url.protocol !== location.protocol ||
                url.username || url.password || url.href.length > 2048) {
              event.preventDefault()
              resolve(true)
            }
          }))
 `,
      },
    ])
    .then(
      (denied) => {
        if (denied) blocked();
      },
      () => {},
    );
}
