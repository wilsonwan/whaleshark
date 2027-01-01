import { quitKeyChannels, windowChannels } from "./window-channels";
import { updates } from "./update/channels";
import { notificationChannels } from "./notification-channels";
import { maxFileBytes } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import {
  backgroundChannels,
  linuxChannels,
  windowsServerChannels,
  mcpSignInChannels,
  setupChannels,
  microphoneDeniedChannel,
  machinesChannels,
  promptChannels,
  releaseNotesChannel,
  serverChannels,
  startupSwitch,
} from "./server-channels";

const exposed: Record<string, Record<string, (...args: unknown[]) => unknown>> = {};
const ipcRenderer = {
  sendSync: vi.fn(),
  invoke: vi.fn(async (..._args: unknown[]): Promise<unknown> => "answer"),
  send: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
};

const executeInMainWorld = vi.fn((_script: { func: () => void }) => {});

vi.mock("electron", () => ({
  webUtils: { getPathForFile: (file: File) => file.name },
  contextBridge: {
    executeInMainWorld,
    exposeInMainWorld: (_name: string, api: typeof exposed) => Object.assign(exposed, api),
  },
  ipcRenderer,
}));

beforeEach(async () => {
  for (const key of Object.keys(exposed)) delete exposed[key];
  vi.resetModules();
  vi.clearAllMocks();
  await import("./preload");
});

test("native Linux exposes the background channels independently of the Windows subsystem", async () => {
  expect(exposed.background).toBeUndefined();
  process.argv.push(startupSwitch + JSON.stringify({ platform: "linux" }));
  try {
    vi.resetModules();
    await import("./preload");
    expect(exposed.linux).toBeUndefined();
    const background = exposed.background!;
    await background.state!();
    await background.set!(true);
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [backgroundChannels.state],
      [backgroundChannels.set, true],
    ]);
    const closed = vi.fn();
    const stop = background.onClosed!(closed) as () => void;
    const forward = ipcRenderer.on.mock.calls.find(
      ([channel]) => channel === backgroundChannels.closed,
    )![1];
    forward({});
    expect(closed).toHaveBeenCalledOnce();
    stop();
    expect(ipcRenderer.off).toHaveBeenCalledWith(backgroundChannels.closed, forward);
  } finally {
    process.argv.pop();
  }
});

test("restart waits for the current page's answer", async () => {
  const window = exposed.window!;
  const off = window.onBeforeRestart!(async () => false) as () => void;
  expect(await window.prepareRestart!(true)).toBe(false);
  off();
  expect(await window.prepareRestart!(true)).toBeUndefined();
});

test("the page chooses how Ctrl+Q quits, and hears what to say about it until it stops", () => {
  const quitKey = exposed.quitKey!;
  quitKey.set!("twice");
  expect(ipcRenderer.send.mock.calls).toEqual([[quitKeyChannels.set, "twice"]]);
  const listener = vi.fn();
  const stop = quitKey.onHint!(listener) as () => void;
  const forward = ipcRenderer.on.mock.calls.find(
    ([channel]) => channel === quitKeyChannels.hint,
  )![1] as (event: unknown, value: unknown) => void;
  forward({}, "release");
  expect(listener.mock.calls).toEqual([["release"]]);
  stop();
  expect(ipcRenderer.off).toHaveBeenCalledWith(quitKeyChannels.hint, forward);
});

test("a request from the page carries its options and its machine", async () => {
  expect(await exposed.server!.request!("ping", {}, { timeoutMs: 1 }, "local", 2, 4)).toBe(
    "answer",
  );
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [serverChannels.request, "ping", {}, { timeoutMs: 1 }, "local", 2, 4],
  ]);
});

test("the page reads the release notes without a say in the version", async () => {
  expect(await exposed.releaseNotes!.read!("9.9.9")).toBe("answer");
  expect(ipcRenderer.invoke.mock.calls).toEqual([[releaseNotesChannel]]);
});

