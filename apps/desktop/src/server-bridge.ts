import type { windowsServer } from "./windows-server";
import type { Background } from "./background";
import type { ReleaseNotes } from "./update/notes";
import { signIns, type Browser } from "./mcp/sign-in";
import { methods } from "@whaleshark/protocol";
import type { AskpassServer, PromptPage } from "./ssh/askpass-server";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import type { Setup } from "./setup/actions";
import type { ServerUpdates } from "./setup/updates";
import {
  browserChannels,
  microphoneDeniedChannel,
  openLogsChannel,
  releaseNotesChannel,
  linuxChannels,
  windowsServerChannels,
  backgroundChannels,
  linuxPhonesChannels,
  mcpSignInChannels,
  setupChannels,
  machinesChannels,
  promptChannels,
  serverChannels,
} from "./server-channels";
import type { LinuxHere } from "./wsl/local";
import type { LinuxPhones } from "./wsl/phones";
import type { MachineServers, Machines } from "./ssh/machines";
import { fromOwnPage, type PageWindow } from "./window-controls";

export interface ServerIpc {
  on(channel: string, listener: (event: IpcMainEvent, ...args: unknown[]) => void): unknown;
  handle(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
  ): unknown;
}

export interface BridgedWindow {
  webContents: PageWindow["webContents"] & {
    on(event: "did-navigate", listener: () => void): unknown;
  };
  isDestroyed(): boolean;
}

/**
  Every message is acted on only when it comes from the window's own page. An invoke from
  anywhere else gets an empty answer.
*/
export function installServerBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  connection: MachineServers,
  install?: () => Promise<unknown>,
): void {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  ipc.handle(serverChannels.install, (event, ...args) =>
    own(event) && !args.length ? install?.() : undefined,
  );
  ipc.handle(serverChannels.getState, (event, machine) =>
    own(event) ? connection.getState(machine) : undefined,
  );
  ipc.handle(serverChannels.request, (event, method, params, options, machine, number, selection) =>
    own(event) &&
    method !== "pages.read" &&
    method !== "browser.announce" &&
    method !== "browser.filmEnded" &&
    method !== "mcp.signInStart" &&
    method !== "mcp.signInFinish" &&
    method !== "mcp.signInCancel"
      ? connection.request(method, params, options, machine, number, selection)
      : undefined,
  );
  let nextPart = 0;
  const parts = new Map<number, (data: unknown) => void>();
  ipc.on(serverChannels.uploadPart, (event, request, data) => {
    if (own(event) && typeof request === "number") parts.get(request)?.(data);
  });
  ipc.handle(serverChannels.upload, (event, params, bytes, id, machine, number, selection) => {
    if (!own(event)) return;
    if (typeof bytes !== "number")
      return connection.upload(params, bytes, id, machine, number, selection);
    let request = 0;
    const read = (offset: number, length: number) =>
      new Promise<Uint8Array>((resolve, reject) => {
        request = ++nextPart;
        parts.set(request, (data) => {
          parts.delete(request);
          if (data instanceof ArrayBuffer && data.byteLength === length)
            resolve(new Uint8Array(data));
          else reject(new Error("The file could not be read."));
        });
        event.sender.send(serverChannels.uploadPart, bytes, request, offset, length);
      });
    return connection
      .upload(params, read, id, machine, number, selection)
      .finally(() => parts.delete(request));
  });
  ipc.on(serverChannels.dropUpload, (event, id, machine, number) => {
    if (own(event)) connection.dropUpload(id, machine, number);
  });
  ipc.on(serverChannels.sendData, (event, transfer, bytes, machine, number) => {
    if (own(event)) connection.sendData(transfer, bytes, machine, number);
  });
  ipc.on(serverChannels.retry, (event, machine, route, selection) => {
    if (own(event)) connection.retry(machine, route, selection);
  });
  ipc.on(serverChannels.acknowledge, (event, count, machine, number) => {
    if (own(event)) connection.acknowledge(count, machine, number);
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
  window.webContents.on("did-navigate", () => connection.pageReset());
}

export function installMicrophoneBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  denied: () => boolean,
) {
  ipc.handle(microphoneDeniedChannel, (event, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event) && !args.length ? denied() : undefined,
  );
}

/** Answers the page's request to open the local server's logs folder, with an error or "". */
export function installLogsBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  open: () => Promise<string>,
) {
  ipc.handle(openLogsChannel, (event, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event) && !args.length ? open() : undefined,
  );
}

