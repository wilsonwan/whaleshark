import { updates } from "./update/channels";
import { notificationChannels } from "./notification-channels";
import { pageChannels } from "./page-channels";
import { maxFileBytes } from "@whaleshark/protocol/attachment-limits";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  browserChannels,
  linuxChannels,
  windowsServerChannels,
  backgroundChannels,
  linuxPhonesChannels,
  mcpSignInChannels,
  setupChannels,
  machinesChannels,
  microphoneDeniedChannel,
  openLogsChannel,
  releaseNotesChannel,
  promptChannels,
  serverChannels,
  startupSwitch,
  type Startup,
} from "./server-channels";
import { checkShell, type ClosedPageVisits } from "./smoke-page";
import { quitKeyChannels, windowChannels } from "./window-channels";

let nextUpload = 0;
let beforeRestart: ((starting: boolean) => Promise<boolean>) | undefined;

function isListener(value: unknown): value is (event: unknown) => void {
  return typeof value === "function";
}

function listen(channel: string, listener: unknown): () => void {
  if (!isListener(listener)) return () => {};
  const forward = (_event: unknown, value: unknown) => listener(value);
  ipcRenderer.on(channel, forward);
  return () => {
    ipcRenderer.off(channel, forward);
  };
}

let currentPrompt: unknown = null;
ipcRenderer.on(promptChannels.changed, (_event, prompt: unknown) => {
  currentPrompt = prompt;
});

