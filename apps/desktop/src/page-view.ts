import { visualBaseStyle, type VisualStyle } from "@whaleshark/protocol";
import {
  app,
  BaseWindow,
  protocol,
  session,
  WebContentsView,
  type Session,
  type WebContents,
  type WebPreferences,
} from "electron";
import { randomBytes } from "node:crypto";

export const pageScheme = "whaleshark-page";
export const pagePartition = "agent-pages";
/** The isolated world the app's own code runs in, which the page's scripts cannot reach. */
const appWorld = 1001;

export function registerPageScheme() {
  protocol.registerSchemesAsPrivileged([{ scheme: pageScheme, privileges: { standard: true } }]);
}

export function pageResponse(body: BodyInit) {
  return new Response(body, {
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
  const pending = new Map<string, BodyInit>();
  partition.protocol.handle(pageScheme, ({ url }) => {
    const body = pending.get(url);
    if (body === undefined) return new Response(null, { status: 404 });
    pending.delete(url);
    return respond(body);
  });
  return (body: BodyInit) => {
    const url = pageScheme + "://" + randomBytes(16).toString("hex") + "/";
    pending.set(url, body);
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
  const partition = session.fromPartition(pagePartition);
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

function isolatedPreferences(partition: Session): WebPreferences {
  return {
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
  };
}

function restrictContents(contents: WebContents) {
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.on("select-bluetooth-device", (event, _devices, callback) => {
    event.preventDefault();
    callback("");
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
}

/** Keeps the page's contents where they are, and off everything that is not its own. */
export function restrictPage(contents: WebContents) {
  restrictContents(contents);
  contents.on("will-frame-navigate", (event) => event.preventDefault());
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
}

/** Electron reads this preference for every kind of contents, though its types leave it out. */
const noPopups = { disablePopups: true };

/**
  Holds a page that nobody sees, at a size in CSS pixels. Its window is never shown, and gives the
  page its `innerWidth` from the start, which Chromium does not do for a sandboxed page without one.
*/
export function unseenView(partition: Session, width: number, height: number) {
  const view = new WebContentsView({
    webPreferences: {
      ...isolatedPreferences(partition),
      ...noPopups,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      enablePreferredSizeMode: true,
      offscreen: true,
      transparent: true,
    },
  });
  restrictPage(view.webContents);
  const window = new BaseWindow({
    show: false,
    frame: false,
    focusable: false,
    skipTaskbar: true,
    useContentSize: true,
    width,
    height,
  });
  window.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width, height });
  return { view, window };
}

export function isolatedView(partition: Session) {
  const view = new WebContentsView({
    webPreferences: {
      ...isolatedPreferences(partition),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  view.setBackgroundColor("#ffffff");
  restrictContents(view.webContents);
  return view;
}

/**
  Lets the shell show a page inside its own document. `claim` gives what to do with the contents
  made for an address, or nothing to refuse it. Everything else the shell asks for is replaced.
*/
export function hostPages(
  shell: WebContents,
  partition: () => Session | undefined,
  claim: (url: string) => ((contents: WebContents) => void) | undefined,
) {
  shell.on("will-attach-webview", (event, preferences, params) => {
    const pages = partition();
    const bind = params.partition === pagePartition && pages && claim(params.src);
    if (!bind) {
      event.preventDefault();
      return;
    }
    const given = preferences as Record<string, unknown>;
    for (const name of Object.keys(given)) delete given[name];
    Object.assign(given, isolatedPreferences(pages), {
      ...noPopups,
      enablePreferredSizeMode: true,
      transparent: true,
    });
    // Electron makes the contents as soon as this listener returns, before it loads anything.
    const created = (_event: unknown, contents: WebContents) => {
      if (contents.getType() !== "webview") return;
      stop();
      restrictPage(contents);
      bind(contents);
    };
    const stop = () => app.off("web-contents-created", created);
    app.on("web-contents-created", created);
    setImmediate(stop);
  });
}

const styleMark = "data-whaleshark-style";

/**
  Puts the app's style before anything of the page, which also keeps every page out of quirks mode.
  The page's own content follows once `prepared` settles.
*/
export function styledPage(
  html: string,
  style: VisualStyle | undefined,
  prepared: Promise<unknown>,
) {
  const start = `<!doctype html><style ${styleMark}>${style ? visualBaseStyle(style) : ""}</style>`;
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(start));
      await prepared.catch(() => {});
      controller.enqueue(encoder.encode(html));
      controller.close();
    },
  });
}

export async function inAppWorld(contents: WebContents, code: string): Promise<unknown> {
  return contents.executeJavaScriptInIsolatedWorld(appWorld, [{ code }], false);
}

export async function restylePage(contents: WebContents, style: VisualStyle) {
  await inAppWorld(
    contents,
    `{const style=document.querySelector("style[${styleMark}]");if(style)style.textContent=${JSON.stringify(visualBaseStyle(style))}}`,
  );
}

/** Makes `prefers-color-scheme` in the page say what the app shows, not what the system prefers. */
export async function showScheme(contents: WebContents, scheme: VisualStyle["scheme"]) {
  if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
  await contents.debugger.sendCommand("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
}

/** Settles once the page's own thread has answered, so it never settles while the page hangs. */
export async function answers(contents: WebContents) {
  await inAppWorld(contents, "0");
}

/**
  Makes the page as tall as its content and stops it from scrolling up and down by itself. Styles
  of this origin win over the page's own.
*/
export const replyStyle =
  "html{overflow-y:hidden!important;height:auto!important;min-height:0!important}body{min-height:0!important}";

/** Shows the page from its start, and remembers how far it was scrolled. */
export async function showStart(contents: WebContents) {
  await inAppWorld(contents, 'globalThis.scrolled=scrollY;scrollTo({top:0,behavior:"instant"})');
}

/** Scrolls back to where the page was before `showStart`. */
export async function showScrolled(contents: WebContents) {
  await inAppWorld(contents, 'scrollTo({top:globalThis.scrolled??0,behavior:"instant"})');
}

export async function suppressLinks(contents: WebContents) {
  await inAppWorld(
    contents,
    `
    (() => {
      const cancel = event => {
        const link = event.composedPath().find(node => node.matches?.("a[href],area[href]"));
        if (link && !link.getAttribute("href").startsWith("#")) event.preventDefault();
      };
      window.addEventListener("click", cancel, true);
      window.addEventListener("auxclick", cancel, true);
    })()
  `,
  );
}
