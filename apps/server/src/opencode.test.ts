import { AgentModels } from "./agent-models.ts";
import { existsSync, statSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterOpenOptions } from "./adapter.ts";
import { installedOpenCode, openCodeAdapter } from "./opencode.ts";
import { openCodeStandIn } from "./test-setups.ts";
import { folder, home, useSessionServers, waitUntilGone } from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

useSessionServers();
vi.setConfig({ testTimeout: 20_000 });

function setup(scenario = "normal", version = "2.5.1") {
  const clock = new TestClock();
  const processes = new MemoryProcesses();
  const raw: string[] = [];
  const drops: string[] = [];
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const options: AdapterOpenOptions = {
    folder,
    sessionId: "test",
    env: { HOME: home },
    mode: "full-access",
    model: null,
    thinkingLevel: null,
    trusted: true,
    reference: undefined,
    processes,
    report: (event) => events.push(event),
    rawLog: (line) => raw.push(line),
    log: (line) => logs.push(line),
    drop: (reason) => drops.push(reason),
  };
  const adapter = openCodeAdapter({
    clock,
    locate: () => (scenario === "missing" ? undefined : openCodeStandIn(scenario, version)),
  });
  return { adapter, options, clock, processes, events, logs, raw, drops };
}

test("looks for an executable on PATH, then in the two home folders", () => {
  const env = { HOME: home, PATH: folder };
  expect(installedOpenCode(env)).toBeUndefined();
  for (const dir of [join(home, ".opencode", "bin"), join(home, ".local", "bin"), folder]) {
    mkdirSync(dir, { recursive: true });
    const command = join(dir, "opencode");
    writeFileSync(command, "", { mode: 0o700 });
    expect(installedOpenCode(env)).toEqual({ command, args: [] });
  }
});

test.each([
  ["missing", "2.5.1", "missing", "not installed"],
  ["normal", "unreadable", "unknown", "could not read"],
  ["normal", "1.9.0", "outdated", "1.9.0 is older than 2.5.1"],
  ["normal", "2.5.0", "outdated", "2.5.0 is older than 2.5.1"],
  ["normal", "2.5.1", "ready", ""],
  ["normal", "2.6.0", "ready", ""],
])("checks %s %s and refuses unusable opens", async (scenario, version, state, message) => {
  const { adapter, options, logs } = setup(scenario, version);
  const result = await adapter.check({ env: options.env, signal: new AbortController().signal });
  expect(result).toMatchObject({
    state,
    version: state === "ready" || state === "outdated" ? version : null,
  });
  if (state !== "ready") {
    expect(result).toMatchObject({ message: expect.stringContaining(message) });
    await expect(
      adapter.open(options).then((session) => session.startTurn("test", [])),
    ).rejects.toThrow(message);
  }
  expect(logs).toEqual([]);
});

test("an untrusted project starts nothing, even a version check", async () => {
  const locate = vi.fn();
  await expect(
    openCodeAdapter({ locate }).open({ ...setup().options, trusted: false }),
  ).rejects.toThrow(
    "OpenCode cannot run in a project that is not trusted yet. Trust the project, then send the message again.",
  );
  expect(locate).not.toHaveBeenCalled();
});

test.each([
  ["nonloopback", "could not start", 1],
  ["unprotected", "did not ask for the password", 1],
  ["bad-info", "could not start", 1],
  ["taken", "could not start", 3],
])("ends every child when startup fails (%s)", async (scenario, message, attempts) => {
  const { adapter, options, processes, logs } = setup(scenario);
  const session = await adapter.open(options);
  await expect(session.startTurn("test", [])).rejects.toThrow(message);
  expect(logs.filter((line) => line.startsWith("Started the agent process"))).toHaveLength(
    attempts,
  );
  expect(processes.pids.size).toBe(0);
});

