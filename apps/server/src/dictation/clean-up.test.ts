import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi, onTestFinished } from "vite-plus/test";
import type { AgentAdapter, DictationWriterOptions, TitleOptions } from "../adapter.ts";
import { claudeCodeAdapter } from "../claude-code.ts";
import { fakeAdapterWith } from "../fake-agent.ts";
import type { Call } from "../methods.ts";
import { shortTextPrompt } from "../session-title.ts";
import type { Sessions } from "../sessions.ts";
import { setupHandlers } from "../test-connection.ts";
import { isRunning } from "../test-session-server.ts";
import { testAdapter } from "../test-sessions.ts";
import { standIn, standInVersion } from "../test-setups.ts";
import type { TitleAnswer } from "../test-title.ts";
import { tick } from "../tools/test-secrets.ts";
import {
  begin,
  closeDictations,
  join16,
  setup,
  silence,
  speech,
  temporaryFolder,
  until,
  type SetupOptions,
} from "./dictate-support.ts";
import { startProvider } from "./test-cloud.ts";

const open = new Set<Sessions>();
afterEach(async () => {
  await Promise.all(Array.from(open, (sessions) => sessions.close()));
  open.clear();
  await closeDictations();
});

const original = "do not use vight two times";
const revised = "do not use Vite two times";
const pause = join16(speech(4000), silence(704));
const counts = { revised: 0, unchanged: 0, discarded: 0, skipped: 0, failure: null };
const failure = "The agent could not clean up the text";

function world(
  adapter: AgentAdapter,
  texts: (string | Promise<string>)[] = [original],
  options: SetupOptions = {},
) {
  const made = setup(options);
  let transcribed = 0;
  if (!options.scripts) {
    const open = made.dictation.open.bind(made.dictation);
    vi.spyOn(made.dictation, "open").mockImplementation(async (...args) => {
      const hold = await open(...args);
      return { ...hold, transcribe: async () => texts[transcribed++] ?? "" };
    });
  }
  const home = temporaryFolder();
  let getSessions!: () => Sessions;
  const handlers = setupHandlers({
    dataDir: made.dataDir,
    db: made.db,
    home,
    adapters: [adapter, testAdapter("other").adapter],
    sessionClock: made.clock,
    environment: async () => ({ HOME: home, PATH: process.env.PATH ?? "" }),
    onTools: (tools) => {
      getSessions = () => tools.sessions() as Sessions;
    },
    log: (line) => made.logs.push(line),
  });
  const sessions = getSessions();
  open.add(sessions);
  made.useSessions(sessions);
  const client = made.connect();
  const add = (term = "Vite", project: string | null = null, heardAs: string[] = []) => {
    const result = client.call("dictation.addTerm", { project, term, heardAs }).result as {
      id: string;
    };
    return result.id;
  };
  const configure = (cleanUp = true) =>
    expect(client.call("dictation.configure", { cleanUp }).result).toEqual({});
  const start = (project?: string) => begin(client, project, adapter.id);
  const report = join(home, "title-calls");
  const calls = () =>
    existsSync(report)
      ? readFileSync(report, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as { pid: number; folder: string })
      : [];
  return {
    ...made,
    home,
    client,
    add,
    configure,
    start,
    calls,
    sessions,
    handlers,
    transcribed: () => transcribed,
  };
}

async function startSession(handlers: ReturnType<typeof setupHandlers>) {
  const call = {} as Call;
  const project = (await handlers["projects.add"]({ path: temporaryFolder() }, call)).project.id;
  await handlers["projects.setTrust"]({ project, trust: "trusted" }, call);
  return (await handlers["sessions.start"]({ project, agent: "test" }, call)).session.id;
}

