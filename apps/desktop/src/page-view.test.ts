import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { Session, WebContents } from "electron";
import { visualColours, type VisualStyle } from "@whaleshark/protocol";
import {
  app,
  attach,
  electron,
  forgetPages,
  fromPartition,
  Guest,
  partition,
  register,
  served,
} from "./page-test-support";
import {
  hostPages,
  isolatedView,
  preparePages,
  registerPageScheme,
  replyStyle,
  restylePage,
  showScheme,
  styledPage,
  suppressLinks,
  unseenView,
} from "./page-view";

vi.mock("electron", async () => (await import("./page-test-support")).electron);

beforeEach(forgetPages);
afterEach(() => vi.useRealTimers());

const page = "whaleshark-page://0123456789abcdef0123456789abcdef/";
const isolated = {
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
  devTools: false,
};

function host(ready = true) {
  const shell = new Guest();
  const bind = vi.fn();
  const claim = vi.fn((url: string) => (url === page ? bind : undefined));
  hostPages(
    shell as unknown as WebContents,
    () => (ready ? (partition as unknown as Session) : undefined),
    claim,
  );
  return { shell, bind, claim };
}

const style: VisualStyle = {
  scheme: "dark",
  colours: Object.fromEntries(
    visualColours.map((name) => [name, "#123456"]),
  ) as VisualStyle["colours"],
  font: "Inter",
  mono: "monospace",
  radius: 6,
  textSize: 14,
  lineHeight: 1.5,
  faces: [],
};

test("only the in-memory session serves each unpredictable URL once, with the exact policy", async () => {
  registerPageScheme();
  expect(register).toHaveBeenCalledWith([
    { scheme: "whaleshark-page", privileges: { standard: true } },
  ]);
  const { serve } = await preparePages();
  expect(fromPartition).toHaveBeenCalledExactlyOnceWith("agent-pages");
  expect(partition.protocol.handle.mock.calls[0]![0]).toBe("whaleshark-page");
  const first = serve("<b>ok</b>");
  const other = serve("bad");
  expect(first.url).toMatch(/^whaleshark-page:\/\/[a-f0-9]{32}\/$/);
  expect(other.url).not.toBe(first.url);
  other.discard();
  const response = served(first.url);
  expect(await response.text()).toBe("<b>ok</b>");
  expect(Object.fromEntries(response.headers)).toEqual({
    "connection-allowlist": "()",
    "content-security-policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox allow-scripts",
    "content-type": "text/html; charset=utf-8",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-dns-prefetch-control": "off",
    "cache-control": "no-store",
  });
  for (const url of [first.url, other.url, "whaleshark-page://unknown/"])
    expect(served(url)).toMatchObject({ status: 404, body: null });
});

test("a page's contents get exactly the isolated preferences, whatever the shell asked for", () => {
  const { shell, bind } = host();
  const guest = attach(shell, { src: page })!;
  expect(guest.preferences).toEqual({
    ...isolated,
    disablePopups: true,
    enablePreferredSizeMode: true,
    transparent: true,
  });
  expect(bind).toHaveBeenCalledExactlyOnceWith(guest);
});