test("discards a greeting over 4096 bytes and accepts the next address", async () => {
  const { adapter, options, drops, processes, raw } = setup("long");
  const session = await adapter.open(options);
  try {
    await session.startTurn("idle", []);
    expect(drops).toEqual(["an OpenCode startup line over 4 KiB"]);
    expect(raw.join("")).not.toContain("server listening");
    expect(await session.setMode("full-access")).toEqual({ outcome: "switched" });
    expect(await session.setModel(null, null)).toMatchObject({ outcome: "switched" });
    expect(
      await adapter.listModels({ env: options.env, signal: new AbortController().signal }),
    ).toHaveLength(2);
  } finally {
    await session.close();
  }
  expect(await session.setMode("full-access")).toMatchObject({ outcome: "failed" });
  expect(processes.pids.size).toBe(0);
});

test("ends a process that has not announced its address after 20 seconds", async () => {
  const { adapter, options, clock, processes, raw } = setup("never");
  const session = await adapter.open(options);
  const opening = session.startTurn("test", []);
  await vi.waitFor(() => expect(raw).toContain("stderr: Waiting to listen"), { timeout: 10000 });
  clock.advance(19_999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  await expect(opening).rejects.toThrow("could not start");
  expect(processes.pids.size).toBe(0);
});

test("a stop before session creation completes sends no prompt and leaves build selected", async () => {
  const { adapter, options, raw, events } = setup("plan");
  const session = await adapter.open(options);
  options.rawLog = (line) => {
    raw.push(line);
    if (line.includes("POST /api/session ")) session.interrupt();
  };
  try {
    await session.startTurn("never queued", []);
    expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "interrupted" });
    expect(raw.join("")).not.toContain("/prompt");
    expect(raw.join("")).toContain('/agent {"agent":"build"}');
    await session.startTurn("env", []);
    await vi.waitFor(() => expect(events.at(-1)).toEqual({ type: "turn-ended", outcome: "done" }));
    expect(events.filter((event) => event.type === "reference")).toHaveLength(1);
  } finally {
    await session.close();
  }
});

test.each(["ask", "accept-edits", "full-access"] as const)(
  "a silent prompt in %s times out after 30 seconds and closes its server",
  async (mode) => {
    const { adapter, options, clock, processes, raw, events } = setup();
    const session = await adapter.open({ ...options, mode });
    const turn = session.startTurn("silent", []);
    await vi.waitFor(() => expect(raw).toContain("stderr: Waiting to reply"), { timeout: 10000 });
    clock.advance(29_999);
    expect(events.at(-1)?.type).toBe("commands");
    clock.advance(1);
    await turn;
    await session.close();
    expect(events).toContainEqual({
      type: "turn-ended",
      outcome: "failed",
      error: "OpenCode did not answer within 30 seconds.",
    });
    expect(processes.pids.size).toBe(0);
  },
);

test("close waits no more than one second for an interrupt", async () => {
  const { adapter, options, clock, processes, raw, events } = setup();
  const session = await adapter.open(options);
  await session.startTurn("deaf", []);
  await vi.waitFor(() => expect(events.some((event) => event.type === "text-appended")).toBe(true));
  const closed = session.close();
  expect(session.close()).toBe(closed);
  expect(raw.filter((line) => line.includes("/interrupt?resume=false"))).toHaveLength(1);
  clock.advance(999);
  expect(processes.pids.size).toBe(1);
  clock.advance(1);
  await closed;
  expect(processes.pids.size).toBe(0);
});