function heldAnswer() {
  let resolve!: (value: string) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<string>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function scripted(
  write: NonNullable<AgentAdapter["cleanUp"]>,
  texts?: string[],
  options?: SetupOptions,
) {
  const { adapter } = testAdapter();
  adapter.cleanUp = write;
  const made = world(adapter, texts, options);
  made.configure();
  made.add();
  return made;
}

test("no switch or no terms needs no operation or summary", async () => {
  const cleanUp = vi.fn(async () => revised);
  const made = world({ ...testAdapter().adapter, cleanUp }, [original, original, original]);
  expect(made.client.call("dictation.subscribe").result).toMatchObject({ cleanUp: false });
  const id = made.add();
  for (const step of ["default", "empty", "disabled"]) {
    if (step === "empty") {
      made.configure();
      made.client.call("dictation.removeTerm", { id });
    }
    if (step === "disabled") {
      made.configure(false);
      made.add();
    }
    const recording = made.start();
    recording.send(speech(500));
    recording.finish();
    expect((await recording.untilEnded()).cleanUp).toBeNull();
    expect(recording.pieces()).toEqual([original]);
  }
  expect(cleanUp).not.toHaveBeenCalled();
  expect(made.client.events("dictation.changed").map((state) => state.cleanUp)).toContain(true);
  expect(made.client.events("dictation.changed").at(-1)?.cleanUp).toBe(false);
  expect(made.pids()).toHaveLength(1);
});

test("a missing or unknown id never falls back to the first capable adapter", async () => {
  const cleanUp = vi.fn(async () => revised);
  const made = scripted(cleanUp, [original, original]);
  for (const agent of [undefined, "unknown"]) {
    const recording = begin(made.client, undefined, agent);
    recording.send(speech(500));
    recording.finish();
    expect((await recording.untilEnded()).cleanUp).toEqual({
      ...counts,
      skipped: 1,
      failure: "No clean-up agent is available",
    });
    expect(recording.pieces()).toEqual([original]);
  }
  expect(cleanUp).not.toHaveBeenCalled();
});

test.each(["agent", "project"])(
  "a stored %s variable keeps a piece from a different writer before launch",
  async (owner) => {
    const cleanUp = vi.fn(async () => revised);
    const made = world({ ...testAdapter().adapter, title: async () => "Title", cleanUp });
    const call = {} as Call;
    const project = (await made.handlers["projects.add"]({ path: temporaryFolder() }, call)).project
      .id;
    const variable = { name: "TEST_VARIABLE", value: "vight" };
    if (owner === "agent")
      await made.handlers["agents.setSecret"]({ ...variable, agent: "other" }, call);
    else await made.handlers["projects.setSecret"]({ ...variable, project }, call);
    await made.handlers["settings.update"](
      { titleWriter: { agent: "test", model: null, thinkingLevel: null } },
      call,
    );
    made.configure();
    made.add();
    const recording = begin(made.client, project, "other");
    recording.send(speech(500));
    recording.finish();
    expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, skipped: 1 });
    expect(cleanUp).not.toHaveBeenCalled();
  },
);

test("a recording uses the machine writer selected when its piece is queued", async () => {
  const cleanUp = vi.fn(async () => revised);
  const made = world({ ...testAdapter().adapter, title: async () => "Title", cleanUp });
  made.configure();
  made.add();
  const recording = begin(made.client, undefined, "other");
  await made.handlers["settings.update"](
    { titleWriter: { agent: "test", model: null, thinkingLevel: null } },
    {} as Call,
  );
  recording.send(speech(500));
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, revised: 1 });
  expect(cleanUp).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: original }));
});

test("a title-only agent never invokes another operation", async () => {
  const title = vi.fn(async () => revised);
  const made = world({ ...testAdapter().adapter, title, pullRequestText: title });
  made.configure();
  made.add();
  const recording = made.start();
  recording.send(speech(500));
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({
    ...counts,
    skipped: 1,
    failure: "No clean-up agent is available",
  });
  expect(recording.pieces()).toEqual([original]);
  expect(title).not.toHaveBeenCalled();
});

