import { describe, expect, test, vi } from "vite-plus/test";
import { EventEmitter } from "node:events";
import { AskpassServer } from "./ssh/askpass-server";
import { entry, helper, temporaryFolder } from "./ssh/test-support";
import {
  installBackgroundBridge,
  installLinuxBridge,
  installLinuxPhonesBridge,
  installLogsBridge,
  installReleaseNotesBridge,
  installMicrophoneBridge,
  installSetupBridge,
  installPromptsBridge,
  installMachinesBridge,
  installServerBridge,
  type ServerIpc,
} from "./server-bridge";
import {
  backgroundChannels,
  linuxChannels,
  linuxPhonesChannels,
  microphoneDeniedChannel,
  openLogsChannel,
  releaseNotesChannel,
  setupChannels,
  promptChannels,
  machinesChannels,
  serverChannels,
} from "./server-channels";
import type { PageSink } from "./server-connection";
import type { Machines } from "./ssh/machines";
import type { BackgroundState } from "./background";
import type { PhonesState } from "./wsl/phones";

type Listener = (event: unknown, ...args: unknown[]) => unknown;

function setup() {
  const listeners = new Map<string, Listener>();
  const ipc: ServerIpc = {
    on: (channel, listener) => listeners.set(channel, listener as Listener),
    handle: (channel, listener) => listeners.set(channel, listener as Listener),
  };
  const mainFrame = { name: "main frame" };
  const navigations: (() => void)[] = [];
  const webContents = {
    mainFrame,
    isDestroyed: () => false,
    send: vi.fn(),
    on: (_event: "did-navigate" | "render-process-gone", listener: () => void) =>
      navigations.push(listener),
  };
  const window = { webContents, isDestroyed: () => false };
  let page: PageSink | undefined;
  const state = {
    state: "connecting",
    socket: "~/.whaleshark/server.sock",
    machine: "local",
  } as const;
  const connection = {
    state,
    getState: vi.fn(() => state),
    request: vi.fn(async () => ({
      outcome: "failure" as const,
      machine: "local",
      reason: "timeout" as const,
    })),
    upload: vi.fn(async (_params: unknown, _bytes: unknown) => ({
      outcome: "failure" as const,
      machine: "local",
      reason: "timeout" as const,
    })),
    dropUpload: vi.fn(),
    sendData: vi.fn(),
    retry: vi.fn(),
    acknowledge: vi.fn(),
    attachPage: vi.fn((sink: PageSink | undefined) => {
      page = sink;
    }),
    pageReset: vi.fn(),
  };
  const install = vi.fn(async () => ({ ok: true }));
  installServerBridge(ipc, window, connection, install);
  const send = (channel: string, event: unknown, ...args: unknown[]) =>
    listeners.get(channel)!(event, ...args);
  const own = { sender: webContents, senderFrame: mainFrame };
  return {
    ipc,
    window,
    connection,
    install,
    send,
    own,
    webContents,
    page: () => page!,
    navigations,
  };
}