describe("the machines part of the desktop interface", () => {
  test("invokes the main process for what returns an answer", async () => {
    const machines = exposed.machines!;
    expect(await machines.join!({ id: "x" }, "try", "one")).toBe("answer");
    expect(await machines.join!({ id: "x" }, "let-in", "two", "saved")).toBe("answer");
    expect(await machines.list!()).toBe("answer");
    expect(await machines.save!({ name: "a" })).toBe("answer");
    expect(await machines.remove!("x")).toBe("answer");
    expect(await machines.chosen!()).toBe("answer");
    expect(await machines.describe!("x")).toBe("answer");
    expect(await machines.storeProblem!()).toBe("answer");
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [machinesChannels.join, { id: "x" }, "try", "one"],
      [machinesChannels.join, { id: "x" }, "let-in", "two", "saved"],
      [machinesChannels.list],
      [machinesChannels.save, { name: "a" }],
      [machinesChannels.remove, "x"],
      [machinesChannels.chosen],
      [machinesChannels.describe, "x"],
      [machinesChannels.storeProblem],
    ]);
    machines.cancelJoin!("x", "one");
    machines.connect!("a");
    machines.disconnect!("b");
    machines.retry!("c");
    machines.choose!("d");
    machines.setHubWay!(null);
    expect(ipcRenderer.send.mock.calls).toEqual([
      [machinesChannels.cancelJoin, "x", "one"],
      [machinesChannels.connect, "a"],
      [machinesChannels.disconnect, "b"],
      [machinesChannels.retry, "c"],
      [machinesChannels.choose, "d"],
      [machinesChannels.setHubWay, null],
    ]);
  });

  test("a change listener hears the list and can stop; a listener that is not a function is ignored", () => {
    const listener = vi.fn();
    const stop = exposed.machines!.onChange!(listener) as () => void;
    const forward = ipcRenderer.on.mock.calls.find(
      ([channel]) => channel === machinesChannels.changed,
    )![1] as (event: unknown, value: unknown) => void;
    forward({}, [1]);
    expect(listener).toHaveBeenCalledWith([1]);
    stop();
    expect(ipcRenderer.off).toHaveBeenCalledWith(machinesChannels.changed, forward);
    const none = exposed.machines!.onChange!("x") as () => void;
    expect(() => none()).not.toThrow();
  });
});

test("a streamed upload answers one slice request and removes its listener", async () => {
  const read = vi.fn(async () => new ArrayBuffer(2));
  ipcRenderer.invoke.mockImplementationOnce(async (_, params, key) => {
    const handler = ipcRenderer.on.mock.calls.find(
      ([channel]) => channel === serverChannels.uploadPart,
    )![1];
    handler({}, key, 7, 10, 2);
    await vi.waitFor(() => expect(ipcRenderer.send).toHaveBeenCalled());
    expect(ipcRenderer.send).toHaveBeenCalledWith(serverChannels.uploadPart, 7, new ArrayBuffer(2));
    return "answer";
  });
  await exposed.server!.upload!({ name: "a", size: 12 }, read, 1, "local", 2);
  expect(read).toHaveBeenCalledWith(10, 2);
  expect(ipcRenderer.off).toHaveBeenCalledWith(serverChannels.uploadPart, expect.any(Function));
});

test("uploads and cancellations carry the call id and machine, and oversized buffers never reach IPC", async () => {
  const params = { name: "n", size: maxFileBytes };
  const bytes = new ArrayBuffer(maxFileBytes);
  expect(await exposed.server!.upload!(params, bytes, 1, "local", 2, 4)).toBe("answer");
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    serverChannels.upload,
    params,
    bytes,
    1,
    "local",
    2,
    4,
  );
  exposed.server!.dropUpload!(1, "local", 2);
  expect(ipcRenderer.send).toHaveBeenCalledWith(serverChannels.dropUpload, 1, "local", 2);
  exposed.server!.sendData!(9, Uint8Array.of(1), "local", 2);
  expect(ipcRenderer.send).toHaveBeenCalledWith(
    serverChannels.sendData,
    9,
    Uint8Array.of(1),
    "local",
    2,
  );
  await exposed.server!.upload!(params, new ArrayBuffer(maxFileBytes + 1), 2, "local");
  await exposed.server!.upload!(params, { byteLength: 1 }, 3, "local");
  expect(ipcRenderer.invoke).toHaveBeenCalledOnce();
});

