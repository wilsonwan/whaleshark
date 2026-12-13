import type { BrowserWindow, IpcMain, IpcMainEvent } from "electron";
import { fromOwnPage } from "../window-controls";
import { updates } from "./channels";
import type { Updates } from "./controller";

type Sender = Pick<IpcMainEvent, "sender" | "senderFrame">;

export function updateBridge(ipc: IpcMain, controller: Updates) {
  const pages = new Map<BrowserWindow, ReturnType<typeof attach>>();
  let sequence = 0;

  function attach(window: BrowserWindow) {
    const contents = window.webContents;
    let frame: unknown;
    let loaded = false;
    let id: number | undefined;
    const alive = () => !window.isDestroyed() && !contents.isDestroyed();
    const own = (event: Sender) =>
      alive() && frame === event.senderFrame && fromOwnPage(window, event);
    const live = () =>
      alive() &&
      loaded &&
      id !== undefined &&
      contents.mainFrame === frame &&
      !contents.isLoadingMainFrame();
    function register() {
      let retired = false;
      const subscription = controller.page(
        () => !retired && live(),
        (state) => {
          if (!retired && alive() && id !== undefined && contents.mainFrame === frame)
            contents.send(updates.changed, id, state);
        },
      );
      return {
        busy: subscription.busy,
        detach() {
          retired = true;
          subscription.detach();
        },
      };
    }
    let page = register();
    const reset = () => {
      frame = undefined;
      loaded = false;
      id = undefined;
      page.detach();
      page = register();
    };
    contents.on("did-start-navigation", (_event, _url, inPlace, main) => {
      if (main && !inPlace) reset();
    });
    contents.on("did-navigate", () => {
      frame = contents.mainFrame;
    });
    contents.on("did-finish-load", () => {
      loaded = true;
    });
    contents.on("render-process-gone", reset);
    contents.on("preload-error", reset);
    contents.once("destroyed", () => {
      page.detach();
      pages.delete(window);
    });
    return {
      own,
      live,
      attach: () => {
        if (id !== undefined) return;
        return (id = ++sequence);
      },
      matches: (token: unknown) => id !== undefined && id === token,
      busy: (...args: unknown[]) => page.busy(...args),
    };
  }

  const owner = (event: Sender) => [...pages.values()].find((page) => page.own(event));
  ipc.on(updates.attach, (event, ...args) => {
    event.returnValue = (!args.length && owner(event)?.attach()) || false;
  });
  ipc.on(updates.busy, (event, token: unknown, ...args: unknown[]) => {
    const page = owner(event);
    event.returnValue = !!page?.matches(token) && page.busy(...args);
  });
  ipc.handle(updates.action, (event, token, action, ...args) => {
    const page = owner(event);
    if (!page?.matches(token)) return;
    if (action === "state" && !args.length) return controller.snapshot();
    if (!page.live()) return;
    if (action === "check" && !args.length) void controller.check();
    if (action === "later" && args.length === 2) controller.later(args[0], args[1]);
    if (action === "download" && args.length === 2) void controller.download(args[0], args[1]);
    if (action === "cancel" && !args.length) controller.cancel();
    if (action === "setAutomatic" && args.length === 1 && typeof args[0] === "boolean")
      controller.automatic(args[0]);
  });
  return (window: BrowserWindow) => pages.set(window, attach(window));
}