describe("the server bridge", () => {
  test("a slice comes from the page and upload that opened the transfer", async () => {
    const { connection, send, own, webContents } = setup();
    connection.upload.mockImplementationOnce(async (_, read) => {
      if (typeof read !== "function") throw new Error();
      const slice = (read as (at: number, size: number) => Promise<Uint8Array>)(23, 2);
      const [channel, key, request, offset, length] = webContents.send.mock.calls.at(-1)!;
      expect([channel, key, offset, length]).toEqual([serverChannels.uploadPart, 17, 23, 2]);
      send(channel, { ...own, senderFrame: null }, request, new ArrayBuffer(0));
      send(channel, own, request, Uint8Array.of(4, 5).buffer);
      expect(await slice).toEqual(Uint8Array.of(4, 5));
      return { outcome: "failure", machine: "local", reason: "timeout" };
    });
    await send(serverChannels.upload, own, { name: "film", size: 25 }, 17, 1, "local", 2);
    expect(connection.upload).toHaveBeenCalledOnce();
  });

  test("only sign-out goes through the renderer request bridge", async () => {
    const { connection, send, own } = setup();
    const params = { server: "docs" };
    for (const [method, input] of [
      ["mcp.signInStart", params],
      ["mcp.signInFinish", params],
      ["mcp.signInCancel", params],
      ["browser.announce", { session: "s", generation: "a".repeat(32), shared: true }],
      ["pages.read", { session: "s", page: "p" }],
    ] as const)
      expect(
        send(serverChannels.request, own, method, input, undefined, "local", 5, 3),
      ).toBeUndefined();
    expect(connection.request).not.toHaveBeenCalled();
    await send(serverChannels.request, own, "mcp.signOut", params, undefined, "local", 5, 3);
    expect(connection.request).toHaveBeenCalledWith(
      "mcp.signOut",
      params,
      undefined,
      "local",
      5,
      3,
    );
  });
  test("acts on every message from the window's own page", async () => {
    const { connection, send, own } = setup();
    expect(send(serverChannels.install, own, "local")).toBeUndefined();
    expect(await send(serverChannels.install, own)).toEqual({ ok: true });
    expect(send(serverChannels.getState, own, "local")).toBe(connection.state);
    expect(connection.getState).toHaveBeenCalledWith("local");
    expect(await send(serverChannels.request, own, "ping", {})).toEqual({
      outcome: "failure",
      machine: "local",
      reason: "timeout",
    });
    expect(connection.request).toHaveBeenCalledWith(
      "ping",
      {},
      undefined,
      undefined,
      undefined,
      undefined,
    );
    await send(serverChannels.request, own, "ping", {}, { timeoutMs: 60_000 }, "local", 5, 3);
    expect(connection.request).toHaveBeenLastCalledWith(
      "ping",
      {},
      { timeoutMs: 60_000 },
      "local",
      5,
      3,
    );
    const bytes = new ArrayBuffer(1);
    const params = { name: "n", size: 1 };
    expect(
      await send(serverChannels.upload, own, params, bytes, 3, "local", 5, undefined),
    ).toMatchObject({
      reason: "timeout",
    });
    expect(connection.upload).toHaveBeenCalledWith(params, bytes, 3, "local", 5, undefined);
    send(serverChannels.dropUpload, own, 3, "local", 5);
    expect(connection.dropUpload).toHaveBeenCalledWith(3, "local", 5);
    send(serverChannels.sendData, own, 9, Uint8Array.of(1), "local", 5);
    expect(connection.sendData).toHaveBeenCalledWith(9, Uint8Array.of(1), "local", 5);
    send(serverChannels.retry, own, "local", 5, 7);
    expect(connection.retry).toHaveBeenCalledExactlyOnceWith("local", 5, 7);
    send(serverChannels.acknowledge, own, 3, "local", 5);
    expect(connection.acknowledge).toHaveBeenCalledWith(3, "local", 5);
  });

  const strangers = {
    "another page": { sender: { mainFrame: {} }, senderFrame: {} },
    "a frame inside the page": { sender: "own", senderFrame: { name: "child frame" } },
    "a frame that is gone": { sender: "own", senderFrame: null },
  };

  test.each(Object.entries(strangers))("ignores every message from %s", (_name, stranger) => {
    const { connection, install, send, webContents } = setup();
    const event = {
      ...stranger,
      sender: stranger.sender === "own" ? webContents : stranger.sender,
    };
    expect(send(serverChannels.install, event)).toBeUndefined();
    expect(install).not.toHaveBeenCalled();
    expect(send(serverChannels.getState, event, "local")).toBeUndefined();
    expect(connection.getState).not.toHaveBeenCalled();
    expect(send(serverChannels.request, event, "ping", {})).toBeUndefined();
    expect(
      send(serverChannels.upload, event, { name: "n", size: 0 }, new ArrayBuffer(0), 3, "local", 5),
    ).toBeUndefined();
    send(serverChannels.dropUpload, event, 3, "local", 5);
    send(serverChannels.sendData, event, 9, Uint8Array.of(1), "local", 5);
    expect(connection.upload).not.toHaveBeenCalled();
    expect(connection.dropUpload).not.toHaveBeenCalled();
    expect(connection.sendData).not.toHaveBeenCalled();
    send(serverChannels.retry, event);
    send(serverChannels.acknowledge, event, 1);
    expect(connection.request).not.toHaveBeenCalled();
    expect(connection.retry).not.toHaveBeenCalled();
    expect(connection.acknowledge).not.toHaveBeenCalled();
  });

  test("sends states and events to the page, and forgets what a reloaded page held", () => {
    const { webContents, page, navigations, connection } = setup();
    const state = {
      state: "not-running",
      connectedBefore: false,
      socket: "~/s",
      machine: "local",
    } as const;
    page().state(state);
    page().event({ machine: "local", connection: 1, name: "directory.changed", data: {} });
    expect(webContents.send.mock.calls).toEqual([
      [serverChannels.stateChanged, state],
      [
        serverChannels.event,
        { machine: "local", connection: 1, name: "directory.changed", data: {} },
      ],
    ]);
    for (const navigated of navigations) navigated();
    expect(connection.pageReset).toHaveBeenCalledOnce();
  });
});