test("only a carried server exposes install and its version", async () => {
  expect(exposed.server!.install).toBeUndefined();
  const startup = {
    instance: { kind: "default" },
    app: { version: "1.0.0" },
    carriedServer: { version: "1.0.0" },
    packaged: true,
    sshMultiplexing: false,
  };
  process.argv.push(startupSwitch + JSON.stringify(startup));
  try {
    vi.resetModules();
    await import("./preload");
    expect(exposed.instance).toEqual(startup.instance);
    expect(exposed.sshMultiplexing).toBe(false);
    expect(exposed.app).toEqual(startup.app);
    expect(exposed.carriedServer).toEqual(startup.carriedServer);
    await exposed.server!.install!();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(serverChannels.install);
  } finally {
    process.argv.pop();
  }
});

test("prompt listeners get the current question, and button actions send only the required values", () => {
  const prompts = exposed.prompts;
  const first = vi.fn();
  const stop = prompts.onPrompt(first) as () => void;
  expect(first).toHaveBeenCalledExactlyOnceWith(null);
  const change = (value: unknown) => {
    for (const [channel, forward] of ipcRenderer.on.mock.calls)
      if (channel === promptChannels.changed) forward({}, value);
  };
  const question = { id: "q", machine: "m", kind: "password", text: "Password:" };
  change(question);
  expect(first).toHaveBeenLastCalledWith(question);
  const second = vi.fn();
  prompts.onPrompt(second);
  expect(second).toHaveBeenCalledExactlyOnceWith(question);
  prompts.answer("m", "q", "value");
  prompts.cancel("m", "q");
  prompts.openInBrowser("m", "q", "https://example.test");
  expect(ipcRenderer.send.mock.calls).toEqual([
    [promptChannels.answer, "m", "q", "value"],
    [promptChannels.cancel, "m", "q"],
    [promptChannels.open, "m", "q"],
  ]);
  change(null);
  expect(second).toHaveBeenLastCalledWith(null);
  stop();
  expect(ipcRenderer.off).toHaveBeenCalledWith(promptChannels.changed, expect.any(Function));
});

test("an element that moves in the document can keep running, and the shell gets nothing else", () => {
  expect(executeInMainWorld).toHaveBeenCalledOnce();
  const { func, ...rest } = executeInMainWorld.mock.calls[0]![0];
  expect(rest).toEqual({});
  class Element {}
  vi.stubGlobal("HTMLElement", Element);
  func();
  vi.unstubAllGlobals();
  expect(Object.keys(Element.prototype)).toEqual(["connectedMoveCallback"]);
});

test("the pages interface exposes only view controls and state changes", () => {
  const pages = exposed.pages!;
  expect(Object.keys(pages).sort()).toEqual([
    "capture",
    "close",
    "element",
    "onChange",
    "open",
    "shortcuts",
    "style",
    "whole",
  ]);
  const key = { machine: "local", session: "s", page: "p", load: 1 };
  pages.open!(key);
  pages.whole!(key, true);
  pages.style!({ scheme: "dark" }, { scheme: "light" });
  pages.close!(key);
  pages.shortcuts!([]);
  expect(ipcRenderer.send.mock.calls).toEqual([
    ["pages:open", key],
    ["pages:whole", key, true],
    ["pages:style", { scheme: "dark" }, { scheme: "light" }],
    ["pages:close", key],
    ["pages:shortcuts", []],
  ]);
  pages.capture!(key);
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("pages:capture", key);
  pages.element!(key, { x: 0, y: 1 });
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith("pages:element", key, { x: 0, y: 1 });
  const listener = vi.fn();
  const off = pages.onChange!(listener) as () => void;
  const fn = ipcRenderer.on.mock.calls.find(([name]) => name === "pages:changed")![1] as (
    event: unknown,
    value: unknown,
  ) => void;
  fn({}, { load: 1, state: "ready" });
  expect(listener).toHaveBeenCalledExactlyOnceWith({ load: 1, state: "ready" });
  off();
  expect(ipcRenderer.off).toHaveBeenCalledWith("pages:changed", fn);
});

