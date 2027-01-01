import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedParams, TitleApi, TitleWriter } from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { AgentAdapter, TitleOptions } from "./adapter.ts";
import { fakeAdapterWith } from "./fake-agent.ts";
import { startProvider } from "./dictation/test-cloud.ts";
import type { Call } from "./methods.ts";
import { TitleService } from "./title-api.ts";
import { Directory } from "./directory.ts";
import { Settings } from "./settings.ts";
import { SavedSettings } from "./saved-settings/index.ts";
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
    folder: repo.path,
    db,
    handlers,
    call,
  };
}

test("Git and dictation can override the title model and follow it again", async () => {
  const write = vi.fn(async ({ model }: TitleOptions) => model ?? "agent");
  const jobs = {
    title: write,
    branchName: write,
    commitText: async ({ model }: TitleOptions) => "Commit " + model,
    pullRequestText: async ({ model }: TitleOptions) => "Proposal " + model,
    cleanUp: write,
  };
  const h = await setup(
    { ...fakeAdapterWith({}), ...jobs },
    { ...jobs, title: async () => "Session title" },
  );
  const update = (params: ParsedParams<"settings.update">) =>
    h.handlers["settings.update"](params, { ...h.call, features: ["short-text-writers"] });
  const speech = () =>
    new Promise((resolve) =>
      h.sessions
        .dictationWriter("test")!
        .submit("spoken", h.clock.now(), new AbortController().signal, resolve),
    );
  await update({ gitTextWriter: selected, dictationWriter: { ...defaults, model: "fake-small" } });
  const session = await h.start();
  h.sessions.send({ session, text: "A task" });
  await expect.poll(() => h.title(session)).toBe("Session title");
  expect(await h.branch("Branch")).toBe("fake-large");
  expect(await h.sessions.commitWriter(session).write("Patch", h.clock.now())).toBe(
    "Commit fake-large",
  );
  expect(await h.sessions.pullRequestWriter(session).write("Proposal", h.clock.now())).toBe(
    "Proposal fake-large",
  );
  await h.set(defaults);
  expect(await speech()).toEqual({ answer: "fake-small" });
  expect(await h.branch("Still explicit")).toBe("fake-large");
  await update({ dictationWriter: null, gitTextWriter: null });
  expect(await h.branch("Inherited")).toBe("agent");
  await h.set(selected);
  expect(await speech()).toEqual({ answer: "fake-large" });
});

test.each([null, "https://second.invalid"])(
  "changing the connection to %s clears only its writers on restart",
  async (address) => {
    const h = await setup();
    const call = { ...h.call, features: ["short-text-writers"] };
    const titleApi = { kind: "openai" as const, address: "https://first.invalid", model: "one" };
    const api = { api: true as const, model: "two" };
    const update = (params: ParsedParams<"settings.update">) =>
      h.handlers["settings.update"](params, call);
    const reload = () => {
      const settings = new Settings({
        db: h.db,
        directory: new Directory(),
        saved: new SavedSettings(h.db, () => h.clock.now()),
        containsToken: () => false,
        log: (line) => h.logs.push(line),
      });
      settings.load();
      return settings.values;
    };
    await update({ titleApi, titleWriter: "api", dictationWriter: api, gitTextWriter: selected });
    await update({ titleApi: { ...titleApi, model: "new-default" } });
    expect(reload()).toMatchObject({
      titleWriter: "api",
      dictationWriter: api,
      gitTextWriter: selected,
    });
    await update({ titleApi: address ? { ...titleApi, address } : null });
    expect(reload()).toMatchObject({
      titleWriter: null,
      dictationWriter: null,
      gitTextWriter: selected,
    });
  },
);