describe("the machines bridge", () => {
  function machinesSetup() {
    const listeners = new Map<string, Listener>();
    const ipc: ServerIpc = {
      on: (channel, listener) => listeners.set(channel, listener as Listener),
      handle: (channel, listener) => listeners.set(channel, listener as Listener),
    };
    const mainFrame = { name: "main frame" };
    const webContents = {
      mainFrame,
      isDestroyed: () => false,
      send: vi.fn(),
      on: () => {},
    };
    const window = { webContents, isDestroyed: () => false };
    let changed: ((list: never[]) => void) | undefined;
    const machines = {
      list: vi.fn(() => []),
      onChange: vi.fn((listener: (list: never[]) => void) => {
        changed = listener;
        return () => {};
      }),
      save: vi.fn(() => ({ ok: true as const, id: "0123456789ab" })),
      remove: vi.fn(() => ({ ok: true as const, id: "0123456789ab" })),
      connect: vi.fn(),
      disconnect: vi.fn(),
      retry: vi.fn(async () => {}),
      choose: vi.fn(),
      chosen: vi.fn(() => "local"),
      describe: vi.fn(async () => ({ error: "x" })),
      reached: vi.fn(async () => undefined),
      trustedWay: vi.fn(async () => undefined),
      check: vi.fn(async () => ({ outcome: "passed" as const, detail: "ok" })),
      keyCommand: vi.fn(async () => ({ command: "let in" })),
      storeProblem: vi.fn(() => null),
      device: vi.fn(() => ({ name: "studio", key: "key" })),
      cancelJoin: vi.fn(),
      join: vi.fn(async () => ({ state: "no-access" as const })),
      setHubWay: vi.fn(),
    } satisfies Machines;
    installMachinesBridge(ipc, window, machines);
    const send = (channel: string, event: unknown, ...args: unknown[]) =>
      listeners.get(channel)!(event, ...args);
    return {
      machines,
      send,
      own: { sender: webContents, senderFrame: mainFrame },
      webContents,
      changed: () => changed!,
    };
  }

  test("acts on every message from the window's own page", async () => {
    const { machines, send, own, changed, webContents } = machinesSetup();
    expect(send(machinesChannels.list, own)).toEqual([]);
    expect(send(machinesChannels.save, own, { name: "a" })).toEqual({
      ok: true,
      id: "0123456789ab",
    });
    expect(machines.save).toHaveBeenCalledWith({ name: "a" });
    expect(send(machinesChannels.remove, own, "x")).toMatchObject({ ok: true });
    expect(send(machinesChannels.chosen, own)).toBe("local");
    expect(await send(machinesChannels.describe, own, "x")).toEqual({ error: "x" });
    await send(machinesChannels.reached, own, "x");
    expect(machines.reached).toHaveBeenCalledWith("x");
    await send(machinesChannels.trustedWay, own, "x");
    expect(machines.trustedWay).toHaveBeenCalledWith("x");
    expect(await send(machinesChannels.check, own, "x", "port")).toEqual({
      outcome: "passed",
      detail: "ok",
    });
    expect(machines.check).toHaveBeenCalledWith("x", "port");
    expect(await send(machinesChannels.keyCommand, own, "x")).toEqual({ command: "let in" });
    expect(machines.keyCommand).toHaveBeenCalledWith("x");
    expect(send(machinesChannels.storeProblem, own)).toBeNull();
    expect(send(machinesChannels.device, own)).toEqual({ name: "studio", key: "key" });
    expect(await send(machinesChannels.join, own, { id: "x" }, "try", "one")).toEqual({
      state: "no-access",
    });
    expect(machines.join).toHaveBeenCalledWith({ id: "x" }, "try", "one");
    await send(machinesChannels.join, own, { id: "x" }, "let-in", "two", "saved");
    expect(machines.join).toHaveBeenCalledWith({ id: "x" }, "let-in", "two", "saved");
    send(machinesChannels.cancelJoin, own, "x", "one");
    expect(machines.cancelJoin).toHaveBeenCalledWith("x", "one");
    send(machinesChannels.connect, own, "a");
    send(machinesChannels.disconnect, own, "b");
    send(machinesChannels.retry, own, "c");
    send(machinesChannels.choose, own, "d");
    expect(machines.connect).toHaveBeenCalledWith("a");
    expect(machines.disconnect).toHaveBeenCalledWith("b");
    expect(machines.retry).toHaveBeenCalledWith("c");
    expect(machines.choose).toHaveBeenCalledWith("d");
    send(machinesChannels.setHubWay, own, { hub: "e", computers: [] });
    expect(machines.setHubWay).toHaveBeenCalledWith({ hub: "e", computers: [] });
    changed()([]);
    expect(webContents.send).toHaveBeenCalledWith(machinesChannels.changed, []);
  });

  test.each([
    ["another page", { sender: { mainFrame: {} }, senderFrame: {} }],
    ["a frame that is gone", { sender: "own", senderFrame: null }],
  ])("ignores every message from %s", (_name, stranger) => {
    const { machines, send, webContents } = machinesSetup();
    const event = {
      ...stranger,
      sender: stranger.sender === "own" ? webContents : stranger.sender,
    };
    for (const channel of [
      machinesChannels.list,
      machinesChannels.save,
      machinesChannels.remove,
      machinesChannels.chosen,
      machinesChannels.describe,
      machinesChannels.reached,
      machinesChannels.trustedWay,
      machinesChannels.check,
      machinesChannels.keyCommand,
      machinesChannels.storeProblem,
      machinesChannels.device,
      machinesChannels.join,
      machinesChannels.cancelJoin,
      machinesChannels.connect,
      machinesChannels.disconnect,
      machinesChannels.retry,
      machinesChannels.choose,
      machinesChannels.setHubWay,
    ]) {
      expect(send(channel, event, "x")).toBeUndefined();
    }
    for (const method of Object.values(machines)) expect(method).not.toHaveBeenCalledWith("x");
    expect(machines.list).not.toHaveBeenCalled();
  });
});

