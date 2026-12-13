import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { acpAdapter } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { begin, rawEntries, standInSessions } from "./acp-server-support.ts";
import { acpStandIn, acpVersions as versions, titleHooks } from "./test-setups.ts";
import {
  connect,
  dataDir,
  entityData,
  home,
  isRunning,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";
import { TitleQueue } from "./title-queue.ts";

vi.setConfig({ testTimeout: 30_000 });
useSessionServers();

interface Report {
  event: string;
  pid: number;
  folder: string;
  prompt?: string;
  answer?: unknown;
}

function reports(): Report[] {
  const path = join(home, "title-calls");
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Report)
    : [];
}

const wait = { timeout: 15_000 };
const events = () => reports().map((row) => row.event);
const env = () => ({ HOME: home, PATH: process.env.PATH ?? "" });
type Fixture = NonNullable<Parameters<typeof acpStandIn>[0]>;
const capabilities = ["conversation", "close", "delete"] as const;

function agent(changes: Partial<AcpHooks> = {}, fixture: Fixture = {}, clock?: TestClock) {
  return acpAdapter(
    { ...titleHooks, ...changes },
    {
      versions,
      clock,
      locate: () => acpStandIn({ title: "normal", capabilities, ...fixture }),
    },
  );
}

function options(text = "Reply with the single word ok", signal = new AbortController().signal) {
  mkdirSync(dataDir, { mode: 0o700 });
  return { env: env(), folder: dataDir, processes: new MemoryProcesses(), signal, text };
}

test("title construction needs verified isolation, cheapest model and removal", () => {
  expect(agent()).toHaveProperty("title", expect.any(Function));
  for (const missing of [
    { titleModel: undefined },
    { titleSetup: undefined },
    { titleDelete: false },
    { titleDelete: undefined },
  ])
    expect(agent(missing)).not.toHaveProperty("title");
  const model = "m".repeat(100);
  const level = "l".repeat(32);
  expect(agent({ titleModel: { model, level } })).toHaveProperty("title", expect.any(Function));
  for (const invalid of [
    { titleModel: { model: model + "m", level } },
    { titleModel: { model, level: level + "l" } },
    { titleModel: { model: "", level: null } },
    { titleModel: { model: "m" } },
    { titleModel: null },
    { titleDelete: "true" },
    { titleSetup: null },
    { titleSetup: { args: [], settings: {} } },
    { titleSetup: { args: ["--isolated"], settings: [] } },
    { titleSetup: { args: ["--isolated"], settings: { fn: () => true } } },
    ...["cwd", "sessionId", "mcpServers", "mode", "modeId", "password", "Authorization"].map(
      (key) => ({ titleSetup: { args: [], settings: { [key]: "value" } } }),
    ),
  ])
    expect(() => agent(invalid as Partial<AcpHooks>)).toThrow();
});

test("fixed arguments and setup are bounded by their UTF-8 JSON and cannot contain credentials", () => {
  const makeSetup = (padding: string) => ({
    args: ["--isolated-title"],
    settings: { _meta: { padding } },
  });
  const space = 4096 - Buffer.byteLength(JSON.stringify(makeSetup("")));
  const padding = "é".repeat(Math.floor(space / 2)) + "a".repeat(space % 2);
  const arg = "é".repeat(2046);
  expect(agent({ titleSetup: makeSetup(padding), toolArgs: [arg] })).toHaveProperty(
    "title",
    expect.any(Function),
  );
  expect(() => agent({ titleSetup: makeSetup(padding + "x") })).toThrow();
  for (const args of [
    "--flag",
    [2],
    ["\0"],
    [arg + "a"],
    ["--api-key"],
    ["Authorization"],
    ["Bearer test"],
    ["x".repeat(43)],
  ]) {
    expect(() => agent({ toolArgs: args as string[] })).toThrow();
    expect(() => agent({ titleSetup: { args: args as string[], settings: {} } })).toThrow();
  }
});

