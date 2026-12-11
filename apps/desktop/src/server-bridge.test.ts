import { describe, expect, test, vi } from "vite-plus/test";
import { installServerBridge, type ServerIpc } from "./server-bridge";
import { serverChannels } from "./server-channels";
import type { PageSink } from "./server-connection";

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
    on: (_event: "did-navigate", listener: () => void) => navigations.push(listener),
  };
  const window = { webContents, isDestroyed: () => false };
  let page: PageSink | undefined;
  const state = { state: "connecting", socket: "~/.whaleshark/server.sock" } as const;
  const connection = {
    state,
    request: vi.fn(async () => ({ outcome: "failure" as const, reason: "timeout" as const })),
    retry: vi.fn(),
    acknowledge: vi.fn(),
    attachPage: vi.fn((sink: PageSink | undefined) => {
      page = sink;
    }),
    pageReset: vi.fn(),
  };
  installServerBridge(ipc, window, connection);
  const send = (channel: string, event: unknown, ...args: unknown[]) =>
    listeners.get(channel)!(event, ...args);
  const own = { sender: webContents, senderFrame: mainFrame };
  return { connection, send, own, webContents, page: () => page!, navigations };
}

describe("the server bridge", () => {
  test("acts on every message from the window's own page", async () => {
    const { connection, send, own } = setup();
    expect(send(serverChannels.getState, own)).toBe(connection.state);
    expect(await send(serverChannels.request, own, "ping", {})).toEqual({
      outcome: "failure",
      reason: "timeout",
    });
    expect(connection.request).toHaveBeenCalledWith("ping", {}, undefined);
    await send(serverChannels.request, own, "ping", {}, { timeoutMs: 60_000 });
    expect(connection.request).toHaveBeenLastCalledWith("ping", {}, { timeoutMs: 60_000 });
    send(serverChannels.retry, own);
    expect(connection.retry).toHaveBeenCalledOnce();
    send(serverChannels.acknowledge, own, 3);
    expect(connection.acknowledge).toHaveBeenCalledWith(3);
  });

  const strangers = {
    "another page": { sender: { mainFrame: {} }, senderFrame: {} },
    "a frame inside the page": { sender: "own", senderFrame: { name: "child frame" } },
    "a frame that is gone": { sender: "own", senderFrame: null },
  };

  test.each(Object.entries(strangers))("ignores every message from %s", (_name, stranger) => {
    const { connection, send, webContents } = setup();
    const event = {
      ...stranger,
      sender: stranger.sender === "own" ? webContents : stranger.sender,
    };
    expect(send(serverChannels.getState, event)).toBeUndefined();
    expect(send(serverChannels.request, event, "ping", {})).toBeUndefined();
    send(serverChannels.retry, event);
    send(serverChannels.acknowledge, event, 1);
    expect(connection.request).not.toHaveBeenCalled();
    expect(connection.retry).not.toHaveBeenCalled();
    expect(connection.acknowledge).not.toHaveBeenCalled();
  });

  test("sends states and events to the page, and forgets what a reloaded page held", () => {
    const { webContents, page, navigations, connection } = setup();
    const state = { state: "not-running", connectedBefore: false, socket: "~/s" } as const;
    page().state(state);
    page().event({ connection: 1, name: "directory.changed", data: {} });
    expect(webContents.send.mock.calls).toEqual([
      [serverChannels.stateChanged, state],
      [serverChannels.event, { connection: 1, name: "directory.changed", data: {} }],
    ]);
    for (const navigated of navigations) navigated();
    expect(connection.pageReset).toHaveBeenCalledOnce();
  });
});
