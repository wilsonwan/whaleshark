import { maxFileBytes } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { machinesChannels, serverChannels, startupSwitch } from "./server-channels";

const exposed: Record<string, Record<string, (...args: unknown[]) => unknown>> = {};
const ipcRenderer = {
  invoke: vi.fn(async (..._args: unknown[]) => "answer"),
  send: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
};

vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: typeof exposed) => Object.assign(exposed, api),
  },
  ipcRenderer,
}));

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  await import("./preload");
});

test("a request from the page carries its options and its machine", async () => {
  expect(await exposed.server!.request!("ping", {}, { timeoutMs: 1 }, "local")).toBe("answer");
  expect(ipcRenderer.invoke.mock.calls).toEqual([
    [serverChannels.request, "ping", {}, { timeoutMs: 1 }, "local"],
  ]);
});

describe("the machines part of the desktop interface", () => {
  test("holds exactly the methods the web app reads", () => {
    expect(Object.keys(exposed.machines!).sort()).toEqual(
      [
        "choose",
        "chosen",
        "connect",
        "describe",
        "disconnect",
        "list",
        "onChange",
        "remove",
        "retry",
        "save",
        "storeProblem",
      ].sort(),
    );
  });

  test("invokes the main process for what returns an answer", async () => {
    const machines = exposed.machines!;
    expect(await machines.list!()).toBe("answer");
    expect(await machines.save!({ name: "a" })).toBe("answer");
    expect(await machines.remove!("x")).toBe("answer");
    expect(await machines.chosen!()).toBe("answer");
    expect(await machines.describe!("x")).toBe("answer");
    expect(await machines.storeProblem!()).toBe("answer");
    expect(ipcRenderer.invoke.mock.calls).toEqual([
      [machinesChannels.list],
      [machinesChannels.save, { name: "a" }],
      [machinesChannels.remove, "x"],
      [machinesChannels.chosen],
      [machinesChannels.describe, "x"],
      [machinesChannels.storeProblem],
    ]);
  });

  test("sends a message for what needs no answer", () => {
    const machines = exposed.machines!;
    machines.connect!("a");
    machines.disconnect!("b");
    machines.retry!("c");
    machines.choose!("d");
    expect(ipcRenderer.send.mock.calls).toEqual([
      [machinesChannels.connect, "a"],
      [machinesChannels.disconnect, "b"],
      [machinesChannels.retry, "c"],
      [machinesChannels.choose, "d"],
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

test("uploads and cancellations carry the call id and machine, and oversized buffers never reach IPC", async () => {
  const params = { name: "n", size: maxFileBytes };
  const bytes = new ArrayBuffer(maxFileBytes);
  expect(await exposed.server!.upload!(params, bytes, 1, "local")).toBe("answer");
  expect(ipcRenderer.invoke).toHaveBeenCalledWith(serverChannels.upload, params, bytes, 1, "local");
  exposed.server!.dropUpload!(1, "local");
  expect(ipcRenderer.send).toHaveBeenCalledWith(serverChannels.dropUpload, 1, "local");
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
  };
  process.argv.push(startupSwitch + JSON.stringify(startup));
  try {
    vi.resetModules();
    await import("./preload");
    expect(exposed.instance).toEqual(startup.instance);
    expect(exposed.app).toEqual(startup.app);
    expect(exposed.carriedServer).toEqual(startup.carriedServer);
    await exposed.server!.install!();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(serverChannels.install);
  } finally {
    process.argv.pop();
  }
});