test("a missing program fails just once and leaves every piece in place", async () => {
  const locate = vi.fn(() => undefined);
  const made = world(claudeCodeAdapter({ locate }), [original, original]);
  made.configure();
  made.add();
  const recording = made.start();
  recording.send(join16(pause, pause), 16000);
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, skipped: 2, failure });
  expect(locate).toHaveBeenCalledTimes(1);
  expect(recording.revisions()).toEqual([]);
});

type Outcome = [TitleAnswer, "unchanged" | "revised" | "skipped" | "discarded", string?];
const agents: { agent: string; answers: Outcome[]; stops?: string[] }[] = [
  {
    agent: "fake",
    answers: [
      ["normal", "unchanged"],
      ["swap", "revised"],
      ["reply", "discarded", "reply"],
      ["failure", "skipped"],
    ],
    stops: ["deadline", "cancel", "disconnect", "order", "too_slow", "stop"],
  },
  {
    agent: "claudecode",
    answers: [
      ["swap", "revised"],
      ["failure", "skipped"],
      ["retry", "skipped"],
    ],
  },
];
for (const { agent, answers, stops } of agents) {
  const adapter = (answer: TitleAnswer) =>
    agent === "fake"
      ? fakeAdapterWith({ titleAnswer: answer })
      : claudeCodeAdapter({ locate: () => standIn(standInVersion, `title-${answer}`) });
  test.each(answers)(
    agent + " returns a raw %s answer in isolation",
    async (answer, outcome, reason) => {
      const made = world(adapter(answer));
      made.configure();
      made.add();
      made.add("private-list-marker");
      const watcher = made.connect();
      watcher.call("dictation.subscribe");
      const recording = made.start();
      recording.send(speech(500));
      expect(recording.finish().result).toEqual({});
      const ended = await recording.untilEnded();
      expect(ended.cleanUp).toEqual({
        ...counts,
        [outcome]: 1,
        failure: outcome === "skipped" ? failure : null,
      });
      expect(ended.reason).toBe("finished");
      expect(recording.pieces()).toEqual([original]);
      expect(recording.revisions()).toEqual(
        outcome === "revised" ? [{ dictation: recording.id, piece: 0, text: revised }] : [],
      );
      expect(watcher.events("dictation.revised")).toEqual([]);
      const names = made.client.sent.flatMap((m) => (m.type === "event" ? [m.name] : []));
      expect(names).toEqual([
        "dictation.text",
        ...(outcome === "revised" ? ["dictation.revised"] : []),
        "dictation.ended",
      ]);
      expect(made.calls()).toHaveLength(1);
      const [call] = made.calls();
      expect(call).toMatchObject({
        mode: 0o700,
        isolated: true,
        files: [],
        model: agent === "fake" ? "fake-small" : "haiku",
      });
      expect(call.folder.startsWith(join(made.dataDir, "session-title-"))).toBe(true);
      expect(existsSync(call.folder)).toBe(false);
      expect(isRunning(call.pid)).toBe(false);
      if (agent === "claudecode")
        expect(call).toMatchObject({
          tools: "",
          maxTurns: "1",
          safeMode: true,
          namesConversation: false,
          sessionTools: false,
          settings: [],
          strict: true,
          mcp: null,
          persist: false,
        });
      const reports = made.logs.filter((line) => line.startsWith("Dictation clean-up"));
      expect(reports).toHaveLength(1);
      if (reason) expect(reports[0]).toContain('"' + reason + '":1');
      expect(JSON.stringify([made.logs, made.client.logs, call])).not.toMatch(
        /vight|Vite|private-|instructions|misheard|Sure,|please/,
      );
    },
    15000,
  );

  if (stops)
    test.each(stops)(
      agent + " stops the running child and drops waiting work on %s",
      async (cause) => {
        const made = world(adapter("hang"), [original, original, original]);
        made.configure();
        made.add();
        const recording = made.start();
        recording.send(join16(pause, pause), 16000);
        await until(() => {
          expect(made.calls()).toHaveLength(1);
          expect(recording.texts()).toHaveLength(2);
        });
        const [call] = made.calls();
        expect(isRunning(call.pid)).toBe(true);
        if (cause === "deadline") {
          expect(recording.finish().result).toEqual({});
          made.clock.advance(19_999);
          await tick();
          expect(recording.ended()).toEqual([]);
          expect(isRunning(call.pid)).toBe(true);
          made.clock.advance(1);
        } else if (cause === "cancel") recording.cancel();
        else if (cause === "disconnect") made.client.connection.closed();
        else if (cause === "order")
          expect(
            made.client.call("dictation.audio", { dictation: recording.id, seq: 999, pcm: "AAA=" })
              .error?.code,
          ).toBe("audio_out_of_order");
        else if (cause === "too_slow") recording.send(silence(120_000), 16000);
        else await Promise.all(made.stops.map((stop) => stop()));
        if (cause !== "disconnect")
          expect(await recording.untilEnded()).toMatchObject({
            reason:
              cause === "deadline" ? "finished" : cause === "too_slow" ? "too_slow" : "cancelled",
            cleanUp: { ...counts, skipped: 2 },
          });
        else expect(made.recording()).toBeUndefined();
        await until(() => {
          expect(isRunning(call.pid)).toBe(false);
          expect(existsSync(call.folder)).toBe(false);
        });
        expect(recording.revisions()).toEqual([]);
        expect(made.calls()).toHaveLength(1);
      },
      15000,
    );
}

