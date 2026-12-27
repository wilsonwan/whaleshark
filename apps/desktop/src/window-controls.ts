import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { windowChannels } from "./window-channels";

export interface PageWindow {
  webContents: {
    mainFrame: unknown;
    isDestroyed(): boolean;
    send(channel: string, ...args: unknown[]): void;
  };
  isDestroyed(): boolean;
}

export interface ControlledWindow extends PageWindow {
  webContents: PageWindow["webContents"] & {
    getZoomFactor(): number;
    setZoomFactor(factor: number): void;
  };
  isMaximized(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  close(): void;
  on(event: "maximize" | "unmaximize", listener: () => void): unknown;
}

export interface WindowIpc {
  on(channel: string, listener: (event: IpcMainEvent, value: unknown) => void): unknown;
  handle(channel: string, listener: (event: IpcMainInvokeEvent) => unknown): unknown;
}

type SenderEvent = Pick<IpcMainEvent, "sender" | "senderFrame">;

/** True only for a message from the window's own page: its main frame, not a frame inside it. */
export function fromOwnPage(window: { webContents: { mainFrame: unknown } }, event: SenderEvent) {
  return (
    (event.sender as unknown) === window.webContents &&
    event.senderFrame !== null &&
    (event.senderFrame as unknown) === window.webContents.mainFrame
  );
}

/**
  Messages from any other page are ignored.
*/
export function installWindowControls(
  ipc: WindowIpc,
  window: ControlledWindow,
  cancelClose: () => void,
  restart: () => void,
) {
  const act = (action: () => void) => (event: SenderEvent) => {
    if (fromOwnPage(window, event) && !window.isDestroyed()) action();
  };
  ipc.on(windowChannels.cancelClose, act(cancelClose));
  ipc.on(windowChannels.restart, act(restart));
  ipc.on(
    windowChannels.minimise,
    act(() => window.minimize()),
  );
  ipc.on(
    windowChannels.toggleMaximise,
    act(() => (window.isMaximized() ? window.unmaximize() : window.maximize())),
  );
  ipc.on(
    windowChannels.close,
    act(() => window.close()),
  );
  ipc.on(windowChannels.zoom, (event) => {
    event.returnValue =
      fromOwnPage(window, event) && !window.isDestroyed()
        ? window.webContents.getZoomFactor()
        : undefined;
  });
  ipc.on(windowChannels.setZoom, (event, factor) => {
    if (!fromOwnPage(window, event) || window.isDestroyed()) return;
    if (typeof factor === "number" && factor >= 0.5 && factor <= 2)
      window.webContents.setZoomFactor(factor);
  });
  ipc.handle(windowChannels.isMaximised, (event) =>
    fromOwnPage(window, event) && !window.isDestroyed() ? window.isMaximized() : undefined,
  );
  const report = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(windowChannels.maximisedChanged, window.isMaximized());
    }
  };
  window.on("maximize", report);
  window.on("unmaximize", report);
}

/** Tells the window's page each time the screen locks or the computer goes to sleep. Returns an unsubscribe. */
export function reportScreenLock(
  window: PageWindow,
  power: {
    on(event: "lock-screen" | "suspend", listener: () => void): unknown;
    off(event: "lock-screen" | "suspend", listener: () => void): unknown;
  },
) {
  const report = () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(windowChannels.screenLocked);
  };
  power.on("lock-screen", report);
  power.on("suspend", report);
  return () => {
    power.off("lock-screen", report);
    power.off("suspend", report);
  };
}