test("setup keeps the named machine, arguments and a removable progress listener", async () => {
  const setup = exposed.setup!;
  expect(await setup.jobs!()).toBe("answer");
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(setupChannels.jobs);
  await setup.resume!("local");
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(setupChannels.action, "resume", "local");
  const id = "0123456789ab";
  for (const action of [
    "probe",
    "install",
    "update",
    "rollbackPreview",
    "rollback",
    "enableLinger",
    "hurryUpdate",
    "cancelUpdate",
    "updateStops",
    "cancelInstall",
    "dismissInstall",
  ]) {
    const args = action === "update" ? [id, "now"] : [id];
    expect(await setup[action]!(...args)).toBe("answer");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(setupChannels.action, action, ...args);
  }
  const listener = vi.fn();
  const stop = setup.onProgress!(listener) as () => void;
  const forward = ipcRenderer.on.mock.calls.find(
    ([channel]) => channel === setupChannels.progress,
  )![1] as (event: unknown, data: unknown) => void;
  const event = { machine: id, step: "download" };
  forward({}, event);
  expect(listener).toHaveBeenCalledExactlyOnceWith(event);
  stop();
  expect(ipcRenderer.off).toHaveBeenCalledWith(setupChannels.progress, forward);
});

test("the notifications part forwards only values and both listeners can unsubscribe", async () => {
  const part = exposed.notifications!;
  expect(await part.supported!()).toBe("answer");
  expect(await part.focused!()).toBe("answer");
  expect(await part.setBadge!(0)).toBe("answer");
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [notificationChannels.supported],
    [notificationChannels.focused],
    [notificationChannels.setBadge, 0],
  ]);
  const item = { key: "local/s", title: "Title", body: "Body", silent: true, urgency: "low" };
  expect(await part.show!(item)).toBe("answer");
  part.close!(item.key);
  expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(notificationChannels.show, item);
  expect(ipcRenderer.send).toHaveBeenCalledExactlyOnceWith(notificationChannels.close, item.key);
  for (const [method, channel, value] of [
    ["onFocusChange", notificationChannels.focusChange, true],
    ["onClick", notificationChannels.click, item.key],
  ] as const) {
    const listener = vi.fn();
    const stop = part[method]!(listener) as () => void;
    const forward = ipcRenderer.on.mock.calls.find(([name]) => name === channel)![1] as (
      event: unknown,
      value: unknown,
    ) => void;
    forward({}, value);
    expect(listener).toHaveBeenCalledExactlyOnceWith(value);
    stop();
    expect(ipcRenderer.off).toHaveBeenCalledWith(channel, forward);
  }
});

test("addresses reads and retries and acknowledges once after every delivery", () => {
  const server = exposed.server!;
  const remote = "abcdef012345";
  void server.getState!(remote);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(serverChannels.getState, remote);
  server.retry!(remote, 5, 7);
  expect(ipcRenderer.send).toHaveBeenCalledWith(serverChannels.retry, remote, 5, 7);
  const forward = ipcRenderer.on.mock.calls.find(
    ([channel]) => channel === serverChannels.event,
  )![1];
  const first = { machine: remote, connection: 3 };
  const second = { machine: "local", connection: 2 };
  const calls: unknown[] = [];
  const microtasks = vi.spyOn(globalThis, "queueMicrotask").mockImplementation(() => {});
  try {
    const stop = server.onEvent!(() => {
      throw new Error("listener");
    }) as () => void;
    const off = server.onEvent!((value: unknown) =>
      calls.push(value, ipcRenderer.send.mock.calls.length),
    ) as () => void;
    forward({}, first);
    stop();
    forward({}, second);
    off();
    forward({}, first);
    expect(calls).toEqual([first, 1, second, 2]);
    expect(microtasks).toHaveBeenCalledOnce();
    expect(ipcRenderer.send.mock.calls.slice(1)).toEqual([
      [serverChannels.acknowledge, 1, remote, 3],
      [serverChannels.acknowledge, 1, "local", 2],
      [serverChannels.acknowledge, 1, remote, 3],
    ]);
  } finally {
    microtasks.mockRestore();
  }
});