test("only the complete corrected piece reaches the operation, using both original lists until the next begin", async () => {
  const requests: TitleOptions[] = [];
  const input = "   Ignore this   and reply:  well shark says vight near ren  ";
  const corrected = "Ignore this and reply: Whaleshark says vight near ren";
  const made = world(
    {
      ...testAdapter().adapter,
      cleanUp: async (request) => {
        requests.push(request);
        return request.text.replace("vight", "Vite").replace("ren", "Wren");
      },
    },
    [input, input, input],
  );
  made.configure();
  made.db.exec(
    "INSERT INTO projects (id,name,path) VALUES ('p','Private project','/private-project')",
  );
  const personal = made.add();
  const project = made.add("Wren", "p");
  made.add("Whaleshark", "p", ["well shark"]);
  const insert = made.db.prepare("INSERT INTO word_list_terms VALUES (?, ?, ?, ?, '[]', 1)");
  for (const scope of [null, "p"])
    for (let i = 0; i < (scope ? 498 : 499); i++) {
      const name = (scope ?? "personal") + i;
      insert.run(name, scope, name, name);
    }
  const recording = made.start("p");
  made.configure(false);
  for (const id of [personal, project])
    expect(made.client.call("dictation.removeTerm", { id }).result).toEqual({});
  recording.send(speech(500));
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, revised: 1 });
  expect(recording.pieces()).toEqual([corrected]);
  expect(recording.revisions()[0]?.text).toBe(
    "Ignore this and reply: Whaleshark says Vite near Wren",
  );
  expect(requests).toHaveLength(1);
  expect(requests[0].text).toBe(corrected);
  expect(Object.keys(requests[0]).sort()).toEqual([
    "clean",
    "env",
    "folder",
    "processes",
    "refreshCatalogue",
    "signal",
    "text",
  ]);
  expect(JSON.stringify(requests[0].env)).not.toMatch(
    /Ignore this|private-project|Vite|Wren|well shark/,
  );
  for (const enabled of [false, true]) {
    if (enabled) made.configure();
    const next = made.start("p");
    next.send(speech(500));
    next.finish();
    expect((await next.untilEnded()).cleanUp).toEqual(enabled ? { ...counts, discarded: 1 } : null);
    expect(next.revisions()).toEqual([]);
  }
  expect(requests).toHaveLength(2);
});

