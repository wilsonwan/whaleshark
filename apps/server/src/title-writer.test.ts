import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TitleWriter } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { AgentAdapter, TitleOptions } from "./adapter.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import type { Call } from "./methods.ts";
import type { Sessions } from "./sessions.ts";
import { memoryDatabase, setupHandlers } from "./test-connection.ts";
import { testAdapter, TestClock } from "./test-sessions.ts";
import { temporaryFolder } from "./test-support.ts";
import { tick } from "./tools/test-secrets.ts";

const defaults = { agent: "fake", model: null, thinkingLevel: null };
const selected = { agent: "fake", model: "fake-large", thinkingLevel: "high" };

async function setup(
  writer = fakeAdapterWith({}),
  own: Partial<AgentAdapter> = {},
  stored?: TitleWriter,
) {
  const db = memoryDatabase();
  if (stored)
    db.prepare("INSERT INTO settings (name, value) VALUES ('titleWriter', ?)").run(
      JSON.stringify(stored),
    );
  const home = await temporaryFolder();
  const repo = await temporaryFolder();
  const logs: string[] = [];
  const clock = new TestClock();
  let getSessions!: () => Sessions;
  const handlers = setupHandlers({
    db,
    home: home.path,
    dataDir: home.path,
    sessionClock: clock,
    adapters: [{ ...testAdapter().adapter, ...own }, writer],
    environment: async () => ({ HOME: home.path, PATH: process.env.PATH ?? "" }),
    log: (line) => logs.push(line),
    onTools: (tools) => {
      getSessions = () => tools.sessions() as Sessions;
    },
  });
  const sessions = getSessions();
  onTestFinished(async () => {
    await sessions.close();
    await home.remove();
    await repo.remove();
  });
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: repo.path }, call)).project.id;
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  const start = async () =>
    (await handlers["sessions.start"]({ project, agent: "test" }, call)).session.id;
  const set = async (titleWriter: TitleWriter | null) =>
    handlers["settings.update"]({ titleWriter }, call);
  const title = (session: string) => sessions.read({ sessions: [session] }).sessions[0]!.data.title;
  const branch = (hint: string) =>
    sessions.branchName("test", project, hint, "Name the branch", new AbortController().signal);
  return {
    sessions,
    project,
    start,
    set,
    title,
    logs,
    branch,
    clock,
    home: home.path,
    handlers,
    call,
  };
}

test("by default all four operations use the session adapter without overrides", async () => {
  const write = vi.fn(async ({ text }: TitleOptions) => `Own ${text}`);
  const h = await setup(fakeAdapterWith({}), {
    title: write,
    branchName: write,
    pullRequestText: write,
    cleanUp: write,
  });
  const session = await h.start();
  h.sessions.send({ session, text: "Title" });
  await expect.poll(() => h.title(session)).toBe("Own Title");
  expect(await h.branch("Branch")).toBe("Own Branch");
  expect(await h.sessions.pullRequestWriter(session).write("Proposal", h.clock.now())).toBe(
    "Own Proposal",
  );
  const writer = h.sessions.dictationWriter("test")!;
  const result = await new Promise((resolve) =>
    writer.submit("Piece", h.clock.now(), new AbortController().signal, resolve),
  );
  expect(result).toEqual({ answer: "Own Piece" });
  expect(write).toHaveBeenCalledTimes(4);
  for (const [options] of write.mock.calls) {
    expect(options).not.toHaveProperty("model");
    expect(options).not.toHaveProperty("thinkingLevel");
  }
});

test("the machine writer receives its own environment and the queued choice in an empty folder", async () => {
  const fake = fakeAdapterWith({});
  const write = vi.fn(async (options: TitleOptions) => {
    expect(options.env.WRITER).toBe("fake");
    expect(readdirSync(options.folder)).toEqual([]);
    return fake.title!(options);
  });
  const h = await setup({ ...fake, title: write });
  await h.handlers["settings.update"](
    {
      agentPreferences: {
        fake: { env: [{ name: "WRITER", value: "fake" }] },
        test: { env: [{ name: "WRITER", value: "test" }] },
      },
    },
    h.call,
  );
  const first = await h.start();
  const next = await h.start();
  await h.set(selected);
  h.sessions.send({ session: first, text: "First job" });
  await h.set(defaults);
  h.sessions.send({ session: next, text: "Second job" });
  await h.set(null);
  await expect
    .poll(() => [h.title(first), h.title(next)])
    .toEqual(["Task First job", "Task Second job"]);
  const calls = readFileSync(join(h.home, "title-calls"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(calls).toHaveLength(2);
  expect(calls).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ model: "fake-large", thinkingLevel: "high" }),
      expect.objectContaining({ model: "fake-small" }),
    ]),
  );
  expect(
    write.mock.calls.find(([options]) => options.text === "Second job")![0],
  ).not.toHaveProperty("model");
});