test.each(["anthropic", "openai"] as const)(
  "testing %s requires a generation response identifying the model",
  async (kind) => {
    const h = await setup();
    const endpoint = { kind, address: "https://service.invalid" };
    const service = new TitleService(
      h.home,
      (line) => h.logs.push(line),
      () => ({ ...endpoint, model: "other" }),
    );
    const key = "made-up-key";
    service.setKey({ ...endpoint, key });
    const reply =
      kind === "openai"
        ? { choices: [{ message: { content: "Ready" }, finish_reason: "stop" }] }
        : { content: [{ type: "text", text: "Ready" }], stop_reason: "end_turn" };
    const check = (result: unknown) =>
      service.check(
        { model: "selected" },
        undefined,
        async (target, credential, path, _signal, body) => {
          expect(target).toMatchObject(endpoint);
          expect(credential).toBe(key);
          expect(path).toBe(kind === "openai" ? "/chat/completions" : "/messages");
          expect(JSON.parse(body!)).toEqual({
            model: "selected",
            ...(kind === "anthropic" && { max_tokens: 16 }),
            messages: [{ role: "user", content: "Reply with the single word Ready." }],
          });
          return result;
        },
      );
    expect(await check({ ...reply, model: "actual" })).toEqual({
      models: [],
      respondingModel: "actual",
    });
    for (const invalid of [reply, { data: [{ id: "selected" }] }, { ...reply, model: key }])
      await expect(check(invalid)).rejects.toThrow(/invalid answer/);
    expect(JSON.stringify(h.logs)).not.toContain(key);
  },
);

test("testing a model generates fixed text and rejects a key in the response", async () => {
  const h = await setup();
  const key = "synthetic-private-key";
  const call = { ...h.call, features: ["short-text-writers"] };
  const seen: unknown[] = [];
  const api = await startProvider(async (req, res) => {
    let text = "";
    req.setEncoding("utf8");
    for await (const chunk of req) text += String(chunk);
    seen.push([req.method, req.url, JSON.parse(text)]);
    res.end(
      JSON.stringify({
        model: seen.length === 1 ? "responding" : key,
        choices: [{ message: { content: "Ready" }, finish_reason: "stop" }],
      }),
    );
  });
  onTestFinished(api.close);
  const endpoint = { kind: "openai" as const, address: api.origin };
  await h.handlers["settings.update"](
    {
      titleApi: { ...endpoint, model: "default" },
      titleInstructions: "private title instructions",
    },
    call,
  );
  await h.handlers["titleApi.setKey"]({ ...endpoint, key }, call);
  const check = () => h.handlers["titleApi.check"]({ model: "selected" }, call);
  expect(await check()).toEqual({ models: [], respondingModel: "responding" });
  expect(seen).toEqual([
    [
      "POST",
      "/chat/completions",
      {
        model: "selected",
        messages: [{ role: "user", content: "Reply with the single word Ready." }],
      },
    ],
  ]);
  await expect(check()).rejects.toThrow(/invalid answer/);
  expect(JSON.stringify(h.logs)).not.toContain(key);
});

test.each(["anthropic", "openai"] as const)(
  "the %s API writes all four jobs through the queue",
  async (kind) => {
    const h = await setup();
    const key = "made-up-private-key";
    const seen: unknown[] = [];
    const answers = [
      "Title: 'New task'.",
      "new-branch",
      '{"title":"Do it","description":"Work"}',
      "Corrected text",
    ];
    const api = await startProvider(async (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += String(chunk);
      seen.push({ url: req.url, method: req.method, headers: req.headers, body: JSON.parse(body) });
      const text = answers[seen.length - 1];
      res.end(
        JSON.stringify(
          kind === "openai"
            ? { choices: [{ message: { content: text }, finish_reason: "stop" }] }
            : { content: [{ type: "text", text }], stop_reason: "end_turn" },
        ),
      );
    });
    onTestFinished(api.close);
    const endpoint = { kind, address: api.origin + "/v1/" };
    const titleApi = { ...endpoint, model: "test-model" };
    const replies: unknown[] = [];
    replies.push(await h.handlers["settings.update"]({ titleApi, titleWriter: "api" }, h.call));
    replies.push(await h.handlers["titleApi.setKey"]({ ...endpoint, key }, h.call));
    replies.push(await h.handlers["titleApi.state"]({}, h.call));
    const session = await h.start();
    h.sessions.send({ session, text: "Title request" });
    await expect.poll(() => h.title(session)).toBe("New task");
    expect(await h.branch("Branch request")).toBe(answers[1]);
    expect(await h.sessions.pullRequestWriter(session).write("PR request", h.clock.now())).toBe(
      answers[2],
    );
    const result = await new Promise((resolve) =>
      h.sessions
        .dictationWriter("test")!
        .submit("Piece", h.clock.now(), new AbortController().signal, resolve),
    );
    expect(result).toEqual({ answer: answers[3] });
    expect(seen).toHaveLength(4);
    for (const [i, input] of ["Title request", "Branch request", "PR request", "Piece"].entries()) {
      const user = { role: "user", content: JSON.stringify({ message: input }) };
      const system = expect.stringContaining(
        ["Name the task", "Name the branch", "JSON object", "misheard"][i]!,
      );
      expect(seen[i]).toMatchObject({
        method: "POST",
        url: kind === "openai" ? "/v1/chat/completions" : "/v1/messages",
        headers:
          kind === "openai"
            ? { authorization: `Bearer ${key}` }
            : { "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: {
          model: titleApi.model,
          ...(kind === "openai"
            ? { messages: [{ role: "system", content: system }, user] }
            : { system, messages: [user], max_tokens: [4096, 4096, 8192, 8192][i] }),
        },
      });
      expect(seen[i]).not.toHaveProperty("body.tools");
      if (kind === "openai") {
        expect(seen[i]).not.toHaveProperty("body.max_tokens");
        expect(seen[i]).not.toHaveProperty("body.max_completion_tokens");
      }
    }
    expect(
      JSON.stringify([replies, h.logs, h.db.prepare("SELECT * FROM settings").all()]),
    ).not.toContain(key);
  },
);