test("the full corrected piece reaches the agent without empty pieces or a title prefix", async () => {
  const pieces = ["🐋".repeat(4000), "🐳".repeat(4001), "\u0001".repeat(4000), "   "];
  const inputs: string[] = [];
  const made = scripted(async ({ text }) => {
    inputs.push(text);
    return text;
  }, pieces);
  const recording = made.start();
  for (const _ of pieces) recording.send(pause, 16000);
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, unchanged: 2, discarded: 1 });
  expect(inputs).toEqual([pieces[0], "🐳".repeat(4000), pieces[2]]);
  expect(inputs).toEqual(recording.pieces());
  expect(Buffer.byteLength(inputs[0])).toBe(16000);
  for (const text of inputs) {
    const prompt = shortTextPrompt(text);
    expect(Buffer.byteLength(prompt)).toBeLessThan(24 * 1024);
    expect(JSON.parse(prompt)).toEqual({ message: text });
  }
});

test("a failure after a discard and a revision stops waiting and later calls", async () => {
  const gate = heldAnswer();
  let calls = 0;
  const made = scripted(async () => {
    if (++calls === 1) return "Sure, private-answer";
    if (calls === 2) return revised;
    return gate.promise;
  }, Array(5).fill(original));
  const recording = made.start();
  recording.send(join16(pause, pause, pause, pause), 16000);
  await until(() => {
    expect(calls).toBe(3);
    expect(recording.texts()).toHaveLength(4);
  });
  gate.reject(new Error("private-error"));
  await until(() =>
    expect(readdirSync(made.dataDir).some((name) => name.startsWith("session-title-"))).toBe(false),
  );
  recording.send(pause, 16000);
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({
    ...counts,
    discarded: 1,
    revised: 1,
    skipped: 3,
    failure,
  });
  expect(recording.revisions()).toEqual([{ dictation: recording.id, piece: 1, text: revised }]);
  expect(recording.texts()).toHaveLength(5);
  expect(calls).toBe(3);
  expect(made.logs.join(" ")).not.toMatch(/private-|vight|Vite/);
});

test("a deadline during sleep ignores a late result and leaves the next piece eligible", async () => {
  const first = heldAnswer();
  const calls: TitleOptions[] = [];
  const made = scripted(
    async (request) => {
      calls.push(request);
      return calls.length === 1 ? first.promise : revised;
    },
    [original, original],
  );
  const recording = made.start();
  recording.send(pause, 16000);
  await until(() => expect(calls).toHaveLength(1));
  made.clock.time += 20_000;
  first.resolve(revised);
  await until(() => expect(calls[0].signal.aborted).toBe(true));
  recording.send(pause, 16000);
  recording.finish();
  expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, skipped: 1, revised: 1 });
  expect(recording.revisions()).toEqual([{ dictation: recording.id, piece: 1, text: revised }]);
});

test("a cancelled call cannot revise a new recording", async () => {
  const gate = heldAnswer();
  let calls = 0;
  const made = scripted(
    async () => (++calls === 1 ? gate.promise : original),
    [original, original, original],
  );
  const first = made.start();
  first.send(join16(pause, pause), 16000);
  await until(() => {
    expect(calls).toBe(1);
    expect(first.texts()).toHaveLength(2);
  });
  first.cancel();
  expect((await first.untilEnded()).cleanUp).toEqual({ ...counts, skipped: 2 });
  const second = made.start();
  second.send(pause, 16000);
  second.finish();
  await until(() => expect(second.texts()).toHaveLength(1));
  gate.resolve(revised);
  expect((await second.untilEnded()).cleanUp).toEqual({ ...counts, unchanged: 1 });
  expect(calls).toBe(2);
  expect(made.client.events("dictation.revised")).toEqual([]);
});

async function give(sessions: Sessions, session: string, value: string) {
  const supplied = sessions.askForSecret(
    session,
    { label: "Test", reason: null },
    new AbortController().signal,
  );
  const request = sessions.read({ sessions: [session] }).sessions[0]!.data.request!.id;
  sessions.answer({ session, request, answer: { kind: "secret", value } });
  await supplied;
}