/** Answers the page's request for the running version's notes. The page cannot name a version or an address. */
export function installReleaseNotesBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  read: () => Promise<ReleaseNotes>,
) {
  ipc.handle(releaseNotesChannel, (event, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event) && !args.length ? read() : undefined,
  );
}

export function installWindowsServerBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  server: ReturnType<typeof windowsServer>,
) {
  const own = (event: IpcMainInvokeEvent) => !window.isDestroyed() && fromOwnPage(window, event);
  ipc.handle(windowsServerChannels.selected, (event, ...args) =>
    own(event) && !args.length ? server.selected() : undefined,
  );
  ipc.handle(windowsServerChannels.choose, (event, mode, ...args) =>
    own(event) && !args.length && (mode === "windows" || mode === "wsl")
      ? server.choose(mode)
      : undefined,
  );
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
  answer(machinesChannels.reached, (id) => machines.reached(id));
  answer(machinesChannels.trustedWay, (id) => machines.trustedWay(id));
  answer(machinesChannels.check, (id, step) => machines.check(id, step));
  answer(machinesChannels.keyCommand, (id) => machines.keyCommand(id));
  answer(machinesChannels.storeProblem, () => machines.storeProblem());
  answer(machinesChannels.device, () => machines.device());
  answer(machinesChannels.join, (listed, way, ...args) => machines.join(listed, way, ...args));
  tell(machinesChannels.cancelJoin, (id, attempt) => machines.cancelJoin(id, attempt));
  tell(machinesChannels.connect, (id) => machines.connect(id));
  tell(machinesChannels.disconnect, (id) => machines.disconnect(id));
  tell(machinesChannels.retry, (id) => machines.retry(id));
  tell(machinesChannels.choose, (id) => machines.choose(id));
  tell(machinesChannels.setHubWay, (way) => machines.setHubWay(way));
  machines.onChange((list) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send(machinesChannels.changed, list);
    }
  });
}

export function installLinuxBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  linux: Pick<LinuxHere, "state" | "onChange" | "choose" | "folder" | "setup">,
  changed: () => void,
  pick: () => Promise<string | undefined>,
) {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  ipc.handle(linuxChannels.state, (event) => (own(event) ? linux.state : undefined));
  ipc.on(linuxChannels.choose, (event, id) => {
    if (own(event) && linux.choose(id)) changed();
  });
  ipc.on(linuxChannels.setUp, (event, ...args) => {
    if (own(event) && !args.length) void linux.setup?.start();
  });
  ipc.handle(linuxChannels.restartWindows, (event, ...args) =>
    own(event) && !args.length ? linux.setup?.restartWindows() : undefined,
  );
  ipc.handle(linuxChannels.folder, async (event, ...args) => {
    if (!own(event) || args.length > 1) return;
    const path = args.length ? args[0] : await pick();
    if (typeof path !== "string" || !path) return;
    return linux.folder(path);
  });
  linux.onChange((state) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(linuxChannels.changed, state);
  });
}

interface PhonesWindow extends BridgedWindow {
  webContents: BridgedWindow["webContents"] & {
    on(event: "did-navigate" | "render-process-gone", listener: () => void): unknown;
  };
}

export function installLinuxPhonesBridge(
  ipc: ServerIpc,
  window: PhonesWindow,
  phones: Pick<
    LinuxPhones,
    | "state"
    | "onChange"
    | "needs"
    | "prepare"
    | "done"
    | "renew"
    | "later"
    | "look"
    | "stopAllowing"
  >,
) {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  const { state, changed, needs, prepare, done, renew, later } = linuxPhonesChannels;
  ipc.handle(state, (event) => {
    if (!own(event)) return;
    phones.look();
    return phones.state;
  });
  ipc.handle(linuxPhonesChannels.stopAllowing, (event, network) =>
    own(event) && (network === "public" || network === "organisation")
      ? phones.stopAllowing(network)
      : undefined,
  );
  ipc.handle(needs, (event) => (own(event) ? phones.needs() : undefined));
  ipc.handle(prepare, (event, network, unblock) =>
    own(event) &&
    (network === undefined || network === "public" || network === "organisation") &&
    typeof unblock === "boolean"
      ? phones.prepare({ network, unblock })
      : undefined,
  );
  ipc.handle(renew, (event) => (own(event) ? phones.renew() : undefined));
  ipc.on(done, (event) => {
    if (own(event)) phones.done();
  });
  ipc.on(later, (event) => {
    if (own(event)) phones.later();
  });
  for (const gone of ["did-navigate", "render-process-gone"] as const)
    window.webContents.on(gone, () => phones.done());
  phones.onChange((next) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(changed, next);
  });
}

