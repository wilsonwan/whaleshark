import { app, protocol, session, WebContentsView, type Session } from "electron";
import { randomBytes } from "node:crypto";

const scheme = "whaleshark-page";

export function registerPageScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true } }]);
}

export function pageResponse(html: string) {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
      "Connection-Allowlist": "()",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-DNS-Prefetch-Control": "off",
      "Cache-Control": "no-store",
    },
  });
}

export function servePages(partition: Session, respond = pageResponse) {
  const pending = new Map<string, string>();
  partition.protocol.handle(scheme, ({ url }) => {
    const html = pending.get(url);
    if (html === undefined) return new Response(null, { status: 404 });
    pending.delete(url);
    return respond(html);
  });
  return (html: string) => {
    const url = scheme + "://" + randomBytes(16).toString("hex") + "/";
    pending.set(url, html);
    return { url, discard: () => pending.delete(url) };
  };
}

export async function setPageProxy(partition: Session) {
  await partition.setProxy({
    mode: "fixed_servers",
    proxyRules: "http://127.0.0.1:1",
    proxyBypassRules: "<-loopback>",
  });
  await partition.forceReloadProxyConfig();
  for (const url of ["https://example.test/", "ws://example.test/", "http://127.0.0.1/"]) {
    if ((await partition.resolveProxy(url)) !== "PROXY 127.0.0.1:1")
      throw new Error("Pages cannot be shown safely by this build.");
  }
}

export async function preparePages() {
  const partition = session.fromPartition("agent-pages");
  if (partition.getPreloadScripts().length)
    throw new Error("Pages cannot be shown safely by this build.");
  await setPageProxy(partition);
  restrictPageSession(partition);
  return { partition, serve: servePages(partition) };
}

export function restrictPageSession(partition: Session) {
  partition.setPermissionCheckHandler(() => false);
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  partition.setDevicePermissionHandler(() => false);
  partition.setDisplayMediaRequestHandler((_request, callback) => callback(null));
  partition.on("select-hid-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  partition.on("select-serial-port", (event, _ports, _contents, callback) => {
    event.preventDefault();
    callback("");
  });
  partition.on("select-usb-device", (event, _details, callback) => {
    event.preventDefault();
    callback();
  });
  partition.on("will-download", (event) => event.preventDefault());
}

export function isolatedView(partition: Session) {
  const view = new WebContentsView({
    webPreferences: {
      session: partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      plugins: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      disableDialogs: true,
      autoplayPolicy: "user-gesture-required",
      disableWakeLocks: true,
      focusOnNavigation: false,
      devTools: !app.isPackaged,
    },
  });
  view.setBackgroundColor("#ffffff");
  const contents = view.webContents;
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  return view;
}

export function pageView(partition: Session) {
  const view = isolatedView(partition);
  const contents = view.webContents;
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  return view;
}

export async function suppressLinks(contents: Electron.WebContents) {
  await contents.executeJavaScriptInIsolatedWorld(
    1001,
    [
      {
        code: `
    (() => {
      const cancel = event => {
        const link = event.composedPath().find(node => node.matches?.("a[href],area[href]"));
        if (link && !link.getAttribute("href").startsWith("#")) event.preventDefault();
      };
      window.addEventListener("click", cancel, true);
      window.addEventListener("auxclick", cancel, true);
    })()
  `,
      },
    ],
    false,
  );
}
