import {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  session,
  type IpcMainEvent,
  type Rectangle,
} from "electron";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { smokeSteps } from "./smoke-timing";
import { fromOwnPage } from "./window-controls";

/** True for a request the smoke check allows: the app's own files and nothing remote. */
export function isLocalRequest(url: string) {
  return url.startsWith("file:") || url.startsWith("devtools:");
}

/**
  The colours of a picture as `rgb(r, g, b)`, the most common first, from its bytes: blue, green,
  red and alpha for each pixel.
*/
export function coloursIn(bitmap: Buffer) {
  const counts = new Map<string, number>();
  for (let at = 0; at + 4 <= bitmap.length; at += 4) {
    const colour = `rgb(${bitmap[at + 2]}, ${bitmap[at + 1]}, ${bitmap[at]})`;
    counts.set(colour, (counts.get(colour) ?? 0) + 1);
  }
  return [...counts].sort(([, a], [, b]) => b - a).map(([colour]) => colour);
}

/**
  What Chromium reports in a page that the app only parses, to clean it, though none of it takes
  effect there: `<base>`, and scripts in attributes.
*/
const parserReports = ["base-uri", "script-src-attr"];

/** What reached a small server on this computer, which nothing in the app may ask for anything. */
export interface Visits {
  address: string;
  connections: number;
  requests: string[];
}

export async function countVisits(): Promise<Visits> {
  const visits: Visits = { address: "", connections: 0, requests: [] };
  const server = createServer((request, response) => {
    visits.requests.push(request.url ?? "");
    response.end();
  });
  server.on("connection", () => visits.connections++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  visits.address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await fetch(`${visits.address}/counted`, { headers: { connection: "close" } });
  if (visits.connections !== 1 || visits.requests.join() !== "/counted")
    throw new Error("The server for the closed page does not count");
  visits.connections = 0;
  visits.requests = [];
  return visits;
}

export interface SmokeOptions {
  project: string;
  /** The path of the HTML file that the check opens. */
  pageFile: string;
  machineName: () => string | undefined;
  clientVersion?: string;
  label: string;
  /** What a window that the page opens for itself can reach and must not. */
  ownWindowProblem: () => Promise<string | undefined>;
  fail: (reason: string) => void;
  pass: () => void;
}

export function installSmokeChecks(
  window: BrowserWindow,
  {
    project,
    pageFile,
    machineName,
    clientVersion,
    label,
    ownWindowProblem,
    fail,
    pass,
  }: SmokeOptions,
) {
  session.defaultSession.webRequest.onBeforeRequest((details, respond) => {
    if (isLocalRequest(details.url)) respond({});
    else {
      respond({ cancel: true });
      fail(`Request left the app: ${details.url}`);
    }
  });
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  const step = smokeSteps(app.getPath("userData"), fail);
  step("Shell", clientVersion === undefined ? undefined : 120_000);
  let isCleaning = false;
  ipcMain.on("smoke-step", (event, name: string) => {
    if (!own(event)) return;
    isCleaning = name === "Files";
    step(name);
  });
  ipcMain.on("smoke-wait", (event, what: string) => {
    if (own(event)) step.waitFor(what);
  });
  ipcMain.on("csp-violation", (event, directive: string, uri: string) => {
    if (own(event) && !(isCleaning && parserReports.includes(directive)))
      fail(`CSP violation: ${directive} ${uri}`);
  });
  ipcMain.handle("smoke-color-scheme", (event, scheme: unknown) => {
    if (!own(event)) return;
    if (scheme !== "light" && scheme !== "dark") throw new Error("Unknown colour scheme");
    nativeTheme.themeSource = scheme;
  });
  ipcMain.handle("smoke-hover", (event, x: unknown, y: unknown) => {
    if (!own(event) || typeof x !== "number" || typeof y !== "number") return;
    window.webContents.sendInputEvent({ type: "mouseMove", x: Math.round(x), y: Math.round(y) });
  });
  ipcMain.handle("smoke-press", async (event, x: unknown, y: unknown) => {
    if (!own(event) || typeof x !== "number" || typeof y !== "number") return;
    // `sendInputEvent` never gives a press to a frame that has its own process.
    const { debugger: tools } = window.webContents;
    if (!tools.isAttached()) tools.attach();
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await tools.sendCommand("Input.dispatchMouseEvent", {
        type,
        x: Math.round(x),
        y: Math.round(y),
        ...(type !== "mouseMoved" && { button: "left", clickCount: 1 }),
      });
  });
  let visits: Visits | undefined;
  ipcMain.handle("smoke-visits", async (event) => {
    if (!own(event)) return;
    visits ??= await countVisits();
    return { ...visits, windows: BrowserWindow.getAllWindows().length };
  });
  ipcMain.handle("smoke-page", async (event, text: unknown) => {
    if (own(event) && typeof text === "string") await writeFile(pageFile, text);
  });
  ipcMain.handle("smoke-colours", async (event, area: Rectangle) => {
    if (!own(event)) return;
    return coloursIn((await window.webContents.capturePage(area)).toBitmap());
  });
  ipcMain.handle("smoke-project", (event) => (own(event) ? project : undefined));
  ipcMain.handle("smoke-machine-name", (event) => (own(event) ? machineName() : undefined));
  ipcMain.on("smoke-failed", (event, reason: string) => {
    if (own(event)) fail(`Smoke check failed: ${reason}`);
  });
  ipcMain.on("smoke-passed", (event, badge: unknown) => {
    if (!own(event)) return;
    step("Desktop bridge");
    const expected = process.env.WHALESHARK_SMOKE_SANDBOX;
    if (expected && app.commandLine.hasSwitch("no-sandbox") !== (expected === "off"))
      return fail("Unexpected Chromium sandbox state");
    if (badge !== label) return fail("Wrong instance badge");
    if (clientVersion !== undefined) {
      void window.webContents
        .executeJavaScript(`(async () => {
        const api = window.whaleshark;
        const machines = await api.machines.list();
        return api.platform === "windows" && api.localServer === false &&
          Array.isArray(machines) && machines.length === 0 && await api.machines.chosen() === null &&
          !("carriedServer" in api) && !("install" in api.server) &&
          typeof await api.notifications.supported() === "boolean" && api.app.version;
      })()`)
        .then(
          (version: unknown) =>
            version === clientVersion ? checkOwnWindow() : fail("Unexpected Windows bridge"),
          () => fail("Could not read the Windows bridge"),
        );
      return;
    }
    void window.webContents.executeJavaScript("window.whaleshark.notifications.supported()").then(
      (answer: unknown) =>
        typeof answer === "boolean" ? checkOwnWindow() : fail("No notification support answer"),
      () => fail("Could not check the notifications interface"),
    );
  });
  const checkOwnWindow = () =>
    ownWindowProblem().then(
      (problem) => (problem === undefined ? pass() : fail(problem)),
      () => fail("Could not check a window that the page opens"),
    );
  const contents = window.webContents;
  contents.once("dom-ready", () => contents.focus());
  contents.on("preload-error", (_event, path, error) =>
    fail(`Preload failed: ${path}: ${error.message}`),
  );
  contents.on("render-process-gone", (_event, details) => fail(details.reason));
  contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame || !isCleaning) fail(`Load failed: ${code} ${description}`);
  });
}