test.each(["missing", "signed-out", "failure", "model", "level"] as const)(
  "a writer problem (%s) leaves the first words and never tries the session agent",
  async (problem) => {
    const own = vi.fn(async () => "Fallback");
    const writer = fakeAdapterWith({ titleAnswer: problem === "failure" ? "failure" : "normal" });
    if (problem === "missing" || problem === "signed-out")
      writer.check = async () => ({ state: problem, message: "Unavailable", version: null });
    const h = await setup(writer, { title: own });
    await h.set({
      ...selected,
      model: problem === "model" ? "missing" : problem === "level" ? "fake-small" : selected.model,
    });
    const session = await h.start();
    h.sessions.send({ session, text: "Original words" });
    await expect
      .poll(() =>
        h.logs.filter((line) => line.includes(`could not write the title of session ${session}`)),
      )
      .toHaveLength(1);
    expect(h.title(session)).toBe("Original words");
    const report = join(h.home, "title-calls");
    const calls = existsSync(report) ? readFileSync(report, "utf8").trim().split("\n") : [];
    expect(calls).toHaveLength(problem === "failure" ? 1 : 0);
    expect(own).not.toHaveBeenCalled();
  },
);

test("a stored writer whose adapter is absent logs once and keeps the first words", async () => {
  const own = vi.fn(async () => "Fallback");
  const h = await setup(fakeAdapterWith({}), { title: own }, { ...defaults, agent: "removed" });
  const session = await h.start();
  h.sessions.send({ session, text: "Original words" });
  expect(
    h.logs.filter((line) => line.includes(`could not write the title of session ${session}`)),
  ).toHaveLength(1);
  expect(h.title(session)).toBe("Original words");
  expect(own).not.toHaveBeenCalled();
});

async function drainTitles(
  h: Awaited<ReturnType<typeof setup>>,
  session: string,
  send: () => void,
) {
  const proposal = h.sessions.pullRequestWriter(session);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const writer = h.sessions.adapter("fake");
  const write = writer.pullRequestText!;
  writer.pullRequestText = async (options) => {
    await gate;
    return write(options);
  };
  const held = proposal.write("Held", h.clock.now());
  writer.pullRequestText = write;
  try {
    send();
    expect(await proposal.write("After title", h.clock.now())).toBeDefined();
  } finally {
    release();
    await held;
  }
}

test.each(["agent", "project"])(
  "the first title withholds a stored %s variable while launch waits for trust",
  async (owner) => {
    const title = vi.fn(async () => "Other answer");
    const h = await setup({
      ...testAdapter("fake").adapter,
      title,
      pullRequestText: async () => "Done",
    });
    const value = "synthetic-value";
    const { project, handlers, call } = h;
    await handlers["projects.setTrust"]({ project, trust: "ask" }, call);
    const variable = { name: "TEST_VARIABLE", value };
    if (owner === "agent") await handlers["agents.setSecret"]({ ...variable, agent: "test" }, call);
    else await handlers["projects.setSecret"]({ ...variable, project }, call);
    await h.set(defaults);
    const session = await h.start();
    await drainTitles(h, session, () => {
      h.sessions.send({ session, text: value });
    });
    expect(h.sessions.read({ sessions: [session] }).sessions[0]!.data.request?.kind).toBe("trust");
    expect(title).not.toHaveBeenCalled();
    expect(h.title(session)).toBe(value);
  },
);

function heldCheck() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const check = vi.fn(async () => {
    await gate;
    return { state: "ready" as const, version: null };
  });
  return { check, release };
}

