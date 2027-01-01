import { plainText } from "./clean-text.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { codexAdapter } from "./codex.ts";
import { isRunning } from "./test-session-server.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";
import { codexStandIn, codexStandInVersion } from "./test-setups.ts";
import { temporaryFolder } from "./test-support.ts";
import { commitText, pullRequest } from "./session-title.ts";
import { TitleQueue } from "./title-queue.ts";

async function setup(mode = "normal") {
  const home = await temporaryFolder();
  const folder = join(home.path, "data");
  mkdirSync(folder, { mode: 0o700 });
  const clock = new TestClock();
  const processes = new MemoryProcesses();
  const adapter = codexAdapter({ clock, locate: () => codexStandIn(codexStandInVersion) });
  const env = { HOME: home.path, WRITER_MODE: mode };
  const logs: string[] = [];
  const titles: string[] = [];
  const queue = new TitleQueue({
    clock,
    dataDir: folder,
    processes,
    environment: async () => env,
    variables: (agent) => ({ env: { WRITER: agent }, secrets: [] }),
    log: (line) => logs.push(line),
    apply: (_, text) => titles.push(text),
    fail: (error) => {
      throw error;
    },
  });
  const controller = new AbortController();
  onTestFinished(async () => {
    controller.abort();
    await queue.close();
    await home.remove();
  });
  const file = join(home.path, "codex-writer");
  function reports(): { method?: string; pid: number; folder: string; retrying?: boolean }[] {
    return existsSync(file)
      ? readFileSync(file, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
      : [];
  }
  const options = {
    env,
    clean: plainText,
    signal: controller.signal,
    processes,
    folder,
    text: "Private question",
  };
  function ended() {
    expect(processes.pids.size).toBe(0);
    expect(isRunning(reports()[0].pid)).toBe(false);
    expect(clock.pending).toBe(0);
  }
  return { clock, controller, adapter, queue, options, reports, logs, titles, ended };
}

test("the queue gives Codex an empty private folder and its writer environment; a provider retry finishes the same turn", async () => {
  const h = await setup("retry");
  h.queue.add("session", h.options.text, h.clock.now(), h.adapter);
  await expect.poll(() => h.titles).toEqual(["Task Private question"]);
  const [start, init, list, thread, turn] = h.reports();
  expect(dirname(start.folder)).toBe(h.options.folder);
  expect(readdirSync(h.options.folder)).toEqual([]);
  expect(start).toMatchObject({
    files: [],
    mode: 0o700,
    writer: "codex",
    remote: "1",
    log: "off",
    args: expect.arrayContaining([
      'model_provider="openai"',
      'history.persistence="none"',
      "features.hooks=false",
      "features.plugins=false",
    ]),
  });
  expect(init).toMatchObject({ method: "initialize", capabilities: { experimentalApi: true } });
  expect(list.method).toBe("model/list");
  expect(thread).toMatchObject({
    method: "thread/start",
    model: "gpt-6-luna",
    modelProvider: "openai",
    config: { model_reasoning_effort: "low" },
    allowProviderModelFallback: false,
    ephemeral: true,
    isolatedDynamicTools: true,
    dynamicTools: [],
    environments: [],
    experimentalRawEvents: true,
    approvalPolicy: "never",
    sandbox: "read-only",
  });
  expect(turn).toMatchObject({
    method: "turn/start",
    model: "gpt-6-luna",
    effort: "low",
    threadId: "isolated",
  });
  expect(h.reports()).toHaveLength(5);
  expect(h.logs).toEqual([]);
  h.ended();
});

test("a trailing mark does not replace a written title", async () => {
  const h = await setup("after-title");
  await expect(h.adapter.title!(h.options)).resolves.toBe("Task Private question");
  h.ended();
});

test("title instructions go to the isolated thread, away from the message", async () => {
  const h = await setup();
  const instructions = "Use uppercase.\nKeep punctuation.";
  await expect(h.adapter.title!({ ...h.options, instructions })).resolves.toBe(
    "Task Private question",
  );
  expect(h.reports()[3]).toMatchObject({
    developerInstructions: expect.stringContaining(instructions),
    ephemeral: true,
    dynamicTools: [],
  });
  expect(h.logs).toEqual([]);
  h.ended();
});

test.each(["branchName", "pullRequestText", "cleanUp"] as const)(
  "%s uses the requested model and level for the isolated turn",
  async (operation) => {
    const h = await setup();
    await expect(
      h.adapter[operation]!({
        ...h.options,
        model: "other",
        thinkingLevel: "high",
        instructions: "Write a branch name",
      }),
    ).resolves.toBe("Task Private question");
    const instructions = {
      branchName: "Write a branch name",
      pullRequestText: "JSON object",
      cleanUp: "misheard",
    };
    expect(h.reports()[3]).toMatchObject({
      model: "other",
      developerInstructions: expect.stringContaining(instructions[operation]),
    });
    expect(h.reports()[4]).toMatchObject({ model: "other", effort: "high" });
    h.ended();
  },
);

test("final clean-up uses only the dictation instructions", async () => {
  const h = await setup();
  const cleanUpInstructions = "Keep spoken corrections.";
  await h.adapter.cleanUp!({
    ...h.options,
    instructions: "Write a branch name",
    cleanUpInstructions,
  });
  expect(h.reports()[3]).toMatchObject({ developerInstructions: cleanUpInstructions });
  h.ended();
});

test.each([
  ["commitText", commitText],
  ["pullRequestText", pullRequest],
] as const)("%s has what is added after its own instructions", async (operation, usual) => {
  const h = await setup();
  await h.adapter[operation]!(h.options);
  expect(h.reports()[3]).toMatchObject({ developerInstructions: usual });
  h.ended();
  const next = await setup();
  await next.adapter[operation]!({ ...next.options, added: "Start with TEA:" });
  expect(next.reports()[3]).toMatchObject({ developerInstructions: usual + " Start with TEA:" });
  expect(JSON.stringify(next.reports()[4])).not.toContain("TEA:");
  next.ended();
});

test.each([
  [{ thinkingLevel: "medium" }, "gpt-6-luna", "medium"],
  [{ model: "other" }, "other", "minimal"],
] as const)("a partial choice %j keeps the other default", async (choice, model, effort) => {
  const h = await setup();
  await h.adapter.title!({ ...h.options, ...choice });
  expect(h.reports()[4]).toMatchObject({ model, effort });
  h.ended();
});

test.each(["unlisted", "unsupported", "missing", "unsafe", "saved", "substitute", "effort"])(
  "%s fails before any turn",
  async (mode) => {
    const h = await setup(mode);
    await expect(
      h.adapter.title!({
        ...h.options,
        ...(mode === "unlisted" && { model: "unknown" }),
        ...(mode === "unsupported" && { thinkingLevel: "minimal" }),
      }),
    ).rejects.toThrow("Codex could not");
    expect(h.reports().map((r) => r.method)).not.toContain("turn/start");
    h.ended();
  },
);

test.each([
  "mark",
  "tool",
  "command",
  "command-approval",
  "changed-effort",
  "permission",
  "form",
  "unknown",
  "failed",
])("%s fails immediately and ends the process without another turn", async (mode) => {
  const h = await setup(mode);
  await expect(h.adapter.title!(h.options)).rejects.toThrow(
    "Codex could not write the requested text.",
  );
  expect(h.reports().filter((r) => r.method === "turn/start")).toHaveLength(1);
  h.ended();
});

test("a cancelled job starts no writer", async () => {
  const h = await setup();
  h.controller.abort();
  await expect(h.adapter.title!(h.options)).rejects.toThrow();
  expect(h.reports()).toEqual([]);
  expect(h.options.processes.pids.size).toBe(0);
});

test("abort as the process starts ends it before initialization", async () => {
  const h = await setup();
  const pids: number[] = [];
  await expect(
    h.adapter.title!({
      ...h.options,
      processes: {
        add(pid) {
          pids.push(pid);
          h.options.processes.add(pid);
          h.controller.abort();
        },
        remove(pid) {
          h.options.processes.remove(pid);
        },
      },
    }),
  ).rejects.toThrow();
  expect(pids).toHaveLength(1);
  expect(h.options.processes.pids.size).toBe(0);
  expect(isRunning(pids[0])).toBe(false);
  expect(h.reports().some((r) => r.method === "initialize")).toBe(false);
});

test.each(["initialize", "model/list", "thread/start", "turn/start", "retrying"])(
  "abort during %s ends the process",
  async (mode) => {
    const h = await setup(mode);
    const result = h.adapter.title!(h.options);
    await expect.poll(() => h.reports().some((r) => r.method === mode || r.retrying)).toBe(true);
    h.controller.abort();
    await expect(result).rejects.toThrow();
    h.ended();
  },
);

test.each(["deadline", "shutdown"])(
  "%s ends a retrying job without applying an answer",
  async (mode) => {
    const h = await setup("retrying");
    h.queue.add("session", h.options.text, h.clock.now(), h.adapter);
    await expect.poll(() => h.reports().at(-1)?.retrying).toBe(true);
    if (mode === "deadline") {
      h.clock.advance(120_000);
      await expect.poll(() => readdirSync(h.options.folder)).toEqual([]);
      expect(h.logs).toEqual(["The title of session session timed out"]);
    } else await h.queue.close();
    h.ended();
    expect(h.titles).toEqual([]);
  },
);
