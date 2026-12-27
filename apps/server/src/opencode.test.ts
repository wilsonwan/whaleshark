import { plainText } from "./clean-text.ts";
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

const waitFor: typeof vi.waitFor = (callback, options) =>
  vi.waitFor(callback, {
    interval: 5,
    ...(typeof options === "number" ? { timeout: options } : options),
  });

function setup(scenario = "normal", version = "2.5.1") {
  const clock = new TestClock();
  const processes = new MemoryProcesses();
  const raw: string[] = [];
  const drops: string[] = [];
  const events: AdapterEvent[] = [];
  const logs: string[] = [];
  const options: AdapterOpenOptions = {
    clean: plainText,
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

/** Lets the time a late list of models gets pass while the call runs. */
async function pass<T>(clock: TestClock, call: Promise<T>) {
  const timer = setInterval(() => clock.advance(10), 5);
  return call.finally(() => clearInterval(timer));
}

test.each(["models-steps", "models-late"])(
  "a message runs with a model that is listed last, and the listing has it too (%s)",
  async (scenario) => {
    const { adapter, options, clock, events } = setup(scenario);
    const session = await adapter.open({ ...options, model: "account/own" });
    try {
      await session.startTurn("models", []);
      await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
      const signal = new AbortController().signal;
      const listed = await pass(
        clock,
        adapter.listModels({ clean: plainText, env: options.env, signal }),
      );
      expect(listed.map((model) => model.id)).toContain("account/own");
    } finally {
      await session.close();
    }
  },
);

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
  ["normal", "2.5.0", "outdated", "2.5.0 is older than 2.5.1"],
])("checks %s %s and refuses to open it", async (scenario, version, state, message) => {
  const { adapter, options, logs } = setup(scenario, version);
  const result = await adapter.check({
    clean: plainText,
    env: options.env,
    signal: new AbortController().signal,
  });
  expect(result).toMatchObject({
    state,
    version: state === "outdated" ? version : null,
    message: expect.stringContaining(message),
  });
  await expect(
    adapter.open(options).then((session) => session.startTurn("test", [])),
  ).rejects.toThrow(message);
  expect(logs).toEqual([]);
});

test("an untrusted project starts nothing, even a version check", async () => {
  const locate = vi.fn();
  await expect(
    openCodeAdapter({ locate }).open({ ...setup().options, trusted: false }),
  ).rejects.toThrow(
    "OpenCode cannot run in a folder that is not trusted yet. Trust the folder, then send the message again.",
  );
  expect(locate).not.toHaveBeenCalled();
});

