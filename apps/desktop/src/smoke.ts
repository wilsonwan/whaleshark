import { ipcMain, nativeTheme, session, type BrowserWindow } from "electron";

/** True for a request the smoke check allows: the app's own files and nothing remote. */
export function isLocalRequest(url: string) {
  return url.startsWith("file:") || url.startsWith("devtools:");
}

export interface SmokeOptions {
  /** The folder the page adds as a project. */
  project: string;
  label: string;
  fail: (reason: string) => void;
  pass: () => void;
}

/** Wires the main process's side of the smoke check. */
export function installSmokeChecks(
  window: BrowserWindow,
  { project, label, fail, pass }: SmokeOptions,
) {
  session.defaultSession.webRequest.onBeforeRequest((details, respond) => {
    if (isLocalRequest(details.url)) respond({});
    else {
      respond({ cancel: true });
      fail(`Request left the app: ${details.url}`);
    }
  });
  ipcMain.on("csp-violation", (_event, directive, uri) =>
    fail(`CSP violation: ${directive} ${uri}`),
  );
  ipcMain.handle("smoke-color-scheme", (_event, scheme: unknown) => {
    if (scheme !== "light" && scheme !== "dark") throw new Error("Unknown colour scheme");
    nativeTheme.themeSource = scheme;
  });
  ipcMain.handle("smoke-project", () => project);
  ipcMain.once("smoke-failed", (_event, reason: string) => fail(`Smoke check failed: ${reason}`));
  ipcMain.once("smoke-passed", (_event, badge: unknown) =>
    badge === label ? pass() : fail("Wrong instance badge"),
  );
  const contents = window.webContents;
  contents.on("preload-error", (_event, path, error) =>
    fail(`Preload failed: ${path}: ${error.message}`),
  );
  contents.on("render-process-gone", (_event, details) => fail(details.reason));
  contents.on("did-fail-load", (_event, code, description) =>
    fail(`Load failed: ${code} ${description}`),
  );
}