export function installBackgroundBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  background: Pick<Background, "state" | "onChange" | "onClosed" | "set" | "look">,
) {
  const own = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    !window.isDestroyed() && fromOwnPage(window, event);
  const send = (channel: string, ...args: unknown[]) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(channel, ...args);
  };
  const { state, changed, set, closed } = backgroundChannels;
  ipc.handle(state, (event) => {
    if (!own(event)) return;
    void background.look();
    return background.state;
  });
  ipc.handle(set, (event, on) =>
    own(event) && typeof on === "boolean" ? background.set(on) : undefined,
  );
  background.onChange((next) => send(changed, next));
  background.onClosed(() => send(closed));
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
      open: (address) => void open(address),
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
  setup: Pick<Setup, "progress" | "jobs">,
  updates: Pick<ServerUpdates, "invoke">,
) {
  ipc.handle(setupChannels.jobs, (event, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event) && args.length === 0
      ? setup.jobs()
      : undefined,
  );
  ipc.handle(setupChannels.action, (event, action, machine, ...args) =>
    !window.isDestroyed() && fromOwnPage(window, event)
      ? updates.invoke(action, machine, ...args)
      : undefined,
  );
  setup.progress = (progress) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      window.webContents.send(setupChannels.progress, progress);
  };
}

interface SignInWindow extends BridgedWindow {
  on(event: "closed", listener: () => void): unknown;
  webContents: PromptWindow["webContents"] & {
    on(
      event: "did-start-navigation",
      listener: (details: { isMainFrame: boolean }) => void,
    ): unknown;
  };
}

export function installMcpSignInBridge(
  ipc: ServerIpc,
  window: SignInWindow,
  machines: Pick<Machines, "list" | "onChange">,
  links: Pick<MachineServers, "request">,
  browser: Browser,
) {
  const attempts = signIns(machines, links, browser);
  const contents = window.webContents;
  let generation = 0;
  let closed = false;
  function reset() {
    generation++;
    attempts.clear();
  }
  function close() {
    closed = true;
    reset();
  }
  contents.on("did-start-navigation", (event) => {
    if (event.isMainFrame) reset();
  });
  contents.on("did-navigate", reset);
  contents.on("render-process-gone", reset);
  contents.on("destroyed", close);
  window.on("closed", close);

  function valid(
    event: IpcMainEvent | IpcMainInvokeEvent,
    args: unknown[],
  ): args is [string, string] {
    return (
      !closed &&
      !window.isDestroyed() &&
      !contents.isDestroyed() &&
      fromOwnPage(window, event) &&
      args.length === 2 &&
      typeof args[0] === "string" &&
      /^(local|[0-9a-f]{12})$/.test(args[0]) &&
      methods["mcp.signInCancel"].params.safeParse({ server: args[1] }).success
    );
  }
  ipc.handle(mcpSignInChannels.start, (event, ...args) => {
    if (!valid(event, args)) return;
    const [machine, server] = args;
    const page = generation;
    const frame = event.senderFrame;
    const current = () =>
      page === generation &&
      !window.isDestroyed() &&
      !contents.isDestroyed() &&
      frame === contents.mainFrame;
    return attempts.start(machine, server, current, (stage) => {
      if (current()) contents.send(mcpSignInChannels.progress, { machine, server, stage });
    });
  });
  ipc.on(mcpSignInChannels.cancel, (event, ...args) => {
    if (valid(event, args)) attempts.cancel(...args);
  });
  return close;
}

export function installBrowserBridge(
  ipc: ServerIpc,
  window: BridgedWindow,
  request: (input: unknown) => Promise<unknown>,
) {
  const live = () => !window.isDestroyed() && !window.webContents.isDestroyed();
  ipc.handle(browserChannels.request, (event, ...args) =>
    live() && fromOwnPage(window, event) && args.length === 1 ? request(args[0]) : undefined,
  );
  return (revision: number) => {
    if (live() && Number.isSafeInteger(revision) && revision > 0)
      window.webContents.send(browserChannels.changed, revision);
  };
}