const eventListeners = new Set<(event: unknown) => void>();
ipcRenderer.on(serverChannels.event, (_event, value: unknown) => {
  const { machine, connection } = value as { machine: string; connection: number };
  for (const listener of eventListeners) {
    try {
      listener(value);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
  ipcRenderer.send(serverChannels.acknowledge, 1, machine, connection);
});

const argument = process.argv.findLast((arg) => arg.startsWith(startupSwitch));
const startup = argument
  ? (JSON.parse(argument.slice(startupSwitch.length)) as Startup)
  : undefined;

const background = {
  state: () => ipcRenderer.invoke(backgroundChannels.state),
  onChange: (listener: unknown) => listen(backgroundChannels.changed, listener),
  set: (on: unknown) => ipcRenderer.invoke(backgroundChannels.set, on),
  onClosed: (listener: unknown) => listen(backgroundChannels.closed, listener),
};

let updatePage: unknown;
function updateAction(action: string) {
  return (...args: unknown[]) => ipcRenderer.invoke(updates.action, updatePage, action, ...args);
}

// A `<webview>` starts again when it moves, unless its element has this callback when it is defined.
contextBridge.executeInMainWorld({
  func: () => {
    Object.assign(HTMLElement.prototype, { connectedMoveCallback() {} });
  },
});

contextBridge.exposeInMainWorld("whaleshark", {
  fileAction: async (
    action: unknown,
    id: unknown,
    input: unknown,
    machine: unknown,
    connection: unknown,
    progress: unknown,
  ): Promise<unknown> => {
    const report = (_event: unknown, key: unknown, done: unknown, total: unknown) => {
      if (key === id && isListener(progress)) progress({ done, total });
    };
    if (isListener(progress)) ipcRenderer.on(serverChannels.fileProgress, report);
    try {
      return await ipcRenderer.invoke(
        serverChannels.fileAction,
        action,
        id,
        input,
        machine,
        connection,
      );
    } finally {
      ipcRenderer.off(serverChannels.fileProgress, report);
    }
  },
  media: (...args: unknown[]) => ipcRenderer.invoke(serverChannels.media, ...args),
  ...(startup?.update && {
    update: {
      state: updateAction("state"),
      check: updateAction("check"),
      setAutomatic: updateAction("setAutomatic"),
      later: updateAction("later"),
      download: updateAction("download"),
      cancel: updateAction("cancel"),
      busy: (...args: unknown[]) =>
        ipcRenderer.sendSync(updates.busy, updatePage, ...args) === true,
      onChange: (listener: unknown) => {
        if (!isListener(listener)) return () => {};
        const forward = (_event: unknown, page: unknown, value: unknown) => {
          if (page === updatePage) listener(value);
        };
        ipcRenderer.on(updates.changed, forward);
        return () => {
          ipcRenderer.off(updates.changed, forward);
        };
      },
    },
  }),
  websites: true,
  browser: {
    request: (input: unknown) => ipcRenderer.invoke(browserChannels.request, input),
    onView: (listener: unknown) => listen(browserChannels.view, listener),
    onChange: (listener: unknown) => listen(browserChannels.changed, listener),
  },
  app: startup?.app,
  droppedPath: async (file: File) => {
    const path = webUtils.getPathForFile(file);
    if (!startup?.linux || !path) return path;
    const reply: unknown = await ipcRenderer.invoke(linuxChannels.folder, path);
    return reply && typeof reply === "object" && "path" in reply && typeof reply.path === "string"
      ? reply.path
      : "";
  },
  platform: startup?.platform,
  ...(startup?.platform === "linux" && { background }),
  ...(startup?.platform === "windows" &&
    startup.windowsServer && {
      background,
      windowsServer: {
        active: startup.windowsServer,
        selected: () => ipcRenderer.invoke(windowsServerChannels.selected),
        choose: (mode: unknown) => ipcRenderer.invoke(windowsServerChannels.choose, mode),
      },
    }),
  localServer: startup?.localServer,
  ...(startup?.sandboxOff && { sandboxOff: true }),
  ...(startup?.platform === "windows" && {
    microphoneDenied: async () => (await ipcRenderer.invoke(microphoneDeniedChannel)) === true,
  }),
  ...(startup?.localServer !== false && {
    logs: {
      open: async () => {
        const failure: unknown = await ipcRenderer.invoke(openLogsChannel);
        return typeof failure === "string" ? failure : "The logs folder could not be opened.";
      },
    },
  }),
  ...(startup?.linux && {
    linux: {
      state: () => ipcRenderer.invoke(linuxChannels.state),
      onChange: (listener: unknown) => listen(linuxChannels.changed, listener),
      choose: (id: unknown) => ipcRenderer.send(linuxChannels.choose, id),
      folder: () => ipcRenderer.invoke(linuxChannels.folder),
      setUp: () => ipcRenderer.send(linuxChannels.setUp),
      restartWindows: () => ipcRenderer.invoke(linuxChannels.restartWindows),
      enableSystemd: (id: unknown) =>
        ipcRenderer.invoke(setupChannels.action, "enableSystemd", "local", id),
      phones: {
        state: () => ipcRenderer.invoke(linuxPhonesChannels.state),
        onChange: (listener: unknown) => listen(linuxPhonesChannels.changed, listener),
        needs: () => ipcRenderer.invoke(linuxPhonesChannels.needs),
        prepare: (network: unknown, unblock: unknown) =>
          ipcRenderer.invoke(linuxPhonesChannels.prepare, network, unblock),
        done: () => ipcRenderer.send(linuxPhonesChannels.done),
        renew: () => ipcRenderer.invoke(linuxPhonesChannels.renew),
        later: () => ipcRenderer.send(linuxPhonesChannels.later),
        stopAllowing: (network: unknown) =>
          ipcRenderer.invoke(linuxPhonesChannels.stopAllowing, network),
      },
      background,
    },
  }),
  releaseNotes: { read: () => ipcRenderer.invoke(releaseNotesChannel) },
  sshMultiplexing: startup?.sshMultiplexing,
  instance: startup?.instance,
  ...(startup?.localServer !== false &&
    startup?.carriedServer && { carriedServer: startup.carriedServer }),
  window: {
    restart: () => ipcRenderer.send(windowChannels.restart),
    onBeforeRestart: (listener: NonNullable<typeof beforeRestart>) => {
      beforeRestart = listener;
      return () => {
        if (beforeRestart === listener) beforeRestart = undefined;
      };
    },
    prepareRestart: (starting: boolean) => beforeRestart?.(starting),
    minimise: () => ipcRenderer.send(windowChannels.minimise),
    toggleMaximise: () => ipcRenderer.send(windowChannels.toggleMaximise),
    close: () => ipcRenderer.send(windowChannels.close),
    cancelClose: () => ipcRenderer.send(windowChannels.cancelClose),
    isMaximised: async () => (await ipcRenderer.invoke(windowChannels.isMaximised)) === true,
    onMaximisedChange: (listener: (maximised: boolean) => void) => {
      if (!isListener(listener)) return () => {};
      const forward = (_event: unknown, maximised: unknown) => listener(maximised === true);
      ipcRenderer.on(windowChannels.maximisedChanged, forward);
      return () => {
        ipcRenderer.off(windowChannels.maximisedChanged, forward);
      };
    },
    onScreenLock: (listener: unknown) => listen(windowChannels.screenLocked, listener),
  },
  quitKey: {
    set: (choice: unknown) => ipcRenderer.send(quitKeyChannels.set, choice),
    onHint: (listener: unknown) => listen(quitKeyChannels.hint, listener),
  },
  zoom: {
    get: () => ipcRenderer.sendSync(windowChannels.zoom) as unknown,
    set: (factor: unknown) => ipcRenderer.send(windowChannels.setZoom, factor),
  },
  notifications: {
    supported: () => ipcRenderer.invoke(notificationChannels.supported),
    focused: () => ipcRenderer.invoke(notificationChannels.focused),
    onFocusChange: (listener: unknown) => listen(notificationChannels.focusChange, listener),
    show: (item: unknown) => ipcRenderer.invoke(notificationChannels.show, item),
    close: (key: unknown) => ipcRenderer.send(notificationChannels.close, key),
    setBadge: (count: unknown) => ipcRenderer.invoke(notificationChannels.setBadge, count),
    onClick: (listener: unknown) => listen(notificationChannels.click, listener),
    onAnswer: (listener: unknown) => listen(notificationChannels.answer, listener),
  },
  pages: {
    open: (key: unknown) => ipcRenderer.send(pageChannels.open, key),
    close: (key: unknown) => ipcRenderer.send(pageChannels.close, key),
    whole: (key: unknown, whole: unknown) => ipcRenderer.send(pageChannels.whole, key, whole),
    style: (style: unknown, other: unknown) => ipcRenderer.send(pageChannels.style, style, other),
    shortcuts: (list: unknown) => ipcRenderer.send(pageChannels.shortcuts, list),
    capture: (key: unknown) => ipcRenderer.invoke(pageChannels.capture, key),
    element: (key: unknown, place: unknown) => ipcRenderer.invoke(pageChannels.element, key, place),
    onChange: (listener: unknown) => listen(pageChannels.changed, listener),
  },
  mcpSignIn: {
    start: (...args: unknown[]) => ipcRenderer.invoke(mcpSignInChannels.start, ...args),
    cancel: (...args: unknown[]) => ipcRenderer.send(mcpSignInChannels.cancel, ...args),
    onProgress: (listener: unknown) => listen(mcpSignInChannels.progress, listener),
  },
  setup: {
    jobs: () => ipcRenderer.invoke(setupChannels.jobs),
    ...Object.fromEntries(
      [
        "resume",
        "probe",
        "install",
        "update",
        "hurryUpdate",
        "cancelUpdate",
        "updateStops",
        "cancelInstall",
        "dismissInstall",
        "rollbackPreview",
        "rollback",
        "enableLinger",
      ].map((action) => [
        action,
        (...args: unknown[]) => ipcRenderer.invoke(setupChannels.action, action, ...args),
      ]),
    ),
    onProgress: (listener: unknown) => listen(setupChannels.progress, listener),
  },
  prompts: {
    onPrompt: (listener: unknown) => {
      if (isListener(listener)) listener(currentPrompt);
      return listen(promptChannels.changed, listener);
    },
    answer: (machine: unknown, id: unknown, value: unknown) =>
      ipcRenderer.send(promptChannels.answer, machine, id, value),
    cancel: (machine: unknown, id: unknown) => ipcRenderer.send(promptChannels.cancel, machine, id),
    openInBrowser: (machine: unknown, id: unknown) =>
      ipcRenderer.send(promptChannels.open, machine, id),
  },
  machines: {
    list: () => ipcRenderer.invoke(machinesChannels.list),
    onChange: (listener: unknown) => listen(machinesChannels.changed, listener),
    save: (entry: unknown) => ipcRenderer.invoke(machinesChannels.save, entry),
    remove: (id: unknown) => ipcRenderer.invoke(machinesChannels.remove, id),
    connect: (id: unknown) => ipcRenderer.send(machinesChannels.connect, id),
    disconnect: (id: unknown) => ipcRenderer.send(machinesChannels.disconnect, id),
    retry: (id: unknown) => ipcRenderer.send(machinesChannels.retry, id),
    choose: (id: unknown) => ipcRenderer.send(machinesChannels.choose, id),
    chosen: () => ipcRenderer.invoke(machinesChannels.chosen),
    describe: (id: unknown) => ipcRenderer.invoke(machinesChannels.describe, id),
    reached: (id: unknown) => ipcRenderer.invoke(machinesChannels.reached, id),
    trustedWay: (id: unknown) => ipcRenderer.invoke(machinesChannels.trustedWay, id),
    check: (id: unknown, step: unknown) => ipcRenderer.invoke(machinesChannels.check, id, step),
    keyCommand: (id: unknown) => ipcRenderer.invoke(machinesChannels.keyCommand, id),
    setHubWay: (way: unknown) => ipcRenderer.send(machinesChannels.setHubWay, way),
    storeProblem: () => ipcRenderer.invoke(machinesChannels.storeProblem),
    device: () => ipcRenderer.invoke(machinesChannels.device),
    join: (...args: unknown[]) => ipcRenderer.invoke(machinesChannels.join, ...args),
    cancelJoin: (id: unknown, attempt: unknown) =>
      ipcRenderer.send(machinesChannels.cancelJoin, id, attempt),
  },
  server: {
    ...(startup?.localServer !== false && startup?.carriedServer
      ? { install: () => ipcRenderer.invoke(serverChannels.install) }
      : {}),
    getState: (machine: unknown) => ipcRenderer.invoke(serverChannels.getState, machine),
    request: (
      method: unknown,
      params: unknown,
      options: unknown,
      machine: unknown,
      connection: unknown,
      selection: unknown,
    ) =>
      ipcRenderer.invoke(
        serverChannels.request,
        method,
        params,
        options,
        machine,
        connection,
        selection,
      ),
    upload: (
      params: unknown,
      bytes: unknown,
      id: unknown,
      machine: unknown,
      connection: unknown,
      selection: unknown,
    ) => {
      const invoke = (data: ArrayBuffer | number) =>
        ipcRenderer.invoke(serverChannels.upload, params, data, id, machine, connection, selection);
      if (typeof bytes !== "function")
        return bytes instanceof ArrayBuffer && bytes.byteLength <= maxFileBytes
          ? invoke(bytes)
          : undefined;
      const key = ++nextUpload;
      const read = bytes as (offset: number, length: number) => Promise<unknown>;
      const part = (
        _event: unknown,
        source: number,
        request: number,
        offset: number,
        length: number,
      ) => {
        if (key !== source) return;
        const answer = (data: unknown) =>
          ipcRenderer.send(
            serverChannels.uploadPart,
            request,
            data instanceof ArrayBuffer && data.byteLength === length ? data : undefined,
          );
        void Promise.resolve()
          .then(() => read(offset, length))
          .then(answer, () => answer(undefined));
      };
      ipcRenderer.on(serverChannels.uploadPart, part);
      return invoke(key).finally(() => ipcRenderer.off(serverChannels.uploadPart, part));
    },
    dropUpload: (id: unknown, machine: unknown, connection: unknown) =>
      ipcRenderer.send(serverChannels.dropUpload, id, machine, connection),
    sendData: (transfer: unknown, bytes: unknown, machine: unknown, connection: unknown) =>
      ipcRenderer.send(serverChannels.sendData, transfer, bytes, machine, connection),
    retry: (machine: unknown, route: unknown, selection: unknown) =>
      ipcRenderer.send(serverChannels.retry, machine, route, selection),
    onStateChange: (listener: unknown) => listen(serverChannels.stateChanged, listener),
    onEvent: (listener: unknown) => {
      if (!isListener(listener)) return () => {};
      const added = (event: unknown) => listener(event);
      eventListeners.add(added);
      return () => {
        eventListeners.delete(added);
      };
    },
  },
});

if (startup?.update) updatePage = ipcRenderer.sendSync(updates.attach);

if (process.argv.includes("--smoke")) {
  if (startup?.localServer !== false) contextBridge.exposeInMainWorld("smokeMicrophone", true);
  document.addEventListener("securitypolicyviolation", (event) => {
    ipcRenderer.send("csp-violation", event.effectiveDirective, event.blockedURI);
  });
  window.addEventListener("load", () => {
    checkShell(
      {
        step: (name) => ipcRenderer.send("smoke-step", name),
        waitFor: (what) => ipcRenderer.send("smoke-wait", what),
        setColorScheme: (scheme) => ipcRenderer.invoke("smoke-color-scheme", scheme),
        projectFolder: async () => String(await ipcRenderer.invoke("smoke-project")),
        hover: (x, y) => ipcRenderer.invoke("smoke-hover", x, y),
        press: (x, y) => ipcRenderer.invoke("smoke-press", x, y),
        visits: () => ipcRenderer.invoke("smoke-visits") as Promise<ClosedPageVisits>,
        writePage: (text) => ipcRenderer.invoke("smoke-page", text),
        coloursIn: (area) => ipcRenderer.invoke("smoke-colours", area) as Promise<string[]>,
        machineName: async () => String(await ipcRenderer.invoke("smoke-machine-name")),
      },
      startup?.packaged,
      startup?.localServer === false ? startup.app.version : undefined,
    ).then(
      (badge) => ipcRenderer.send("smoke-passed", badge),
      (error: unknown) =>
        ipcRenderer.send("smoke-failed", error instanceof Error ? error.message : String(error)),
    );
  });
}
