import type { WebContents } from "electron";
import { expect, test, vi } from "vite-plus/test";
import { allowOwnWindows } from "./own-windows";

type OpenHandler = Parameters<WebContents["setWindowOpenHandler"]>[0];

function fakeContents() {
  const listeners = new Map<string, (...args: never[]) => void>();
  let open: OpenHandler | undefined;
  const contents = {
    on: (event: string, listener: (...args: never[]) => void) => listeners.set(event, listener),
    setWindowOpenHandler: (handler: OpenHandler) => {
      open = handler;
    },
    getURL: () => "about:blank",
  } as unknown as WebContents;
  return {
    contents,
    open: (url: string) => open!({ url } as Parameters<OpenHandler>[0]),
    tell: (event: string, ...args: unknown[]) => listeners.get(event)!(...(args as never[])),
  };
}

test("the page opens empty windows without a frame, and links still go to the browser", () => {
  const app = fakeContents();
  const openExternal = vi.fn(async () => {});
  allowOwnWindows(app.contents, openExternal, { icon: "icon.png" });
  expect(app.open("about:blank")).toMatchObject({
    action: "allow",
    overrideBrowserWindowOptions: { frame: false, icon: "icon.png" },
  });
  expect(openExternal).not.toHaveBeenCalled();
  expect(app.open("https://example.com/")).toEqual({ action: "deny" });
  expect(openExternal).toHaveBeenCalledExactlyOnceWith("https://example.com/");
  expect(app.open("file:///etc/passwd")).toEqual({ action: "deny" });
});

test("a window of the page opens no other and goes nowhere", () => {
  const app = fakeContents();
  allowOwnWindows(app.contents, async () => {});
  const own = fakeContents();
  app.tell("did-create-window", { webContents: own.contents });
  expect(own.open("about:blank")).toEqual({ action: "deny" });
  const preventDefault = vi.fn();
  own.tell("will-navigate", { url: "https://example.com/", preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
});