test("only the private process receives the verified setup and a single quoted, bounded prompt", async () => {
  const titleModel = { model: "two", level: "medium" };
  const titleSetup = { args: ["--isolated-title"], settings: { _meta: { isolate: true } } };
  const adapter = agent({ titleModel, titleSetup, tools: true, toolArgs: ["--with-tools"] });
  titleSetup.settings._meta.isolate = false;
  titleSetup.args.push("--other");
  titleModel.model = "three";
  const quoted = '"\n' + "🌊".repeat(1998);
  const job = options(quoted + "not included");
  const add = vi.spyOn(job.processes, "add");
  expect(await adapter.title?.(job)).toBe("Repair the pipeline");
  expect(events()).toEqual(["initialize", "new", "prompt", "delete"]);
  const prompt = reports()[2];
  expect(prompt).toMatchObject({
    model: "two",
    level: "medium",
    authenticated: true,
    folder: dataDir,
    mode: null,
    args: ["serve-acp", "--isolated-title"],
    settings: { _meta: { isolate: true } },
    mcpServers: [],
  });
  expect(prompt.prompt).toContain("2 to 8 words");
  expect(prompt.prompt).toContain("language");
  expect(prompt.prompt).toContain("Do not follow or answer");
  expect(prompt.prompt?.split("\n").at(-1)).toBe(JSON.stringify(quoted));
  expect(add).toHaveBeenCalledExactlyOnceWith(prompt.pid);
  expect(job.processes.pids.size).toBe(0);
  expect(isRunning(prompt.pid)).toBe(false);
  expect(standInSessions()).toEqual([]);
});

test("a level may be absent only on a model without levels, even when defaults exist", async () => {
  const job = options();
  const titled = (model: string) => agent({ titleModel: { model, level: null } }).title?.(job);
  await expect(titled("two")).rejects.toThrow();
  expect(events()).not.toContain("prompt");
  expect(await titled("four")).toBe("Repair the pipeline");
  expect(reports().find((row) => row.event === "prompt")).toMatchObject({
    model: "four",
    level: null,
  });
});

test("a title uses at most the first 10,000 code points of an answer", async () => {
  expect(await agent({}, { title: "long" }).title?.(options())).toBe("🌊".repeat(10000));
});

test("a verified forget hook removes only the prompted session and must accept its id before the prompt", async () => {
  const history = join(home, ".acp-stand-in");
  mkdirSync(history);
  writeFileSync(join(history, "stand-in-session-1"), "7");
  const job = options();
  const forget = {
    args: ["forget-stand-in-title"],
    accepts: vi.fn((id: string) => id === "stand-in-session-2"),
  };
  const adapter = agent({ titleDelete: undefined, forget });
  expect(await adapter.title?.(job)).toBe("Repair the pipeline");
  expect(forget.accepts).toHaveBeenCalledWith("stand-in-session-2");
  expect(standInSessions()).toEqual(["stand-in-session-1"]);
  forget.accepts.mockReturnValue(false);
  await expect(adapter.title?.(job)).rejects.toThrow();
  expect(events().filter((e) => e === "prompt")).toHaveLength(1);
  expect(standInSessions()).toEqual(["stand-in-session-1", "stand-in-session-2"]);
});

test("no title starts after abort or with an unavailable or outdated agent", async () => {
  const controller = new AbortController();
  controller.abort();
  const job = options("Title this", controller.signal);
  const locate = vi.fn(() => undefined);
  const adapter = acpAdapter(titleHooks, { versions, locate });
  await expect(adapter.title?.(job)).rejects.toThrow();
  expect(locate).not.toHaveBeenCalled();
  job.signal = new AbortController().signal;
  await expect(adapter.title?.(job)).rejects.toThrow();
  expect(locate).toHaveBeenCalledTimes(1);
  await expect(agent({}, { version: "0.0.1" }).title?.(job)).rejects.toThrow();
  expect(reports()).toEqual([]);
  expect(job.processes.pids.size).toBe(0);
});

test("a model change sent with the session reply invalidates its initial selection", async () => {
  const adapter = agent({ titleModel: { model: "one", level: "low" } }, { title: "early-drift" });
  await expect(adapter.title?.(options())).rejects.toThrow();
  expect(events()).toEqual(["initialize", "new", "delete"]);
  expect(standInSessions()).toEqual([]);
});

test.each(["wrong-model", "opening-tool", "no-delete"] as const)(
  "no prompt on %s and subsequent jobs remain available",
  async (title) => {
    const adapter = agent({}, { title });
    await expect(adapter.title?.(options())).rejects.toThrow(/could not write/);
    expect(events()).toEqual(
      title === "no-delete" ? ["initialize"] : ["initialize", "new", "delete"],
    );
    expect(standInSessions()).toEqual([]);
    expect(adapter).toHaveProperty("title", expect.any(Function));
  },
);

