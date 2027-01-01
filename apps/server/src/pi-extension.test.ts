import { expect, test, vi } from "vite-plus/test";
import register, { speedChannel } from "./pi-extension.ts";
import { Duplex } from "node:stream";

const answer = vi.hoisted(() => vi.fn());
vi.mock("node:fs", () => ({
  fstatSync: () => ({ isSocket: () => true }),
  readSync: (_fd: number, buffer: Buffer, offset: number) =>
    offset
      ? 0
      : buffer.write(
          JSON.stringify({ url: "http://127.0.0.1:1234/mcp", token: "a".repeat(43), only: [] }),
        ),
  writeSync: answer,
  closeSync: vi.fn(),
}));

test("Pi accepts an empty grant without registering the reading server", async () => {
  const registerMcpServer = vi.fn();
  register({ getActiveTools: () => [], on: vi.fn(), registerMcpServer });
  await vi.waitFor(() => expect(answer).toHaveBeenCalledWith(3, "1"));
  expect(registerMcpServer).not.toHaveBeenCalled();
});

test("the extension only adds the priority service tier to the accepted model", () => {
  const model = { provider: "openai", id: "one", api: "openai-responses" };
  const context = { model };
  const hooks = new Map<string, (event: { payload: unknown }, ctx: typeof context) => unknown>();
  const replies: number[] = [];
  const pipe = new Duplex({
    read() {},
    write(chunk: Buffer, _, done) {
      replies.push(...chunk);
      done();
    },
  });
  speedChannel(pipe)({
    on: (name, handle) => {
      hooks.set(name, handle);
    },
  });
  const payload = { model: "one", input: ["words"] };
  const request = () => hooks.get("before_provider_request")!({ payload }, context);
  hooks.get("session_start")!({ payload }, context);
  expect(request()).toBeUndefined();
  pipe.emit("data", Buffer.from([1]));
  expect(request()).toEqual({ ...payload, service_tier: "priority" });
  context.model = { ...model, api: "other" };
  pipe.emit("data", Buffer.from([1]));
  expect(request()).toBeUndefined();
  context.model = model;
  expect(request()).toEqual({ ...payload, service_tier: "priority" });
  pipe.emit("data", Buffer.from([0]));
  expect(request()).toBeUndefined();
  expect(replies).toEqual([1, 0, 1]);
  pipe.destroy();
});

test("Pi forks reuse one speed listener with cached and reloaded factories", async () => {
  const pipes: Duplex[] = [];
  const replies: number[] = [];
  class Control extends Duplex {
    constructor() {
      super({
        read() {},
        write(chunk: Buffer, _, done) {
          replies.push(...chunk);
          done();
        },
      });
      pipes.push(this);
    }
    unref() {
      return this;
    }
  }
  vi.stubEnv("WHALESHARK_PI_SPEED", "1");
  vi.doMock("node:net", () => ({ Socket: Control }));
  const model = { provider: "openai", id: "one", api: "openai-responses" };
  function start(factory: typeof register, context: { model: typeof model }) {
    const on = vi.fn();
    factory({ getActiveTools: () => [], on, registerMcpServer: vi.fn() });
    expect(on).toHaveBeenCalledWith("session_start", expect.any(Function));
    const hook = (name: string) => on.mock.calls.find(([event]) => event === name)![1];
    hook("session_start")({}, context);
    return () => hook("before_provider_request")({ payload: { input: "hello" } }, context);
  }
  try {
    vi.resetModules();
    const extension = await import("./pi-extension.ts");
    let stale = false;
    start(extension.default, {
      get model() {
        if (stale) throw new Error("stale context");
        return model;
      },
    });
    const pipe = pipes[0]!;
    pipe.emit("data", Buffer.from([1]));
    expect(replies).toEqual([1]);
    stale = true;
    pipe.emit("data", Buffer.from([1]));
    expect(replies).toEqual([1, 0]);
    const request = start(extension.default, { model });
    pipe.emit("data", Buffer.from([1]));
    expect(replies).toEqual([1, 0, 1]);
    expect(request()).toEqual({ input: "hello", service_tier: "priority" });
    pipe.emit("data", Buffer.from([0]));
    expect(request()).toBeUndefined();
    vi.resetModules();
    const reloaded = await import("./pi-extension.ts");
    const next = start(reloaded.default, { model: { ...model, id: "two" } });
    pipe.emit("data", Buffer.from([1]));
    expect(next()).toEqual({ input: "hello", service_tier: "priority" });
    expect(replies).toEqual([1, 0, 1, 1, 1]);
    expect(pipes).toHaveLength(1);
  } finally {
    for (const pipe of pipes) pipe.destroy();
    vi.unstubAllEnvs();
    vi.doUnmock("node:net");
    vi.doUnmock("node:fs");
    vi.resetModules();
  }
});