test("a hanging version check ends after ten seconds and a later installation can open", async () => {
  const { options, clock } = setup();
  let version = "hang";
  const adapter = openCodeAdapter({ clock, locate: () => openCodeStandIn("normal", version) });
  const checking = adapter.check({ env: options.env, signal: new AbortController().signal });
  const pid = await vi.waitFor(
    () => {
      const value = Number(readFileSync(join(home, "version-pid"), "utf8"));
      expect(value).toBeGreaterThan(0);
      return value;
    },
    { timeout: 10000 },
  );
  clock.advance(9999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  expect(await checking).toMatchObject({ state: "unknown" });
  await waitUntilGone(pid);
  version = "2.5.1";
  const session = await adapter.open(options);
  await session.close();
});

test("skips directories and non-executables and chooses the first executable on PATH", () => {
  const paths = ["directory", "plain", "first", "second"].map((name) => join(folder, name));
  for (const path of paths) mkdirSync(path);
  mkdirSync(join(paths[0], "opencode"));
  writeFileSync(join(paths[1], "opencode"), "", { mode: 0o600 });
  for (const path of paths.slice(2)) writeFileSync(join(path, "opencode"), "", { mode: 0o700 });
  expect(installedOpenCode({ HOME: home, PATH: paths.join(":") })?.command).toBe(
    join(paths[2], "opencode"),
  );
});

test.each(["interrupt", "close"])(
  "%s during the version check ends that process without starting serve",
  async (action) => {
    const { adapter, options, logs, events } = setup("normal", "hang");
    const session = await adapter.open(options);
    const turn = session.startTurn("never queued", []);
    const pid = await vi.waitFor(
      () => {
        const value = Number(readFileSync(join(home, "version-pid"), "utf8"));
        expect(value).toBeGreaterThan(0);
        return value;
      },
      { timeout: 10000 },
    );
    if (action === "close") await session.close();
    else session.interrupt();
    await turn;
    await waitUntilGone(pid);
    await session.close();
    expect(events).toEqual(
      action === "close" ? [] : [{ type: "turn-ended", outcome: "interrupted" }],
    );
    expect(logs).toEqual([]);
  },
);

test("a switch before first use creates the session in the latest mode in its worktree", async () => {
  const { adapter, options, events, raw } = setup();
  const worktree = join(folder, "worktree");
  mkdirSync(worktree);
  const store = join(home, ".opencode-stand-in");
  mkdirSync(store);
  const trusted = join(store, "trusted-folder");
  writeFileSync(trusted, folder);
  const session = await adapter.open({ ...options, folder: worktree });
  try {
    expect(await session.setMode("ask")).toEqual({ outcome: "switched" });
    expect(raw).toEqual([]);
    await session.startTurn("env", []);
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    const reply = events.find((e) => e.type === "item-changed");
    if (reply?.type !== "item-changed") throw new Error("No worktree reply");
    expect(JSON.parse(String(reply.content.text))).toMatchObject({
      folder: worktree,
      trusted: false,
      permissions: [{ action: "*", resource: "*", effect: "ask" }],
    });
    expect(readFileSync(trusted, "utf8")).toBe(folder);
    const reference = events.find((e) => e.type === "reference")?.reference;
    await expect(
      adapter.open({ ...options, folder: worktree, reference, trusted: false }),
    ).rejects.toThrow("not trusted");
  } finally {
    await session.close();
  }
});

test("refusal of a stored mode fails creation before any prompt", async () => {
  const { adapter, options, events, raw } = setup("refuse");
  const session = await adapter.open({ ...options, mode: "ask" });
  try {
    await session.startTurn("test", []);
    await vi.waitFor(() =>
      expect(events).toContainEqual(
        expect.objectContaining({ type: "turn-ended", outcome: "failed" }),
      ),
    );
    expect(events[0]).toMatchObject({ type: "mode-refused", mode: "ask" });
    expect(raw.join(" ")).not.toContain("/prompt");
  } finally {
    await session.close();
  }
});

test("a body over the stand-in limit fails without refusing the stored mode", async () => {
  const { adapter, options, events, raw } = setup("small-body");
  const session = await adapter.open({ ...options, mode: "ask" });
  try {
    await session.startTurn("test", []);
    await vi.waitFor(() =>
      expect(events.some((e) => e.type === "turn-ended" && e.outcome === "failed")).toBe(true),
    );
    expect(events.some((e) => e.type === "mode-refused")).toBe(false);
    expect(raw.join(" ")).not.toContain("/prompt");
  } finally {
    await session.close();
  }
});

test.each(["models-hang", "models-fail"])("listing cleanup on %s", async (scenario) => {
  const { adapter, clock, options } = setup(scenario);
  const listing = new AgentModels({
    clock,
    environment: async () => options.env,
    log: vi.fn(),
    check: async () => ({ state: "ready", version: "2.5.1" }),
  });
  const result = listing.list(adapter).catch((error: unknown) => error);
  const record = await vi.waitFor(
    () =>
      JSON.parse(readFileSync(join(home, "listing"), "utf8")) as { folder: string; pid: number },
    { timeout: 10000 },
  );
  if (scenario === "models-hang") {
    expect(statSync(record.folder).mode & 0o777).toBe(0o700);
    clock.advance(30000);
  }
  expect(await result).toMatchObject({
    code: scenario === "models-hang" ? "timed_out" : "agent_unavailable",
  });
  await waitUntilGone(record.pid);
  await vi.waitFor(() => expect(existsSync(record.folder)).toBe(false));
});

test.each(["partial", "refuse-default"])("a %s switch never reports success", async (scenario) => {
  const { adapter, options, events } = setup(scenario);
  const session = await adapter.open(options);
  try {
    await session.startTurn("slow", []);
    await vi.waitFor(() => expect(events.some((e) => e.type === "text-appended")).toBe(true));
    const result = await session.setModel(null, null);
    expect(result).toMatchObject({ outcome: scenario === "partial" ? "failed" : "refused" });
    if (scenario === "partial")
      await vi.waitFor(() =>
        expect(events).toContainEqual(expect.objectContaining({ outcome: "failed" })),
      );
    else session.interrupt();
  } finally {
    await session.close();
  }
});

test("a refused stored level never reaches the prompt", async () => {
  const { adapter, options, events, raw } = setup();
  const session = await adapter.open({
    ...options,
    model: "test/example",
    thinkingLevel: "refused",
  });
  await session.startTurn("do not send", []);
  await session.close();
  expect(raw.join(" ")).not.toContain("/prompt");
  expect(events).toContainEqual(expect.objectContaining({ outcome: "failed" }));
});

test("an image steer waits for a switch and cannot reach a text-only model", async () => {
  const { adapter, options, events, raw, logs } = setup();
  const path = join(folder, "image");
  writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
  const image = { kind: "image", mediaType: "image/png", size: 8, name: "x", path } as const;
  const session = await adapter.open(options);
  try {
    await session.startTurn("steer", []);
    const change = session.setModel("test/plain", null);
    session.steer("key", "", [image]);
    expect(await change).toEqual({ outcome: "switched" });
    await vi.waitFor(() => expect(logs.join(" ")).toContain("does not take images"));
    expect(raw.filter((line) => line.includes("/prompt"))).toHaveLength(1);
    expect(events.some((event) => event.type === "message-taken")).toBe(false);
    session.interrupt();
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
  } finally {
    await session.close();
  }
});

test("a steer with attachments preserves order, and oversized messages are never submitted", async () => {
  const { adapter, options, events, raw, logs } = setup();
  const path = join(folder, "a file");
  writeFileSync(path, Buffer.from("89504e470d0a1a0a", "hex"));
  const image = { kind: "image", mediaType: "image/png", size: 8, name: "x", path } as const;
  const file = { ...image, kind: "file", mediaType: null } as const;
  const large = [5, 5, 2].map((mb) => ({ ...image, size: mb * 1024 * 1024 }));
  const session = await adapter.open(options);
  try {
    await session.startTurn("steer", []);
    session.steer("too-large", "", large);
    session.steer("ok", "finish", [image, file]);
    await vi.waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), {
      timeout: 5000,
    });
    expect(logs).toContain(
      "These images are too large to send together. Try fewer or smaller images.",
    );
    expect(events.filter((e) => e.type === "message-taken")).toEqual([
      { type: "message-taken", key: "ok" },
    ]);
    expect(events.at(-2)).toMatchObject({
      content: {
        text: expect.stringMatching(/data:image\/png;base64,iVBORw0KGgo=.*file:.*a%20file/),
      },
    });
    await session.startTurn("", large);
  } finally {
    await session.close();
  }
  expect(events).toContainEqual({
    type: "turn-ended",
    outcome: "failed",
    error: "These images are too large to send together. Try fewer or smaller images.",
  });
  expect(raw.filter((line) => line.includes("/prompt"))).toHaveLength(2);
});