test.each(["did-navigate", "render-process-gone", "closed"])(
  "only the initiating main frame can act until %s",
  async (event) => {
    const { path, remove } = await temporaryFolder();
    const prompts = new AskpassServer();
    try {
      expect(await prompts.listen(path, process.execPath, helper)).toBe(true);
      const ipc = Object.assign(new EventEmitter(), { handle: vi.fn() });
      const webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send: vi.fn(),
        isDestroyed: () => false,
      });
      const window = Object.assign(new EventEmitter(), {
        webContents,
        isFocused: () => false,
        isDestroyed: () => false,
        flashFrame: vi.fn(),
      });
      const open = vi.fn(async () => {});
      installPromptsBridge(ipc, window, prompts, open);
      webContents.emit("did-navigate");
      const cancel = vi.fn(() => attempt?.end());
      const attempt = prompts.begin(entry, vi.fn(), cancel)!;
      const address = "https://login.tailscale.com/a/one";
      attempt.banner(address);
      expect(window.flashFrame).toHaveBeenCalledWith(true);
      window.emit("focus");
      expect(window.flashFrame).toHaveBeenLastCalledWith(false);
      window.emit("blur");
      expect(window.flashFrame).toHaveBeenLastCalledWith(true);
      const [channel, shown] = webContents.send.mock.calls[0];
      expect(channel).toBe(promptChannels.changed);
      expect(shown.address).toBe(address);
      const own = { sender: webContents, senderFrame: webContents.mainFrame };
      const args = [entry.id, shown.id];
      const respond = vi.spyOn(prompts, "respond");
      for (const stranger of [
        { ...own, sender: {} },
        { ...own, senderFrame: null },
        { ...own, senderFrame: {} },
      ]) {
        ipc.emit(promptChannels.open, stranger, ...args);
        ipc.emit(promptChannels.cancel, stranger, ...args);
        ipc.emit(promptChannels.answer, stranger, ...args, "wrong");
      }
      ipc.emit(promptChannels.open, own, ...args, "https://example.test");
      ipc.emit(promptChannels.answer, own, ...args);
      ipc.emit(promptChannels.cancel, own);
      expect(respond).not.toHaveBeenCalled();
      ipc.emit(promptChannels.open, own, {}, shown.id);
      ipc.emit(promptChannels.cancel, own, entry.id, []);
      ipc.emit(promptChannels.answer, own, ...args, "yes");
      expect(open).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      ipc.emit(promptChannels.open, own, ...args);
      expect(open).toHaveBeenCalledExactlyOnceWith(address);
      webContents.mainFrame = {};
      ipc.emit(
        promptChannels.open,
        { sender: webContents, senderFrame: webContents.mainFrame },
        ...args,
      );
      expect(open).toHaveBeenCalledOnce();
      attempt.banner(address + "2");
      expect(webContents.send).toHaveBeenCalledOnce();
      (event === "closed" ? window : webContents).emit(event);
      expect(cancel).toHaveBeenCalledExactlyOnceWith("Cancelled");
      ipc.emit(promptChannels.open, own, ...args);
      expect(open).toHaveBeenCalledOnce();
    } finally {
      prompts.close();
      await remove();
    }
  },
);