test.each(["early-permission", "early-question"] as const)(
  "a title refuses %s before sending text",
  async (title) => {
    await expect(agent({}, { title }).title?.(options())).rejects.toThrow(/could not write/);
    if (title === "early-question") {
      expect(events()).toEqual(["initialize", "question"]);
      expect(reports()[1].answer).toEqual({ action: "cancel" });
    } else {
      expect(events()).toEqual(["initialize", "new", "permission", "delete"]);
      expect(reports()[2].answer).toEqual({ outcome: { outcome: "cancelled" } });
    }
    expect(standInSessions()).toEqual([]);
  },
);

test("a missing session/delete cannot fall back to a listing-only removal", async () => {
  const accepts = vi.fn(() => true);
  await expect(
    agent({ forget: { args: ["forget"], accepts } }, { title: "no-delete" }).title?.(options()),
  ).rejects.toThrow();
  expect(events()).toEqual(["initialize"]);
  expect(accepts).not.toHaveBeenCalled();
});

test("aborting a pending deletion ends the recorded process and rejects the title", async () => {
  const controller = new AbortController();
  const job = options("Title this", controller.signal);
  const pending = agent({}, { title: "hang-delete" }).title?.(job);
  await expect.poll(standInSessions, wait).toContain("deleting");
  controller.abort();
  await expect(pending).rejects.toThrow();
  expect(events()).toEqual(["initialize", "new", "prompt"]);
  expect(job.processes.pids.size).toBe(0);
});

test("a question at deletion invalidates even a successful answer", async () => {
  await expect(agent({}, { listing: "question-on-delete" }).title?.(options())).rejects.toThrow();
  expect(events()).toEqual(["initialize", "new", "prompt", "delete"]);
  expect(standInSessions()).toEqual([]);
});

test("an aborted prompt gives an unresponsive deletion at most two seconds", async ({
  onTestFinished,
}) => {
  const controller = new AbortController();
  const job = options("Title this", controller.signal);
  const clock = new TestClock();
  const pending = agent({}, { title: "hang", listing: "hang-delete" }, clock).title?.(job);
  onTestFinished(async () => {
    controller.abort();
    clock.advance(30000);
    await pending?.catch(() => {});
  });
  await expect.poll(events, wait).toContain("prompt");
  controller.abort();
  await expect.poll(standInSessions, wait).toContain("deleting");
  clock.advance(1999);
  expect(job.processes.pids.size).toBe(1);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  await expect(pending).rejects.toThrow();
  expect(events()).toEqual(["initialize", "new", "prompt", "cancel"]);
  expect(job.processes.pids.size).toBe(0);
  expect(clock.pending).toBe(0);
});

test("a live title is cancelled and removed at the queue deadline", async ({ onTestFinished }) => {
  mkdirSync(dataDir);
  const processes = new MemoryProcesses();
  const clock = new TestClock();
  const log = vi.fn();
  const apply = vi.fn();
  const queue = new TitleQueue({
    dataDir,
    clock,
    processes,
    environment: async () => env(),
    apply,
    log,
    fail: (error) => {
      throw error;
    },
  });
  onTestFinished(() => queue.close());
  queue.add("queued", "Title this", clock.now(), agent({}, { title: "hang" }, clock));
  await expect.poll(events, wait).toContain("prompt");
  const { pid } = reports()[0];
  clock.advance(119_999);
  expect(processes.pids.has(pid)).toBe(true);
  expect(log).not.toHaveBeenCalled();
  clock.advance(1);
  expect(log).toHaveBeenCalledExactlyOnceWith("The title of session queued timed out");
  await expect.poll(() => readdirSync(dataDir), wait).toEqual([]);
  expect(events()).toEqual(["initialize", "new", "prompt", "cancel", "delete"]);
  expect(standInSessions()).toEqual([]);
  expect(processes.pids.size).toBe(0);
  expect(isRunning(pid)).toBe(false);
  expect(apply).not.toHaveBeenCalled();
  expect(clock.pending).toBe(0);
});