test.each([
  ["unprotected", "did not ask for the password", 1],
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
  const { adapter, options, clock, drops, processes, raw } = setup("long");
  const session = await adapter.open(options);
  try {
    await session.startTurn("idle", []);
    expect(drops).toEqual(["an OpenCode startup line over 4 KiB"]);
    expect(raw.join("")).not.toContain("server listening");
    expect(await session.setMode("full-access")).toEqual({ outcome: "switched" });
    const signal = new AbortController().signal;
    expect(await pass(clock, session.setModel(null, null))).toMatchObject({ outcome: "switched" });
    expect(
      await pass(clock, adapter.listModels({ clean: plainText, env: options.env, signal })),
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
  await waitFor(() => expect(raw).toContain("stderr: Waiting to listen"), { timeout: 10000 });
  clock.advance(19_999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  await expect(opening).rejects.toThrow("could not start");
  expect(processes.pids.size).toBe(0);
});

test("a silent prompt times out after 30 seconds and closes its server", async () => {
  const { adapter, options, clock, processes, raw, events } = setup();
  const session = await adapter.open(options);
  const turn = session.startTurn("silent", []);
  await waitFor(() => expect(raw).toContain("stderr: Waiting to reply"), { timeout: 10000 });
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
});

test("close waits no more than one second for an interrupt", async () => {
  const { adapter, options, clock, processes, raw, events } = setup();
  const session = await adapter.open(options);
  await session.startTurn("deaf", []);
  await waitFor(() => expect(events.some((event) => event.type === "text-appended")).toBe(true));
  const closed = session.close();
  expect(session.close()).toBe(closed);
  expect(raw.filter((line) => line.includes("/interrupt?resume=false"))).toHaveLength(1);
  clock.advance(999);
  expect(processes.pids.size).toBe(1);
  clock.advance(1);
  await closed;
  expect(processes.pids.size).toBe(0);
});

test("a failed startup preserves the grant and the next start disables eviction and registers once", async () => {
  const { clock, options, events, raw, logs, processes } = setup();
  const program = openCodeStandIn("normal", "2.5.0");
  const adapter = openCodeAdapter({ clock, locate: () => program });
  const release = vi.fn();
  const session = await adapter.open({
    ...options,
    tools: {
      url: "http://127.0.0.1:42001/mcp",
      token: "t".repeat(43),
      servers: [],
      preAllowed: ["show_message"],
      release,
    },
  });
  try {
    await expect(session.startTurn("before update", [])).rejects.toThrow("older than 2.5.1");
    expect(release).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(logs).toEqual([]);
    expect(raw).toEqual([]);
    program.args = openCodeStandIn().args;
    await session.startTurn("hello", []);
    await waitFor(
      () => expect(events.at(-1)).toMatchObject({ type: "turn-ended", outcome: "done" }),
      { timeout: 10000 },
    );
    expect(
      raw.filter((line) => line.includes("PUT /api/experimental/mcp/whaleshark")),
    ).toHaveLength(1);
    expect(
      events.some((event) => event.type === "item-added" && event.content.kind === "notice"),
    ).toBe(false);
    expect(release).not.toHaveBeenCalled();
    const [pid] = processes.pids;
    expect(
      readFileSync(`/proc/${pid}/environ`, "utf8").includes('"location_idle_timeout":false'),
    ).toBe(true);
  } finally {
    await session.close();
  }
  expect(release).toHaveBeenCalledOnce();
});

test("a stopped startup keeps the grant and the next turn logs unreadable inline settings once", async () => {
  const { adapter, options, events, raw, logs } = setup();
  const release = vi.fn();
  const session = await adapter.open({
    ...options,
    env: { ...options.env, OPENCODE_CONFIG_CONTENT: "{/* comment */}" },
    tools: {
      url: "http://127.0.0.1:42001/mcp",
      token: "t".repeat(43),
      servers: [],
      preAllowed: ["show_message"],
      release,
    },
  });
  try {
    const starting = session.startTurn("stopped", []);
    session.interrupt();
    await starting;
    expect(events).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
    expect(release).not.toHaveBeenCalled();
    await session.startTurn("hello", []);
    await waitFor(
      () => expect(events.filter((event) => event.type === "turn-ended")).toHaveLength(2),
      { timeout: 10000 },
    );
    expect(
      raw.filter((line) => line.includes("PUT /api/experimental/mcp/whaleshark")),
    ).toHaveLength(1);
    expect(logs.filter((line) => line.includes("idle eviction"))).toEqual([
      "OpenCode's inline settings could not be read. Whaleshark could not disable idle eviction.",
    ]);
    expect(release).not.toHaveBeenCalled();
  } finally {
    await session.close();
  }
  expect(release).toHaveBeenCalledOnce();
});

test("a stop during the version check ends that process without starting serve", async () => {
  const { adapter, options, logs, events } = setup("normal", "hang");
  const session = await adapter.open(options);
  const turn = session.startTurn("never queued", []);
  const pid = await waitFor(
    () => {
      const value = Number(readFileSync(join(home, "version-pid"), "utf8"));
      expect(value).toBeGreaterThan(0);
      return value;
    },
    { timeout: 10000 },
  );
  session.interrupt();
  await turn;
  await waitUntilGone(pid);
  await session.close();
  expect(events).toEqual([{ type: "turn-ended", outcome: "interrupted" }]);
  expect(logs).toEqual([]);
});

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
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    const reply = events.find((e) => e.type === "item-changed");
    if (reply?.type !== "item-changed") throw new Error("No worktree reply");
    expect(JSON.parse(String(reply.content.text))).toMatchObject({
      folder: worktree,
      trusted: false,
      permissions: [
        { action: "*", resource: "*", effect: "ask" },
        { action: "subagent", resource: "*", effect: "deny" },
      ],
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
    await waitFor(() =>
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

function listProviders({ adapter, options, clock }: ReturnType<typeof setup>) {
  const signIn = adapter.setup!.signIn!;
  const list = { agent: "opencode", action: "list" } as const;
  return pass(
    clock,
    signIn.providers!.manage(list, signIn.program(options.env)!, options.env, home),
  );
}

test("the providers to sign in to are OpenCode's own, each with the ways in that it has", async () => {
  expect(await listProviders(setup())).toEqual({
    providers: [
      { id: "acme", name: "Acme Cloud", account: false, apiKey: true, removable: false },
      { id: "both", name: "Both", account: true, apiKey: true, removable: false },
      { id: "local", name: "Local", account: true, apiKey: false, removable: false },
    ],
  });
  const [asked] = readFileSync(join(home, "listing"), "utf8").split("\n");
  const record = JSON.parse(asked!) as { folder: string; pid: number };
  await waitUntilGone(record.pid);
  expect(existsSync(record.folder)).toBe(false);
});

test("a listing of providers that OpenCode refuses fails", async () => {
  await expect(listProviders(setup("providers-fail"))).rejects.toThrow();
});

test("a hung listing times out and leaves no process or folder", async () => {
  const { adapter, clock, options } = setup("models-hang");
  const listing = new AgentModels({
    clock,
    environment: async () => options.env,
    log: vi.fn(),
    check: async () => ({ state: "ready", version: "2.5.1" }),
  });
  const result = listing.list(adapter).catch((error: unknown) => error);
  const record = await waitFor(
    () =>
      JSON.parse(readFileSync(join(home, "listing"), "utf8")) as { folder: string; pid: number },
    { timeout: 10000 },
  );
  expect(statSync(record.folder).mode & 0o777).toBe(0o700);
  clock.advance(30000);
  expect(await result).toMatchObject({ code: "timed_out" });
  await waitUntilGone(record.pid);
  await waitFor(() => expect(existsSync(record.folder)).toBe(false));
});

test("a steer with attachments preserves order, and oversized messages are never submitted", async () => {
  const { adapter, options, clock, events, raw, logs } = setup();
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
    await pass(
      clock,
      waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }), { timeout: 5000 }),
    );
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

test("an interrupted model lookup retries the inherited choice on the next turn", async () => {
  const { adapter, options, events, raw } = setup();
  const reference = "ses_old";
  mkdirSync(join(home, ".opencode-stand-in"));
  writeFileSync(
    join(home, ".opencode-stand-in", reference),
    JSON.stringify({ id: reference, location: { directory: folder }, permissions: [] }),
  );
  const onModelFallback = vi.fn();
  let stop = true;
  const session = await adapter.open({
    ...options,
    reference,
    model: "test/example",
    thinkingLevel: "low",
    onModelFallback,
    rawLog(line) {
      raw.push(line);
      if (stop && line.includes("GET /api/model ")) session.interrupt();
    },
  });
  try {
    await session.startTurn("models", []);
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "interrupted" }));
    expect(onModelFallback).not.toHaveBeenCalled();
    stop = false;
    await session.startTurn("models", []);
    await waitFor(() => expect(events.at(-1)).toMatchObject({ outcome: "done" }));
    expect(raw.find((line) => line.includes("/prompt "))).toContain('"variant":"low"');
  } finally {
    await session.close();
  }
});