test("a page nobody sees gets the same isolated preferences and restrictions", () => {
  const unseen = unseenView(partition as unknown as Session, 360, 460);
  const view = unseen.view as unknown as InstanceType<typeof electron.WebContentsView>;
  const window = unseen.window as unknown as InstanceType<typeof electron.BaseWindow>;
  expect(window.options).toMatchObject({ show: false, focusable: false, width: 360, height: 460 });
  expect(window.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(view);
  expect(view.setBounds).toHaveBeenCalledWith({ x: 0, y: 0, width: 360, height: 460 });
  expect(view.options).toEqual({
    webPreferences: {
      ...isolated,
      disablePopups: true,
      enablePreferredSizeMode: true,
      offscreen: true,
      transparent: true,
    },
  });
  const { webContents } = view;
  expect(webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith("disable_non_proxied_udp");
  expect(webContents.setWindowOpenHandler.mock.calls[0]![0]({})).toEqual({ action: "deny" });
  for (const name of ["will-frame-navigate", "will-navigate", "will-redirect"]) {
    const event = { preventDefault: vi.fn() };
    webContents.emit(name, event);
    expect(event.preventDefault, name).toHaveBeenCalledOnce();
  }
  const bluetooth = { preventDefault: vi.fn() };
  const choose = vi.fn();
  webContents.emit("select-bluetooth-device", bluetooth, [], choose);
  expect(bluetooth.preventDefault).toHaveBeenCalledOnce();
  expect(choose).toHaveBeenCalledWith("");
});

test("a view of its own gets the same isolated preferences", () => {
  const view = isolatedView(partition as unknown as Session) as unknown as InstanceType<
    typeof electron.WebContentsView
  >;
  expect(view.options).toEqual({ webPreferences: isolated });
  expect(view.setBackgroundColor).toHaveBeenCalledWith("#ffffff");
  expect(view.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith(
    "disable_non_proxied_udp",
  );
  expect(view.webContents.setWindowOpenHandler.mock.calls[0]![0]({})).toEqual({ action: "deny" });
});

test.each([
  ["another address", { src: "https://example.test/" }],
  ["a page nobody opened", { src: page.replace("0", "f") }],
  ["another session", { src: page, partition: "persist:other" }],
  ["the app's own session", { src: page, partition: "" }],
])("refuses a webview for %s", (_name, params) => {
  const { shell, bind } = host();
  expect(attach(shell, params)).toBeUndefined();
  expect(bind).not.toHaveBeenCalled();
});

test("refuses every webview until the page session is ready", () => {
  const { shell, claim } = host(false);
  expect(attach(shell, { src: page })).toBeUndefined();
  expect(claim).not.toHaveBeenCalled();
});

test("only the contents made for the page are bound to it", () => {
  vi.useFakeTimers({ toFake: ["setImmediate"] });
  const { shell, bind } = host();
  const guest = attach(shell, { src: page });
  app.emit("web-contents-created", {}, new Guest());
  expect(bind).toHaveBeenCalledExactlyOnceWith(guest);
  const preferences = {};
  shell.emit("will-attach-webview", { preventDefault: vi.fn() }, preferences, {
    partition: "agent-pages",
    src: page,
  });
  const window = Object.assign(new Guest(), { getType: () => "window" });
  app.emit("web-contents-created", {}, window);
  vi.runAllTimers();
  app.emit("web-contents-created", {}, new Guest());
  expect(bind).toHaveBeenCalledOnce();
});

test.each(["will-frame-navigate", "will-navigate", "will-redirect"])(
  "a page's %s is cancelled",
  (name) => {
    const guest = attach(host().shell, { src: page })!;
    const preventDefault = vi.fn();
    guest.emit(name, { preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
  },
);

test("a page gets no windows, no local addresses and no Bluetooth device", () => {
  const guest = attach(host().shell, { src: page })!;
  expect(guest.setWindowOpenHandler.mock.calls[0]![0]({})).toEqual({ action: "deny" });
  expect(guest.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith("disable_non_proxied_udp");
  const event = { preventDefault: vi.fn() };
  const callback = vi.fn();
  guest.emit("select-bluetooth-device", event, [], callback);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(callback).toHaveBeenCalledExactlyOnceWith("");
});

test("a page's download is cancelled", async () => {
  await preparePages();
  const preventDefault = vi.fn();
  partition.emit("will-download", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});

test.each([
  ["select-usb-device", [], []],
  ["select-hid-device", [], []],
  ["select-serial-port", [{}], [""]],
])("a page's %s gets no device", async (name, extra, given) => {
  await preparePages();
  const event = { preventDefault: vi.fn() };
  const callback = vi.fn();
  partition.emit(name, event, [], ...extra, callback);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  expect(callback.mock.calls).toEqual([given]);
});

test("every permission and device is refused, including unknown ones", async () => {
  await preparePages();
  const permissions =
    "ar automatic-fullscreen background-fetch background-sync captured-surface-control clipboard-read clipboard-sanitized-write deprecated-sync-clipboard-read display-capture fileSystem fullscreen geolocation geolocation-approximate hand-tracking hid idle-detection keyboardLock local-fonts local-network local-network-access loopback-network media mediaKeySystem midi midiSysex nfc notifications openExternal payment-handler periodic-background-sync persistent-storage pointerLock screen-wake-lock sensors serial smart-card speaker-selection storage-access system-wake-lock top-level-storage-access usb vr web-app-installation web-printing window-management unknown future".split(
      " ",
    );
  for (const permission of permissions) {
    const answer = vi.fn();
    expect(partition.setPermissionCheckHandler.mock.calls[0]![0](null, permission)).toBe(false);
    partition.setPermissionRequestHandler.mock.calls[0]![0]({}, permission, answer);
    expect(answer).toHaveBeenCalledExactlyOnceWith(false);
  }
  for (const deviceType of ["serial", "hid", "usb", "future"])
    expect(partition.setDevicePermissionHandler.mock.calls[0]![0]({ deviceType })).toBe(false);
  const screen = vi.fn();
  partition.setDisplayMediaRequestHandler.mock.calls[0]![0]({}, screen);
  expect(screen).toHaveBeenCalledExactlyOnceWith(null);
});

test("a session preload means pages cannot be shown", async () => {
  partition.getPreloadScripts.mockReturnValueOnce([{}]);
  await expect(preparePages()).rejects.toThrow("safely");
  expect(partition.protocol.handle).not.toHaveBeenCalled();
});

test("the app's style comes before the page, which waits until the view is prepared", async () => {
  let prepare!: () => void;
  const prepared = new Promise<void>((resolve) => (prepare = resolve));
  const reader = styledPage("<p>page</p>", style, prepared).getReader();
  const read = async () => new TextDecoder().decode((await reader.read()).value);
  const start = await read();
  expect(start).toMatch(/^<!doctype html><style data-whaleshark-style>/);
  expect(start).toContain("--bg:#123456");
  let html: string | undefined;
  const rest = read().then((text) => (html = text));
  await Promise.resolve();
  expect(html).toBeUndefined();
  prepare();
  await rest;
  expect(html).toBe("<p>page</p>");
  expect((await reader.read()).done).toBe(true);
});

test("a new style and scheme reach a running page without a load", async () => {
  const guest = new Guest();
  await restylePage(guest as unknown as WebContents, style);
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(
    1001,
    [{ code: expect.stringContaining("color-scheme:dark") }],
    false,
  );
  await showScheme(guest as unknown as WebContents, "dark");
  await showScheme(guest as unknown as WebContents, "light");
  expect(guest.debugger.attach).toHaveBeenCalledOnce();
  expect(guest.debugger.sendCommand).toHaveBeenLastCalledWith("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
});

test("links do nothing in a page, in the app's own world", async () => {
  const guest = new Guest();
  await suppressLinks(guest as unknown as WebContents);
  expect(guest.executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(
    1001,
    [{ code: expect.stringContaining("auxclick") }],
    false,
  );
  expect(replyStyle).toContain("overflow-y:hidden!important");
});