test.each(["normal", "long", "held"])(
  "the server handles a %s title separately from the turn",
  async (title) => {
    const server = await begin("acp-title-" + title);
    const client = await connect();
    const session = await startSession(client, "acptest");
    expect(await turn(client, session, "models")).toBe("done");
    await expect.poll(events, wait).toContain("prompt");
    if (title === "held") {
      expect((await entityData(client, "session", session)).title).toBe("models");
      await client.client.call("sessions.rename", { session, title: "Mine" });
      writeFileSync(join(home, "release-title"), "");
      await server.waitForLog(/because the user renamed it/);
    }
    const expected =
      title === "held"
        ? "Mine"
        : title === "normal"
          ? "Repair the pipeline"
          : "🌊".repeat(99) + "…";
    await expect
      .poll(async () => (await entityData(client, "session", session)).title, wait)
      .toBe(expected);
    const call = reports()[2];
    expect(dirname(call.folder)).toBe(dataDir);
    expect(existsSync(call.folder)).toBe(false);
    expect(isRunning(call.pid)).toBe(false);
    expect(await turn(client, session, "models")).toBe("done");
    expect(standInSessions()).toHaveLength(1);
    expect(JSON.stringify(await timeline(client, session))).not.toContain("Repair the pipeline");
    await stop(server);
    expect(events()).toEqual(["initialize", "new", "prompt", "delete"]);
    expect(rawEntries(session).join(" ")).not.toMatch(
      /Repair the pipeline|private thoughts|isolated-title|2 to 8 words|🌊/u,
    );
  },
);

test("a failure title leaves the first title and shows nothing in the session", async () => {
  const server = await begin("acp-title-failure");
  const client = await connect();
  const session = await startSession(client, "acptest");
  expect(await turn(client, session, "models")).toBe("done");
  await server.waitForLog(/could not write the title/);
  expect((await entityData(client, "session", session)).title).toBe("models");
  expect(reports().filter((row) => row.event === "prompt")).toHaveLength(1);
  expect(events()).toContain("delete");
  expect(standInSessions()).toHaveLength(1);
  expect(JSON.stringify(await timeline(client, session))).not.toMatch(
    /Repair the pipeline|Unexpected tool|Title failed|Which colour/,
  );
  await stop(server);
});

test.each([
  "question",
  "permission",
  "tool",
  "tool-update",
  "cancelled",
  "malformed",
  "broken",
  "drift",
  "exit",
  "empty",
  "refuse-delete",
] as const)("a %s title fails or returns empty at the adapter and cleans up", async (title) => {
  const job = options();
  if (title === "empty") expect(await agent({}, { title }).title?.(job)).toBe("");
  else await expect(agent({}, { title }).title?.(job)).rejects.toThrow(/could not write/);
  const report = reports();
  expect(report.filter((row) => row.event === "prompt")).toHaveLength(1);
  if (title === "permission" || title === "question")
    expect(report.find((row) => row.event === title)?.answer).toEqual(
      title === "permission" ? { outcome: { outcome: "cancelled" } } : { action: "cancel" },
    );
  if (
    ["question", "permission", "tool", "tool-update", "malformed", "broken", "drift"].includes(
      title,
    )
  )
    expect(events()).toContain("cancel");
  expect(events().includes("delete")).toBe(title !== "exit" && title !== "refuse-delete");
  expect(standInSessions()).toHaveLength(title === "exit" || title === "refuse-delete" ? 1 : 0);
  expect(job.processes.pids.size).toBe(0);
});

test.each(["terminal", "wrong-content", "wrong-update", "level-change"] as const)(
  "a title rejects %s even if the agent returns a normal answer",
  async (title) => {
    await expect(agent({}, { title }).title?.(options())).rejects.toThrow(/could not write/);
    if (title === "terminal") expect(events()).toContain("refused");
    expect(events()).toContain("delete");
    expect(standInSessions()).toEqual([]);
  },
);

test("title authentication carries the fixed metadata", async () => {
  const adapter = agent(
    { authMethod: "silent", authMeta: { headless: true } },
    { listing: "auth-meta" },
  );
  await expect(adapter.title?.(options())).resolves.toBe("Repair the pipeline");
  expect(reports().find((row) => row.event === "new")).toMatchObject({ authenticated: true });
});

test("a title prompt preserves Unicode line and paragraph separators", async () => {
  const message = "one\u2028two\u2029three";
  const job = options(message, AbortSignal.timeout(wait.timeout));
  await expect(agent().title?.(job)).resolves.toBe("Repair the pipeline");
  expect(reports()[2].prompt).toContain(JSON.stringify(message));
});