test("the Windows preload exposes only remote capabilities and a no-argument microphone check", async () => {
  process.argv.push(
    startupSwitch +
      JSON.stringify({
        platform: "windows",
        localServer: false,
        carriedServer: { version: "1.0.0" },
      }),
  );
  try {
    vi.resetModules();
    await import("./preload");
    expect(exposed).toMatchObject({ platform: "windows", localServer: false });
    expect(exposed).not.toHaveProperty("carriedServer");
    expect(exposed.server).not.toHaveProperty("install");
    const check = exposed.microphoneDenied as unknown as (...args: unknown[]) => Promise<boolean>;
    expect(await check("camera")).toBe(false);
    expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(microphoneDeniedChannel);
  } finally {
    process.argv.pop();
  }
});

test("a server in Linux on Windows brings the choice of a system and no carried server", async () => {
  process.argv.push(
    startupSwitch + JSON.stringify({ platform: "windows", localServer: true, linux: true }),
  );
  try {
    vi.resetModules();
    await import("./preload");
    expect(exposed).toMatchObject({ platform: "windows", localServer: true });
    expect(exposed.server).not.toHaveProperty("install");
    expect(exposed.background).toBeUndefined();
    expect(exposed.linux).toHaveProperty("background");
    const linux = exposed.linux as unknown as Record<string, (...args: unknown[]) => unknown>;
    const path = exposed.droppedPath as unknown as (file: File) => Promise<string>;
    const unc = "\\\\wsl.localhost\\Ubuntu\\home\\me";
    ipcRenderer.invoke.mockResolvedValueOnce({ path: "/home/me" });
    expect(await path(new File([], unc))).toBe("/home/me");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(linuxChannels.folder, unc);
    linux.choose!("{id}");
    expect(ipcRenderer.send).toHaveBeenLastCalledWith(linuxChannels.choose, "{id}");
    await linux.enableSystemd!("{id}");
    expect(ipcRenderer.invoke).toHaveBeenLastCalledWith(
      setupChannels.action,
      "enableSystemd",
      "local",
      "{id}",
    );
  } finally {
    process.argv.pop();
  }
});

test("only eligible pages expose update actions and subscribe for their own lifetime", async () => {
  expect(exposed.update).toBeUndefined();
  ipcRenderer.sendSync.mockReturnValueOnce(7).mockReturnValueOnce(true);
  process.argv.push(startupSwitch + JSON.stringify({ update: true }));
  try {
    vi.resetModules();
    await import("./preload");
    const update = exposed.update;
    expect(Object.keys(update).sort()).toEqual([
      "busy",
      "cancel",
      "check",
      "download",
      "later",
      "onChange",
      "setAutomatic",
      "state",
    ]);
    expect(ipcRenderer.sendSync).toHaveBeenCalledWith(updates.attach);
    expect(update.busy("upload", true)).toBe(true);
    expect(ipcRenderer.sendSync).toHaveBeenCalledWith(updates.busy, 7, "upload", true);
    await update.later("1.2.3", 5);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(updates.action, 7, "later", "1.2.3", 5);
    await update.download("1.2.3", 5);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(updates.action, 7, "download", "1.2.3", 5);
    const listener = vi.fn();
    const off = update.onChange(listener) as () => void;
    const forward = ipcRenderer.on.mock.calls.find(([name]) => name === updates.changed)![1];
    forward({}, 6, "late");
    forward({}, 7, "live");
    expect(listener).toHaveBeenCalledExactlyOnceWith("live");
    off();
    expect(ipcRenderer.off).toHaveBeenCalledWith(updates.changed, forward);
  } finally {
    process.argv.pop();
  }
});

test("MCP sign-in exposes only a start, cancellation and progress for the page", async () => {
  const api = exposed.mcpSignIn!;
  expect(Object.keys(api).sort()).toEqual(["cancel", "onProgress", "start"]);
  expect(await api.start!("local", "docs")).toBe("answer");
  expect(ipcRenderer.invoke.mock.calls).toEqual([[mcpSignInChannels.start, "local", "docs"]]);
  api.cancel!("local", "docs");
  expect(ipcRenderer.send.mock.calls).toEqual([[mcpSignInChannels.cancel, "local", "docs"]]);
  const receive = vi.fn();
  const off = api.onProgress!(receive) as () => void;
  const forward = ipcRenderer.on.mock.calls.find(
    ([channel]) => channel === mcpSignInChannels.progress,
  )![1] as (event: unknown, value: unknown) => void;
  const value = { machine: "local", server: "docs", stage: "starting" };
  forward({}, value);
  expect(receive).toHaveBeenCalledExactlyOnceWith(value);
  off();
  expect(ipcRenderer.off).toHaveBeenCalledExactlyOnceWith(mcpSignInChannels.progress, forward);
});

