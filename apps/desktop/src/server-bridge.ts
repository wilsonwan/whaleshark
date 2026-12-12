import type { AskpassServer, PromptPage } from "./ssh/askpass-server";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import type { Setup } from "./setup/actions";
import { setupChannels, machinesChannels, promptChannels, serverChannels } from "./server-channels";
import type { ChosenServer, Machines } from "./ssh/machines";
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

/**
  Connects the window's page to the server connection: the `server` part of the desktop
  interface. Every message is acted on only when it comes from the window's own page. An invoke
  from anywhere else gets an empty answer.
*/
export function installServerBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  connection: ChosenServer,
  install?: () => Promise<unknown>,
): void {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  ipc.handle(serverChannels.install, (event, ...args) =>
    own(event) && !args.length ? install?.() : undefined,
  );
  ipc.handle(serverChannels.getState, (event) => (own(event) ? connection.state : undefined));
  ipc.handle(serverChannels.request, (event, method, params, options, machine) =>
    own(event) && method !== "pages.read"
      ? connection.request(method, params, options, machine)
      : undefined,
  );
  ipc.handle(serverChannels.upload, (event, params, bytes, id, machine) =>
    own(event) ? connection.upload(params, bytes, id, machine) : undefined,
  );
  ipc.on(serverChannels.dropUpload, (event, id, machine) => {
    if (own(event)) connection.dropUpload(id, machine);
  });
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

export function installMachinesBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  machines: Machines,
): void {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  const answer = (channel: string, run: (...args: unknown[]) => unknown) =>
    ipc.handle(channel, (event, ...args) => (own(event) ? run(...args) : undefined));
  const tell = (channel: string, run: (...args: unknown[]) => unknown) =>
    ipc.on(channel, (event, ...args) => {
      if (own(event)) void run(...args);
    });
  answer(machinesChannels.list, () => machines.list());
  answer(machinesChannels.save, (entry) => machines.save(entry));
  answer(machinesChannels.remove, (id) => machines.remove(id));
  answer(machinesChannels.chosen, () => machines.chosen());
  answer(machinesChannels.describe, (id) => machines.describe(id));
  answer(machinesChannels.storeProblem, () => machines.storeProblem());
  tell(machinesChannels.connect, (id) => machines.connect(id));
  tell(machinesChannels.disconnect, (id) => machines.disconnect(id));
  tell(machinesChannels.retry, (id) => machines.retry(id));
  tell(machinesChannels.choose, (id) => machines.choose(id));
  machines.onChange((list) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(machinesChannels.changed, list);
    }
  });
}

interface PromptWindow extends BridgedWindow {
  flashFrame(flag: boolean): void;
  isFocused(): boolean;
  on(event: "focus" | "blur" | "closed", listener: () => void): unknown;
  webContents: BridgedWindow["webContents"] & {
    on(event: "render-process-gone" | "destroyed", listener: () => void): unknown;
  };
}

export function installPromptsBridge(
  ipc: ServerIpc,
  window: PromptWindow,
  prompts: AskpassServer,
  open: (address: string) => Promise<void>,
) {
  const contents = window.webContents;
  const alive = () => !window.isDestroyed() && !contents.isDestroyed();
  let showing = false;
  let page: PromptPage | undefined;
  let frame: unknown;
  const detach = () => {
    page = undefined;
    prompts.attach();
    if (showing && alive()) window.flashFrame(false);
    showing = false;
  };
  contents.on("did-navigate", () => {
    detach();
    frame = contents.mainFrame;
    page = {
      show: (prompt) => {
        if (!alive() || frame !== contents.mainFrame) return;
        showing = prompt !== null;
        window.flashFrame(showing && !window.isFocused());
        contents.send(promptChannels.changed, prompt);
      },
      open: (address) => void open(address).catch(() => {}),
    };
    prompts.attach(page);
  });
  contents.on("render-process-gone", detach);
  contents.on("destroyed", detach);
  window.on("closed", detach);
  window.on("blur", () => {
    if (showing) window.flashFrame(true);
  });
  window.on("focus", () => {
    if (showing) window.flashFrame(false);
  });
  for (const action of ["answer", "cancel", "open"] as const) {
    ipc.on(promptChannels[action], (event, ...args) => {
      if (
        page &&
        alive() &&
        fromOwnPage(window, event) &&
        frame === event.senderFrame &&
        args.length === (action === "answer" ? 3 : 2)
      ) {
        prompts.respond(page, action, args[0], args[1], args[2]);
      }
    });
  }
}

export function installSetupBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  setup: Pick<Setup, "invoke" | "progress" | "jobs">,
) {
  ipc.handle(setupChannels.jobs, (event, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event) && args.length === 0
      ? setup.jobs()
      : undefined,
  );
  ipc.handle(setupChannels.action, (event, action, machine, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event)
      ? setup.invoke(action, machine, ...args)
      : undefined,
  );
  setup.progress = (progress) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(setupChannels.progress, progress);
  };
}