test("a refused key leaves the first words and only the reason reaches the log", async () => {
  const key = "made-up-refused-key";
  const api = await startProvider((_req, res) => {
    res.writeHead(401);
    res.end(JSON.stringify({ error: { message: key } }));
  });
  onTestFinished(api.close);
  const h = await setup();
  const endpoint = { kind: "openai" as const, address: api.origin };
  await h.handlers["settings.update"](
    { titleWriter: "api", titleApi: { ...endpoint, model: "test" } },
    h.call,
  );
  await h.handlers["titleApi.setKey"]({ ...endpoint, key }, h.call);
  const session = await h.start();
  h.sessions.send({ session, text: "Keep these words" });
  await expect.poll(() => h.logs.join("\n")).toContain("refused the key");
  expect(h.title(session)).toBe("Keep these words");
  expect(api.requests).toBe(1);
  await expect(h.sessions.suggestName({ session, title: "Keep these words" })).rejects.toThrow(
    "refused the key",
  );
  expect(h.title(session)).toBe("Keep these words");
  expect(api.requests).toBe(2);
  expect(JSON.stringify([h.logs, h.sessions.read({ sessions: [session] })])).not.toContain(key);
});

test("a queued branch job skips dispatch when the connection changes before it runs", async () => {
  const h = await setup();
  const first = await startProvider((_request, response) => {
    response.end();
  });
  onTestFinished(first.close);
  const received: unknown[] = [];
  const second = await startProvider((request, response) => {
    received.push(request.headers.authorization);
    response.end(
      JSON.stringify({
        choices: [{ message: { content: "fresh-branch" }, finish_reason: "stop" }],
      }),
    );
  });
  onTestFinished(second.close);
  const save = (address: string) =>
    h.handlers["settings.update"](
      { titleWriter: "api", titleApi: { kind: "openai", address, model: "example" } },
      h.call,
    );
  await save(first.origin);
  const queued = h.branch("First request");
  await save(second.origin);
  const key = "second-example-key";
  await h.handlers["titleApi.setKey"]({ kind: "openai", address: second.origin, key }, h.call);
  expect(await queued).toBeUndefined();
  expect(first.requests).toBe(0);
  expect(second.requests).toBe(0);
  expect(await h.branch("Second request")).toBe("fresh-branch");
  expect(received).toEqual([`Bearer ${key}`]);
});