test("a different writer never receives text made secret after the title was queued", async () => {
  const { check, release } = heldCheck();
  const title = vi.fn(async () => "Other answer");
  const h = await setup({ ...testAdapter("fake").adapter, check, title });
  await h.set(defaults);
  const session = await h.start();
  const value = "new-synthetic-value";
  h.sessions.send({ session, text: value });
  try {
    await expect.poll(() => check.mock.calls.length).toBe(1);
    await h.handlers["projects.setSecret"](
      { project: h.project, name: "TEST_VARIABLE", value },
      h.call,
    );
  } finally {
    release();
  }
  await expect
    .poll(() =>
      h.logs.some((line) => line.includes(`could not write the title of session ${session}`)),
    )
    .toBe(true);
  expect(title).not.toHaveBeenCalled();
  expect(h.title(session)).toBe(value);
});

test("cancelling a piece frees the clean-up slot while its writer check is pending", async () => {
  const { check, release } = heldCheck();
  const cleanUp = vi.fn(async () => "Other answer");
  const h = await setup(
    { ...testAdapter("fake").adapter, check, title: cleanUp, cleanUp },
    {
      cleanUp: async () => "Own answer",
    },
  );
  await h.set(defaults);
  const controller = new AbortController();
  const first = vi.fn();
  h.sessions.dictationWriter("test")!.submit("First", h.clock.now(), controller.signal, first);
  try {
    await expect.poll(() => check.mock.calls.length).toBe(1);
    await h.set(null);
    const next = vi.fn();
    h.sessions
      .dictationWriter("test")!
      .submit("Next", h.clock.now(), new AbortController().signal, next);
    controller.abort();
    expect(first).toHaveBeenCalledWith("skipped");
    await expect.poll(() => next.mock.calls).toEqual([[{ answer: "Own answer" }]]);
    expect(cleanUp).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

test("only a known title adapter is selectable and missing operations never fall back", async () => {
  const own = vi.fn(async () => "Fallback");
  const h = await setup(
    { ...testAdapter("fake").adapter, title: async () => "Title" },
    { branchName: own, pullRequestText: own, cleanUp: own },
  );
  const session = await h.start();
  await expect(h.set({ ...defaults, agent: "unknown" })).rejects.toThrow("Unknown title writer");
  await expect(h.set({ ...defaults, agent: "test" })).rejects.toThrow("cannot write titles");
  await expect(h.set({ ...defaults, thinkingLevel: "high" })).rejects.toThrow("Invalid settings");
  const fast = { ...defaults, fast: false };
  await expect(h.set(fast)).rejects.toThrow("Invalid settings");
  await h.set(defaults);
  expect(await h.branch("Hint")).toBeUndefined();
  expect(() => h.sessions.pullRequestWriter(session)).toThrow("cannot write a pull request");
  expect(h.sessions.dictationWriter("test")).toBeUndefined();
  expect(own).not.toHaveBeenCalled();
});

test("only the session agent may receive a secret in short text", async () => {
  const own = vi.fn(async () => "Own answer");
  const other = vi.fn(async (_options: TitleOptions) => "Other answer");
  const h = await setup(
    { ...testAdapter("fake").adapter, title: other, branchName: other, pullRequestText: other },
    { title: own, branchName: own, pullRequestText: own },
  );
  const session = await h.start();
  h.sessions.send({ session, text: "Work" });
  await expect.poll(() => h.title(session)).toBe("Own answer");
  const secret = "synthetic-secret-value";
  const supplied = h.sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  await tick();
  const request = h.sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  h.sessions.answer({ session, request, answer: { kind: "secret", value: secret } });
  await supplied;
  const proposal = h.sessions.pullRequestWriter(session);
  await h.set(defaults);
  expect(await h.branch(secret)).toBeUndefined();
  expect(await proposal.write(secret, h.clock.now())).toBeUndefined();
  const second = await h.start();
  await drainTitles(h, second, () => {
    h.sessions.send({ session: second, text: secret });
  });
  expect(await h.branch("Safe")).toBe("Other answer");
  expect(await proposal.write("Safe", h.clock.now())).toBe("Other answer");
  expect(h.title(second)).toBe(secret);
  expect(other).not.toHaveBeenCalledWith(expect.objectContaining({ text: secret }));
  await h.set({ ...defaults, agent: "test" });
  expect(await h.branch(secret)).toBe("Own answer");
  expect(await proposal.write(secret, h.clock.now())).toBe("Own answer");
  expect(own).toHaveBeenCalledWith(expect.objectContaining({ text: secret }));
});