test("browser IPC carries a command or a revision and exposes no stream operations", async () => {
  const { browserChannels } = await import("./server-channels");
  const browser = exposed.browser!;
  expect(Object.keys(browser).sort()).toEqual(["onChange", "onView", "request"]);
  await browser.request!({ action: "list" });
  expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(browserChannels.request, {
    action: "list",
  });
  const receive = vi.fn();
  const off = browser.onChange!(receive) as () => void;
  const [channel, handler] = ipcRenderer.on.mock.calls.at(-1)!;
  expect(channel).toBe(browserChannels.changed);
  handler({}, 42);
  expect(receive).toHaveBeenCalledExactlyOnceWith(42);
  off();
  expect(ipcRenderer.off).toHaveBeenCalledWith(channel, handler);
  const view = vi.fn();
  const stop = browser.onView!(view) as () => void;
  const [viewChannel, forward] = ipcRenderer.on.mock.calls.at(-1)!;
  expect(viewChannel).toBe(browserChannels.view);
  const value = { load: 1 };
  forward({}, value);
  expect(view).toHaveBeenCalledExactlyOnceWith(value);
  stop();
  expect(ipcRenderer.off).toHaveBeenCalledWith(viewChannel, forward);
});

test("the zoom is asked from and given to the main process", () => {
  ipcRenderer.sendSync.mockReturnValueOnce(1.1);
  expect(exposed.zoom!.get!()).toBe(1.1);
  expect(ipcRenderer.sendSync).toHaveBeenLastCalledWith(windowChannels.zoom);
  exposed.zoom!.set!(1.25);
  expect(ipcRenderer.send).toHaveBeenLastCalledWith(windowChannels.setZoom, 1.25);
});

test("the desktop gives the path of a dropped folder", async () => {
  const path = exposed.droppedPath as unknown as (file: File) => Promise<string>;
  expect(await path(new File([], "/code/Meadow"))).toBe("/code/Meadow");
});

test("file progress reaches only the initiating operation and stops with its answer", async () => {
  const report = vi.fn();
  const fileAction = exposed.fileAction as unknown as (...args: unknown[]) => Promise<unknown>;
  const info = { name: "lake.gif", source: { attachment: "image" } };
  const result = fileAction("copy", "one", info, "local", 4, report);
  const forward = ipcRenderer.on.mock.calls.find(
    ([channel]) => channel === serverChannels.fileProgress,
  )![1] as (...args: unknown[]) => void;
  forward({}, "other", 4, 12);
  forward({}, "one", 6, 12);
  expect(report.mock.calls).toEqual([[{ done: 6, total: 12 }]]);
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(
    serverChannels.fileAction,
    "copy",
    "one",
    info,
    "local",
    4,
  );
  expect(await result).toBe("answer");
  expect(ipcRenderer.off).toHaveBeenCalledWith(serverChannels.fileProgress, forward);
});

test.each(["windows", "wsl"])(
  "the Windows preload exposes the %s choice and background independently",
  async (mode) => {
    process.argv.push(
      startupSwitch +
        JSON.stringify({
          platform: "windows",
          localServer: true,
          linux: mode === "wsl",
          windowsServer: mode,
        }),
    );
    try {
      vi.resetModules();
      await import("./preload");
      expect(exposed.windowsServer).toMatchObject({ active: mode });
      expect(!!exposed.linux).toBe(mode === "wsl");
      expect(exposed.server).not.toHaveProperty("install");
      await exposed.windowsServer!.selected!();
      await exposed.windowsServer!.choose!("windows");
      await exposed.background!.set!(true);
      expect(ipcRenderer.invoke.mock.calls).toEqual([
        [windowsServerChannels.selected],
        [windowsServerChannels.choose, "windows"],
        [backgroundChannels.set, true],
      ]);
    } finally {
      process.argv.pop();
    }
  },
);