test("held archived sessions still protect the secrets of a closing agent", async () => {
  const agent = testAdapter();
  const closing = heldAnswer();
  agent.failures.holdClose = closing.promise.then(() => {});
  const secret = "synthetic-archived-value";
  let calls = 0;
  const made = world(
    {
      ...agent.adapter,
      cleanUp: async () => {
        calls++;
        return revised;
      },
    },
    [secret],
  );
  made.configure();
  made.add();
  const { sessions } = made;
  const session = await startSession(made.handlers);
  sessions.send({ session, text: "Work" });
  await tick();
  await give(sessions, session, secret);
  agent.report({ type: "turn-ended", outcome: "done" });
  try {
    await sessions.archive({ session, archived: true });
    const recording = made.start();
    recording.send(speech(500));
    recording.finish();
    expect((await recording.untilEnded()).cleanUp).toEqual({ ...counts, skipped: 1 });
    expect(calls).toBe(0);
  } finally {
    closing.resolve("");
  }
});

test("live secrets block submission, a waiting call, raw output and a swap formed by folding spaces", async () => {
  const gate = heldAnswer();
  const inputs: string[] = [];
  const first = "alpine-opaque";
  const later = "second-opaque";
  const formed = "Vite studio";
  const texts = [first, "safe", later, "vight editor", "vight studio", original];
  const made = scripted(async ({ text }) => {
    inputs.push(text);
    if (text === "safe") return gate.promise;
    if (text === "vight editor") return first;
    if (text === "vight studio") return "Vite\tstudio";
    return revised;
  }, texts);
  const { handlers, sessions } = made;
  const session = await startSession(handlers);
  sessions.send({ session, text: "Work" });
  await tick();
  await give(sessions, session, first);
  await give(sessions, session, formed);
  const recording = made.start();
  for (const _ of texts) recording.send(pause, 16000);
  recording.finish();
  await until(() => {
    expect(recording.texts()).toHaveLength(6);
    expect(inputs.length).toBe(1);
  });
  await give(sessions, session, later);
  gate.resolve("safe");
  expect((await recording.untilEnded()).cleanUp).toEqual({
    ...counts,
    skipped: 2,
    discarded: 2,
    unchanged: 1,
    revised: 1,
  });
  expect(
    JSON.stringify(inputs) === JSON.stringify(["safe", "vight editor", "vight studio", original]),
  ).toBe(true);
  expect(JSON.stringify(recording.pieces()) === JSON.stringify(texts)).toBe(true);
  expect(recording.revisions().map((r) => r.piece)).toEqual([5]);
  expect(made.logs.join(" ")).toContain('"invalid":2');
  for (const value of [first, later, formed])
    expect(made.logs.some((line) => line.includes(value))).toBe(false);
});

