import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { windowChannels } from "./window-channels";

/** The parts of a BrowserWindow the window controls use. */
export interface ControlledWindow {
  webContents: {
    mainFrame: unknown;
    isDestroyed(): boolean;
    send(channel: string, ...args: unknown[]): void;
  };
  isMaximized(): boolean;
  isDestroyed(): boolean;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  close(): void;
  on(event: "maximize" | "unmaximize", listener: () => void): unknown;
}

/** The parts of ipcMain the window controls use. */
export interface WindowIpc {
  on(channel: string, listener: (event: IpcMainEvent) => void): unknown;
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
  Lets the page drive its own window: minimise, maximise or restore, close, and read and
  follow whether it is maximised. Messages from any other page are ignored.
*/
export function installWindowControls(ipc: WindowIpc, window: ControlledWindow) {
  const act = (action: () => void) => (event: SenderEvent) => {
    if (fromOwnPage(window, event) && !window.isDestroyed()) action();
  };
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