test("only the main frame can change a machine or receive progress", async () => {
  const { ipc, window, send, own, webContents, install } = setup();
  const invoke = vi.fn(async () => ({ ok: true as const }));
  const setupPart = {
    jobs: vi.fn(() => []),
    progress: (_value: import("./setup/actions").Progress) => {},
  };
  installSetupBridge(ipc, window, setupPart, { invoke });
  expect(send(setupChannels.jobs, { ...own, senderFrame: {} })).toBeUndefined();
  expect(send(setupChannels.jobs, own, "extra")).toBeUndefined();
  expect(send(setupChannels.jobs, own)).toEqual([]);
  expect(setupPart.jobs).toHaveBeenCalledOnce();
  const args = ["update", entry.id, "now"];
  expect(send(setupChannels.action, { ...own, senderFrame: {} }, ...args)).toBeUndefined();
  expect(await send(setupChannels.action, own, ...args)).toEqual({ ok: true });
  expect(invoke).toHaveBeenCalledExactlyOnceWith(...args);
  const event = { machine: entry.id, step: "install" as const };
  setupPart.progress(event);
  window.isDestroyed = () => true;
  setupPart.progress(event);
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(setupChannels.progress, event);
  expect(send(setupChannels.action, own, ...args)).toBeUndefined();
  expect(send(serverChannels.install, own, entry.id)).toBeUndefined();
  expect(install).not.toHaveBeenCalled();
});

