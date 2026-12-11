import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import { serverChannels } from "./server-channels";
import type { ServerConnection } from "./server-connection";
import { fromOwnPage, type ControlledWindow } from "./window-controls";

/** The parts of ipcMain the server bridge uses. */
export interface ServerIpc {
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown;
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): unknown;
}

/** The parts of a window the server bridge uses. */
export interface BridgedWindow {
  webContents: ControlledWindow["webContents"] & {
    on(event: "did-navigate", listener: () => void): unknown;
  };
  isDestroyed(): boolean;
}

type Connection = Pick<
  ServerConnection,
  "state" | "request" | "retry" | "acknowledge" | "attachPage" | "pageReset"
>;

/**
  Connects the window's page to the server connection: the `server` part of the desktop
  interface. Every message is acted on only when it comes from the window's own page. An invoke
  from anywhere else gets an empty answer.
*/
export function installServerBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  connection: Connection,
): void {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  ipc.handle(serverChannels.getState, (event) => (own(event) ? connection.state : undefined));
  ipc.handle(serverChannels.request, (event, method, params, options) =>
    own(event) ? connection.request(method, params, options) : undefined,
  );
  ipc.on(serverChannels.retry, (event) => {
    if (own(event)) connection.retry();
  });
  ipc.on(serverChannels.acknowledge, (event, count) => {
    if (own(event)) connection.acknowledge(count);
  });
  const send = (channel: string, value: unknown) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(channel, value);
    }
  };
  connection.attachPage({
    state: (state) => send(serverChannels.stateChanged, state),
    event: (event) => send(serverChannels.event, event),
  });
  // A reloaded page holds none of the events sent to the page before it.
  window.webContents.on("did-navigate", () => connection.pageReset());
}