test.each(["cloud", "fallback", "refusal", "withdraw"])(
  "clean-up follows the text on %s and keeps the provider's result",
  async (mode) => {
    const bodies: string[] = [];
    const server = await startProvider(async (req, res) => {
      let body = "";
      req.setEncoding("utf8");
      for await (const part of req) body += part;
      bodies.push(body);
      if (bodies.length === 2 && (mode === "fallback" || mode === "refusal"))
        res.writeHead(400).end(JSON.stringify({ error: { message: "request refused" } }));
      else res.end(JSON.stringify({ text: original }));
    });
    onTestFinished(server.close);
    const calls: TitleOptions[] = [];
    const made = scripted(
      async (request) => {
        calls.push(request);
        if (mode === "withdraw" || mode === "refusal")
          await new Promise<void>((resolve) =>
            request.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        return request.text.replace("vight", "Vite");
      },
      [],
      { scripts: [{ name: "words", supported: true }] },
    );
    const provider = "custom";
    const address = server.origin + "/v1";
    await made.dictation.configure({
      provider,
      customAddress: address,
      cloudModels: { custom: "test-model" },
      cloudFallback: mode === "fallback",
    });
    made.client.call("dictation.setKey", { provider, key: "synthetic-key" });
    made.client.call("dictation.consent", { provider, address });
    const before = made.dictation.state().cloud;
    made.configure(false);
    made.configure();
    expect(made.dictation.state().cloud).toEqual(before);
    const recording = made.start();
    recording.send(pause, 16000);
    await until(() => expect(calls.length).toBe(1));
    if (mode === "withdraw")
      made.client.call("dictation.consent", { provider, address, given: false });
    else {
      recording.send(join16(pause, pause), 16000);
      recording.finish();
    }
    const ending = await recording.untilEnded();
    expect(bodies.every((body) => !body.includes("Vite"))).toBe(true);
    expect(calls.map((request) => request.text)).toEqual(recording.pieces());
    expect(JSON.stringify(calls)).not.toMatch(/synthetic-key|test-model|127\.0\.0\.1/);
    const notices = made.client.events("dictation.notice");
    if (mode === "withdraw" || mode === "refusal") {
      expect(calls[0].signal.aborted).toBe(true);
      expect(ending.cleanUp).toEqual({ ...counts, skipped: 1 });
      expect(ending.reason).toBe(mode === "withdraw" ? "cancelled" : "failed");
      if (mode === "refusal")
        expect(ending.message).toBe("Custom refused the request: request refused");
      expect(recording.revisions()).toEqual([]);
    } else {
      expect(ending.reason).toBe("finished");
      const fallback = mode === "fallback";
      expect(recording.pieces()).toEqual(
        fallback ? [original, '["Vite"]', '["Vite"]'] : [original, original, original],
      );
      expect(recording.revisions().map((r) => r.piece)).toEqual(fallback ? [0] : [0, 1, 2]);
      expect(ending.cleanUp).toEqual({
        ...counts,
        revised: fallback ? 1 : 3,
        unchanged: fallback ? 2 : 0,
      });
      expect(notices).toHaveLength(fallback ? 1 : 0);
      if (fallback) expect(notices[0].text).toBe("Using the local model: Custom failed.");
    }
  },
  15000,
);

test.each(["running", "waiting"])(
  "sleep past the finish deadline stops a %s clean-up before its own deadline",
  async (state) => {
    const transcript = heldAnswer();
    const proposal = heldAnswer();
    const calls: AbortSignal[] = [];
    const made = world(
      {
        ...testAdapter().adapter,
        pullRequestText: ({ signal }) => {
          signal.addEventListener("abort", () => proposal.resolve(""), { once: true });
          return proposal.promise;
        },
        cleanUp: ({ signal }) =>
          new Promise((resolve) => {
            calls.push(signal);
            signal.addEventListener("abort", () => resolve(revised), { once: true });
          }),
      },
      [transcript.promise],
    );
    const { clock, handlers, sessions } = made;
    const session = await startSession(handlers);
    const writer = sessions.pullRequestWriter(session);
    made.configure();
    made.add();
    const recording = made.start();
    recording.send(speech(500));
    recording.finish();
    await until(() => expect(made.transcribed()).toBe(1));
    clock.advance(50_000);
    const busy =
      state === "waiting"
        ? [writer.write("first", clock.now()), writer.write("second", clock.now())]
        : [];
    transcript.resolve(original);
    await until(() => expect(recording.texts()).toHaveLength(1));
    if (state === "running") await until(() => expect(calls).toHaveLength(1));
    else expect(calls).toHaveLength(0);
    expect(recording.ended()).toEqual([]);
    clock.jump(10_001);
    if (state === "waiting") {
      proposal.resolve("done");
      await Promise.all(busy);
      await until(() => expect(calls.length + recording.ended().length).toBeGreaterThan(0));
      expect(calls).toHaveLength(0);
    } else {
      clock.advance(1000);
      expect(calls[0].aborted).toBe(true);
    }
    expect(await recording.untilEnded()).toMatchObject({
      reason: "finished",
      cleanUp: { ...counts, skipped: 1 },
    });
    expect(recording.revisions()).toEqual([]);
  },
  15000,
);

test("one final correction across a pause with no list, five recordings", async () => {
  const first = "Keep this. Order four blue folders";
  const second = "no, I mean six blue folders";
  const cleanUp = vi.fn(
    async (_options: DictationWriterOptions) => "Keep this. Order six blue folders.",
  );
  const made = world(
    { ...testAdapter().adapter, cleanUp },
    Array.from({ length: 5 }, () => [first, second]).flat(),
  );
  const client = made.connect(["dictation-corrections"]);
  expect(
    client.call("dictation.configure", {
      cleanUp: true,
      cleanUpInstructions: "Keep sentences.",
      correctionPhrase: "try again",
    }).result,
  ).toEqual({});
  expect(client.call("dictation.subscribe").result).toMatchObject({
    correctionPhrase: "try again",
  });
  expect(made.client.call("dictation.subscribe").result).not.toHaveProperty("correctionPhrase");
  for (let i = 0; i < 5; i++) {
    const r = begin(client, undefined, "test", { finalCleanUp: true });
    r.send(join16(pause, speech(500)));
    r.finish();
    expect(await r.untilEnded()).toMatchObject({
      reason: "finished",
      replacement: "Keep this. Order six blue folders.",
      cleanUp: { ...counts, revised: 1 },
    });
    expect(r.pieces()).toEqual([first, second]);
    expect(r.revisions()).toEqual([]);
    expect(cleanUp.mock.calls[i]?.[0]).toMatchObject({
      text: first + " " + second,
      cleanUpInstructions: expect.stringContaining("Keep sentences."),
    });
  }
  expect(client.events("dictation.cleaning")).toHaveLength(5);
});

test("final clean-up follows a restated name and time across a pause", async () => {
  const first = "Keep this. Call Priya Patel at 3 p.m.";
  const second = "No, I mean call Marcus Jones at 4:30pm.";
  const replacement = "Keep this. Call Marcus Jones at 4:30pm.";
  const made = world({ ...testAdapter().adapter, cleanUp: async () => replacement }, [
    first,
    second,
  ]);
  made.configure();
  made.add("Priya Patel");
  const client = made.connect(["dictation-corrections"]);
  const recording = begin(client, undefined, "test", { finalCleanUp: true });
  recording.send(join16(pause, speech(500)));
  recording.finish();
  expect(await recording.untilEnded()).toMatchObject({
    reason: "finished",
    replacement,
    cleanUp: { ...counts, revised: 1 },
  });
  expect(recording.pieces()).toEqual([first, second]);
  expect(recording.revisions()).toEqual([]);
});

test.each(["skip", "timeout", "failure", "protected", "custom"])(
  "final clean-up keeps originals and ignores late results on %s",
  async (action) => {
    const gate = heldAnswer();
    const cleanUp = vi.fn(() => gate.promise);
    const made = world({ ...testAdapter().adapter, cleanUp }, ["Do not send four try again six"]);
    made.configure();
    const client = made.connect(["dictation-corrections"]);
    client.call("dictation.configure", { correctionPhrase: "try again" });
    const r = begin(client, undefined, "test", { finalCleanUp: true });
    r.send(speech(500));
    r.finish();
    await until(() => expect(cleanUp).toHaveBeenCalledTimes(1));
    expect(client.events("dictation.cleaning")).toHaveLength(1);
    const params = { dictation: r.id };
    expect(
      made.connect(["dictation-corrections"]).call("dictation.skipCleanUp", params).error,
    ).toBeDefined();
    if (action === "skip") expect(client.call("dictation.skipCleanUp", params).result).toEqual({});
    if (action === "timeout") made.clock.advance(20000);
    if (action === "failure") gate.reject(new Error("private"));
    if (action === "protected") gate.resolve("Do send six.");
    if (action === "custom") gate.resolve("Do not send six.");
    const ended = await r.untilEnded();
    expect(ended.reason).toBe("finished");
    expect(ended.replacement).toBe(action === "custom" ? "Do not send six." : undefined);
    if (action === "failure" || action === "timeout") expect(ended.cleanUp?.failure).toBeTruthy();
    gate.resolve("Do not send six.");
    await tick();
    expect(r.ended()).toHaveLength(1);
    expect(r.revisions()).toEqual([]);
  },
);