test("only the main frame can ask for microphone denial without arguments", () => {
  const { ipc, window, send, own } = setup();
  const read = vi.fn(() => true);
  installMicrophoneBridge(ipc, window, read);
  for (const wrong of [
    { ...own, sender: {} },
    { ...own, senderFrame: {} },
    { ...own, senderFrame: null },
  ])
    expect(send(microphoneDeniedChannel, wrong)).toBeUndefined();
  expect(send(microphoneDeniedChannel, own, "camera")).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(send(microphoneDeniedChannel, own)).toBe(true);
  read.mockReturnValue(false);
  expect(send(microphoneDeniedChannel, own)).toBe(false);
  window.isDestroyed = () => true;
  expect(send(microphoneDeniedChannel, own)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
});

test("only the main frame can open the way for phones, and it closes when the page goes", async () => {
  const { ipc, window, send, own, webContents, navigations } = setup();
  let tell!: (state: PhonesState) => void;
  const phones = {
    state: { open: false },
    onChange: (listener: typeof tell) => {
      tell = listener;
      return () => {};
    },
    needs: vi.fn(async () => ({ permission: true })),
    prepare: vi.fn(async () => ({ message: "No" })),
    done: vi.fn(),
    renew: vi.fn(async () => ({ ok: true as const })),
    later: vi.fn(),
    look: vi.fn(),
    stopAllowing: vi.fn(async () => ({ ok: true as const })),
  };
  installLinuxPhonesBridge(ipc, window, phones);
  const { state, changed, needs, prepare, done, renew, later } = linuxPhonesChannels;
  const other = { ...own, senderFrame: {} };
  for (const channel of [state, needs, done, renew, later])
    expect(send(channel, other)).toBeUndefined();
  expect(send(prepare, other, "public", true)).toBeUndefined();
  expect(send(prepare, own, "private", true)).toBeUndefined();
  expect(send(prepare, own, "public", "yes")).toBeUndefined();
  expect(phones.needs).not.toHaveBeenCalled();
  expect(phones.prepare).not.toHaveBeenCalled();
  for (const run of [phones.done, phones.renew, phones.later]) expect(run).not.toHaveBeenCalled();

  expect(send(state, own)).toEqual({ open: false });
  expect(await send(needs, own)).toEqual({ permission: true });
  expect(await send(prepare, own, "public", false)).toEqual({ message: "No" });
  expect(phones.prepare).toHaveBeenCalledExactlyOnceWith({ network: "public", unblock: false });
  expect(phones.look).toHaveBeenCalledOnce();
  const { stopAllowing } = linuxPhonesChannels;
  expect(send(stopAllowing, other, "public")).toBeUndefined();
  expect(send(stopAllowing, own, "private")).toBeUndefined();
  expect(await send(stopAllowing, own, "public")).toEqual({ ok: true });
  expect(phones.stopAllowing).toHaveBeenCalledExactlyOnceWith("public");
  expect(await send(renew, own)).toEqual({ ok: true });
  send(later, own);
  expect(phones.later).toHaveBeenCalledOnce();
  send(done, own);
  expect(phones.done).toHaveBeenCalledOnce();
  navigations.at(-1)!();
  expect(phones.done).toHaveBeenCalledTimes(2);

  tell({ open: true });
  window.isDestroyed = () => true;
  tell({ open: false });
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(changed, { open: true });
});

test("only the main frame can keep the app running, and it hears when its window is closed", async () => {
  const { ipc, window, send, own, webContents } = setup();
  let tell!: (state: BackgroundState) => void;
  let closed!: () => void;
  const background = {
    state: { on: false },
    onChange: (listener: typeof tell) => (tell = listener),
    onClosed: (listener: typeof closed) => (closed = listener),
    set: vi.fn(async () => ({ ok: true as const })),
    look: vi.fn(async () => {}),
  };
  installBackgroundBridge(ipc, window, background);
  const other = { ...own, senderFrame: {} };
  expect(send(backgroundChannels.state, other)).toBeUndefined();
  expect(send(backgroundChannels.set, other, true)).toBeUndefined();
  expect(send(backgroundChannels.set, own, 1)).toBeUndefined();
  expect(background.set).not.toHaveBeenCalled();
  expect(background.look).not.toHaveBeenCalled();
  expect(send(backgroundChannels.state, own)).toEqual({ on: false });
  expect(await send(backgroundChannels.set, own, true)).toEqual({ ok: true });
  tell({ on: true });
  closed();
  expect(webContents.send.mock.calls).toEqual([
    [backgroundChannels.changed, { on: true }],
    [backgroundChannels.closed],
  ]);
});

test("only the main frame can open the logs folder, without arguments", async () => {
  const { ipc, window, send, own } = setup();
  const open = vi.fn(async () => "");
  installLogsBridge(ipc, window, open);
  expect(send(openLogsChannel, { ...own, senderFrame: {} })).toBeUndefined();
  expect(send(openLogsChannel, own, "/etc")).toBeUndefined();
  expect(open).not.toHaveBeenCalled();
  expect(await send(openLogsChannel, own)).toBe("");
  expect(open).toHaveBeenCalledOnce();
});

test("only the main frame can read the release notes, and it cannot name a version", async () => {
  const { ipc, window, send, own } = setup();
  const read = vi.fn(async () => ({ notes: "" }));
  installReleaseNotesBridge(ipc, window, read);
  expect(send(releaseNotesChannel, { ...own, senderFrame: {} })).toBeUndefined();
  expect(send(releaseNotesChannel, own, "9.9.9")).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  expect(await send(releaseNotesChannel, own)).toEqual({ notes: "" });
  window.isDestroyed = () => true;
  expect(send(releaseNotesChannel, own)).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
});

test("browser commands and changes stay on the live main frame", async () => {
  const { installBrowserBridge } = await import("./server-bridge");
  const { browserChannels } = await import("./server-channels");
  const { ipc, window, send, own, webContents } = setup();
  const request = vi.fn(async () => 1);
  const notify = installBrowserBridge(ipc, window, request);
  const call = (event: unknown, ...args: unknown[]) =>
    send(browserChannels.request, event, ...args);
  expect(await call(own, {})).toBe(1);
  call({ ...own, sender: {} }, {});
  call({ ...own, senderFrame: {} }, {});
  call({ ...own, senderFrame: null }, {});
  call(own, {}, 1);
  notify(1);
  notify(-1);
  notify(1.5);
  notify(Number.MAX_SAFE_INTEGER + 1);
  window.isDestroyed = () => true;
  call(own, {});
  notify(2);
  window.isDestroyed = () => false;
  webContents.isDestroyed = () => true;
  notify(3);
  call(own, {});
  expect(request).toHaveBeenCalledTimes(1);
  expect(webContents.send).toHaveBeenCalledExactlyOnceWith(browserChannels.changed, 1);
});

test("picked and dropped folders use the same Linux system", async () => {
  const { ipc, window, send, own } = setup();
  const pick = vi.fn(async () => "D:\\Work\\Meadow");
  const unc = "\\\\wsl.localhost\\Ubuntu\\home\\me";
  const folder = vi.fn(async (path: string) => ({
    path: path === unc ? "/home/me" : "/mnt/d/Work/Meadow",
  }));
  installLinuxBridge(
    ipc,
    window,
    { state: { systems: [], chosen: null }, choose: () => false, onChange: () => () => {}, folder },
    () => {},
    pick,
  );
  expect(await send(linuxChannels.folder, own, unc)).toEqual({ path: "/home/me" });
  expect(pick).not.toHaveBeenCalled();
  expect(await send(linuxChannels.folder, own)).toEqual({ path: "/mnt/d/Work/Meadow" });
  expect(folder.mock.calls).toEqual([[unc], ["D:\\Work\\Meadow"]]);
});