test("the connection survives agent selection; only a matching endpoint can use a key", async () => {
  const h = await setup();
  const key = "synthetic-private-value";
  const received: unknown[] = [];
  const api = await startProvider((req, res) => {
    received.push([req.url, req.headers.authorization, req.headers["x-api-key"]]);
    res.end(JSON.stringify({ data: [{ id: "one" }] }));
  });
  onTestFinished(api.close);
  const endpoint = { kind: "openai" as const, address: api.origin };
  const other = { ...endpoint, address: api.origin + "/v1" };
  const anthropic = { ...endpoint, kind: "anthropic" as const };
  const state = () => h.handlers["titleApi.state"]({}, h.call);
  const save = (titleApi: TitleApi | null) => h.handlers["settings.update"]({ titleApi }, h.call);
  const set = () => h.handlers["titleApi.setKey"]({ ...endpoint, key }, h.call);
  const check = (params: ParsedParams<"titleApi.check">) =>
    h.handlers["titleApi.check"](params, h.call);
  await h.set("api");
  expect(await h.branch("Missing")).toBeUndefined();
  expect(await state()).toEqual({ keySet: false, canWriteTitles: false });
  await save({ ...endpoint, model: "first" });
  await set();
  await h.set(selected);
  await save({ ...endpoint, model: "second" });
  await h.set("api");
  expect(await state()).toEqual({ keySet: true, canWriteTitles: true });
  for (const params of [
    {},
    { endpoint },
    { endpoint: other },
    { endpoint, key: null },
    { endpoint: anthropic, key: "trial" },
  ])
    expect(await check(params)).toEqual({ models: ["one"] });
  await expect(check({ endpoint: anthropic })).rejects.toThrow(/needs a key/);
  expect(received).toEqual([
    ["/models", `Bearer ${key}`, undefined],
    ["/models", `Bearer ${key}`, undefined],
    ["/v1/models", undefined, undefined],
    ["/models", undefined, undefined],
    ["/models", undefined, "trial"],
  ]);
  for (const next of [other, anthropic, null]) {
    await save(next && { ...next, model: "changed" });
    expect(await state()).toEqual({ keySet: false, canWriteTitles: next === other });
    expect(set).toThrow(/saved/);
    if (next === anthropic) expect(await h.branch("No key")).toBeUndefined();
    await save({ ...endpoint, model: "first" });
    expect(await state()).toEqual({ keySet: false, canWriteTitles: true });
    await set();
  }
  await h.handlers["titleApi.removeKey"]({}, h.call);
  expect(await state()).toEqual({ keySet: false, canWriteTitles: true });
  expect(api.requests).toBe(5);
  expect(JSON.stringify(h.logs)).not.toContain(key);
});

test("suggesting uses the chosen model once and rejects an unusable answer without a fallback", async () => {
  const own = vi.fn(async () => "Fallback");
  const write = vi.fn(async (_options: TitleOptions) => "  ");
  const h = await setup({ ...fakeAdapterWith({}), title: write }, { title: own });
  await h.set(selected);
  const session = await h.start();
  const title = "Before";
  h.sessions.rename({ session, title });
  h.sessions.send({ session, text: "New work" });
  await expect(h.handlers["sessions.suggestName"]({ session, title }, h.call)).rejects.toThrow(
    "usable name",
  );
  expect(write).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      model: "fake-large",
      thinkingLevel: "high",
      text: expect.stringContaining("New work"),
    }),
  );
  expect(own).not.toHaveBeenCalled();
  expect(h.title(session)).toBe(title);
});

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
    const { project, handlers, call, folder } = h;
    writeFileSync(join(folder, "CLAUDE.md"), "Whistle while you work.");
    await handlers["projects.setTrust"]({ project, trust: "ask" }, call);
    const variable = { name: "TEST_VARIABLE", value };
    if (owner === "agent") await handlers["agents.setSecret"]({ ...variable, agent: "test" }, call);
    else await handlers["projects.setSecret"]({ ...variable, project }, call);
    await h.set(defaults);
    const session = await h.start();
    await drainTitles(h, session, () => {
      h.sessions.send({ session, text: value });
    });
    await vi.waitFor(() =>
      expect(h.sessions.read({ sessions: [session] }).sessions[0]!.data.request?.kind).toBe(
        "trust",
      ),
    );
    await expect(h.sessions.suggestName({ session, title: value })).rejects.toThrow(
      "cannot go to the title writer",
    );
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
  const api = await startProvider((_req, res) => {
    res.end();
  });
  onTestFinished(api.close);
  await h.handlers["settings.update"](
    { titleWriter: "api", titleApi: { kind: "openai", address: api.origin, model: "example" } },
    h.call,
  );
  expect(await h.branch(secret)).toBeUndefined();
  expect(await proposal.write(secret, h.clock.now())).toBeUndefined();
  expect(h.sessions.dictationWriter("test")!.safe(secret)).toBe(false);
  expect(api.requests).toBe(0);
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
