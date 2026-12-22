import { EventEmitter } from "node:events";
import { vi } from "vite-plus/test";

export const partition = Object.assign(new EventEmitter(), {
  getPreloadScripts: vi.fn(() => [] as unknown[]),
  protocol: {
    handle: vi.fn((_scheme: string, _answer: (request: { url: string }) => Response) => {}),
  },
  setProxy: vi.fn(async () => {}),
  forceReloadProxyConfig: vi.fn(async () => {}),
  resolveProxy: vi.fn(async (_url: string) => "PROXY 127.0.0.1:1"),
  setPermissionCheckHandler: vi.fn(),
  setPermissionRequestHandler: vi.fn(),
  setDisplayMediaRequestHandler: vi.fn(),
  setDevicePermissionHandler: vi.fn(),
});
export const register = vi.fn();
export const fromPartition = vi.fn((_name: string) => partition);
export const app = Object.assign(new EventEmitter(), {
  isPackaged: true,
  getAppMetrics: vi.fn(() => [] as { pid: number; memory: { workingSetSize: number } }[]),
});
export const guests: Guest[] = [];
export class Guest extends EventEmitter {
  closed = false;
  url = "";
  preferences: Record<string, unknown> = {};
  debugger = {
    attached: false,
    isAttached: () => this.debugger.attached,
    attach: vi.fn(() => {
      this.debugger.attached = true;
    }),
    sendCommand: vi.fn(async () => {}),
  };
  getType = () => "webview";
  getOSProcessId = () => 7;
  getZoomFactor = vi.fn(() => 1);
  isDestroyed = () => this.closed;
  setWebRTCIPHandlingPolicy = vi.fn();
  setWindowOpenHandler = vi.fn();
  setVisualZoomLevelLimits = vi.fn(async () => {});
  insertCSS = vi.fn(async (_css: string, _options: unknown) => "reply");
  removeInsertedCSS = vi.fn(async (_key: string) => {});
  executeJavaScriptInIsolatedWorld = vi.fn(
    async (_world: number, _scripts: { code: string }[]) => {},
  );
  forcefullyCrashRenderer = vi.fn();
  close = vi.fn(() => {
    this.closed = true;
  });
  ran = () => this.executeJavaScriptInIsolatedWorld.mock.calls.map(([, [script]]) => script!.code);
}
export const electron = {
  session: { fromPartition },
  protocol: { registerSchemesAsPrivileged: register },
  app,
  WebContentsView: class {
    webContents = new Guest();
    setBackgroundColor = vi.fn();
    readonly options: unknown;
    constructor(options: unknown) {
      this.options = options;
    }
  },
};

export function forgetPages() {
  guests.length = 0;
  app.removeAllListeners();
  partition.removeAllListeners();
  vi.clearAllMocks();
}

/** The answer the page session gives for an address. */
export const served = (url: string) => partition.protocol.handle.mock.calls.at(-1)![1]({ url });

/** Asks for a webview as Electron does for the shell, and gives its contents unless refused. */
export function attach(shell: EventEmitter, params: { src: string; partition?: string }) {
  const event = { preventDefault: vi.fn() };
  const preferences: Record<string, unknown> = {
    preload: "/shell.js",
    nodeIntegration: true,
    contextIsolation: false,
    webSecurity: false,
  };
  shell.emit("will-attach-webview", event, preferences, { partition: "agent-pages", ...params });
  if (event.preventDefault.mock.calls.length) return undefined;
  const guest = new Guest();
  guest.url = params.src;
  guest.preferences = preferences;
  app.emit("web-contents-created", {}, guest);
  guests.push(guest);
  return guest;
}
