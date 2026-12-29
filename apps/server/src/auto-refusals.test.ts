import { randomUUID } from "node:crypto";
import type { Answer, KnownItem, Notification, PermissionMode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { refusalMessage } from "./auto-refusals.ts";
import { observeNotifications } from "./notifications/notifications.ts";
import { scheduleDelivery } from "./schedules/delivery.ts";
import { idleCloseMs, sender } from "./sessions.ts";
import {
  commandApproval,
  commandTool,
  message,
  projectId,
  refusalOf,
  runningCommand,
  setup as setupSessions,
  tick,
} from "./sessions-test-support.ts";

const secretValue = "hunter2-hunter2";
const push = "git push --force origin main";
const allowed =
  "I allow the step that was just refused, exactly as you tried it. Try it again, and do nothing beyond it.";
const leftOut =
  "Do not do the step that was just refused. Go on without it, or find another way that does not need it.";

const failures: unknown[][] = [];
afterEach(() => {
  expect(failures.splice(0).flat()).toEqual([]);
});

const step = (command: string) => ({ ...runningCommand, tool: { ...commandTool, command } });
const edit = {
  kind: "tool",
  tool: {
    kind: "edit",
    changes: [
      { path: "src/keys.ts", change: "modified", binary: false, hunks: [], linesOmitted: 0 },
    ],
    changesOmitted: 0,
  },
  status: "running",
  duration: null,
};
const search = {
  kind: "tool",
  tool: { kind: "read", path: "README.md", lines: null },
  status: "done",
  duration: null,
};
const done: AdapterEvent = { type: "turn-ended", outcome: "done" };
const says: AdapterEvent = {
  type: "item-added",
  key: "words",
  content: message("I could not push.", false),
};

const added = (key: string, content: Record<string, unknown>): AdapterEvent => ({
  type: "item-added",
  key,
  content,
});
const refused = (content: Record<string, unknown> = step(push), key = "refused") =>
  [
    added(key, content),
    {
      type: "item-changed",
      key,
      content: { ...content, status: "declined" },
      refusedByAgent: true,
    },
  ] satisfies AdapterEvent[];

function setup(options: Parameters<typeof setupSessions>[0] = {}) {
  const h = setupSessions({
    defaultMode: "auto",
    variables: () => ({ env: { KEY: secretValue }, secrets: [secretValue] }),
    ...options,
  });
  failures.push(h.failed);
  const sent: Notification[] = [];
  observeNotifications(
    h.directory,
    h.clock,
    { send: (notification) => sent.push(notification) },
    () => {},
  );
  const report = (...events: AdapterEvent[]) => {
    for (const event of events) h.report(event);
  };
  const requests = (id: string) =>
    h
      .items(id)
      .filter(
        (item): item is Extract<KnownItem, { kind: "request" }> =>
          item.kind === "request" && item.details.kind === "question",
      );
  const asked = async (content?: Record<string, unknown>) => {
    const id = await h.running();
    report(...refused(content), says, done);
    expect(h.state(id)).toBe("needs-you");
    return id;
  };
  const answer = (session: string, given: Extract<Answer, { kind: "question" }>["answers"]) =>
    h.sessions.answer({
      session,
      request: requests(session).at(-1)!.request,
      answer: { kind: "question", answers: given },
    });
  const data = (id: string) => h.directory.get("session", id)!.data;
  const messages = (id: string) =>
    h.items(id).flatMap((item) => (item.kind === "user" ? [item.text] : []));
  return { ...h, sent, report, requests, asked, answer, data, messages };
}

const chosen = (label: string, written: string | null = null) => [{ chosen: [label], written }];
const causes = (sent: Notification[]) => sent.map(({ cause }) => cause);

describe("the question", () => {
  test("follows the turn in one step, with the words of the refused command and one notification", async () => {
    const h = setup();
    const id = await h.running();
    const states: string[] = [];
    h.directory.observeSessions({
      log: () => {},
      removed: () => {},
      changed: (_, current) => states.push(current.data.state),
    });
    h.report(...refused(), says, done);
    expect([...new Set(states)]).toEqual(["needs-you"]);
    const items = h.items(id);
    expect(items.at(-1)).toMatchObject({
      kind: "request",
      outcome: "open",
      background: true,
      details: {
        kind: "question",
        questions: [
          {
            header: "Auto",
            text: `Auto did not allow this step: Running ${push}. What should the agent do now?`,
            options: [
              {
                label: "Let it do this",
                description:
                  "The agent hears that you allow exactly this step. Auto checks it again and can still refuse.",
              },
              {
                label: "Go on without it",
                description: "The agent finds another way or leaves this step out.",
              },
            ],
            multiple: false,
            written: true,
          },
        ],
      },
    });
    expect(items.at(-2)).toMatchObject({ kind: "agent" });
    expect(h.data(id)).toMatchObject({
      state: "needs-you",
      unread: true,
      lastActivity: h.clock.now(),
      request: { kind: "question", id: h.requests(id)[0]!.request },
    });
    expect(causes(h.sent)).toEqual(["needs-you"]);
  });

  test("names an edit by its file, and hides a secret in a command", async () => {
    const h = setup();
    const textOf = (id: string) => {
      const [request] = h.requests(id);
      return request?.details.kind === "question" ? request.details.questions[0]!.text : "";
    };
    expect(textOf(await h.asked(edit))).toContain("this step: Editing keys.ts. What");
    const id = await h.asked(step(`curl -H ${secretValue} example.com`));
    expect(textOf(id)).toContain("Running curl -H [secret] example.com. What");
    expect(JSON.stringify([h.items(id), h.data(id)])).not.toContain(secretValue);
  });

  test("comes after a search, and after the end of a step that began before the refusal", async () => {
    const h = setup();
    const id = await h.running();
    h.report(added("before", step("pnpm test")), ...refused(), added("look", search), {
      type: "item-changed",
      key: "before",
      content: { ...step("pnpm test"), status: "done" },
    });
    h.report(done);
    expect(h.state(id)).toBe("needs-you");
  });

  test.each<[string, (h: ReturnType<typeof setup>, id: string) => void]>([
    ["a new command", (h) => h.report(added("other", step("git push")))],
    [
      "a request of the agent",
      (h, id) => {
        h.report({ type: "request", key: "r", details: commandApproval });
        h.sessions.answer({
          session: id,
          request: h.data(id).request!.id,
          answer: { kind: "approval", choice: "yes" },
        });
      },
    ],
    [
      "a message that the agent takes",
      (h, id) => {
        h.sessions.send({ session: id, text: "Never mind", delivery: "steer" });
        const { key } = h.last().steers.at(-1)!;
        h.report({ type: "message-taken", key });
      },
    ],
  ])("does not come after %s", async (_, goesOn) => {
    const h = setup();
    const id = await h.running();
    h.report(...refused());
    goesOn(h, id);
    h.report(done);
    expect(h.state(id)).toBe("done");
    expect(h.requests(id)).toEqual([]);
  });

  test.each<[string, AdapterEvent, string]>([
    ["stopped", { type: "turn-ended", outcome: "interrupted" }, "stopped"],
    ["failed", { type: "turn-ended", outcome: "failed", error: "No" }, "error"],
  ])("does not come after a turn that %s", async (_, end, state) => {
    const h = setup();
    const id = await h.running();
    h.report(...refused(), end);
    expect(h.state(id)).toBe(state);
    expect(h.requests(id)).toEqual([]);
  });

  test.each<PermissionMode>(["ask", "accept-edits", "full-access"])(
    "does not come in the mode %s",
    async (mode) => {
      const h = setup({ defaultMode: mode });
      const id = await h.running();
      h.report(...refused(), done);
      expect(h.state(id)).toBe("done");
    },
  );

  test("does not come while a message waits, or work runs in the background", async () => {
    const h = setup();
    const queued = await h.running();
    h.sessions.send({ session: queued, text: "Next", delivery: "queue" });
    h.report(...refused(), done);
    expect(h.requests(queued)).toEqual([]);

    const works = await h.running();
    h.report(...refused(), {
      type: "background",
      works: [{ key: "w", kind: "command", text: "sleep 1", since: h.clock.now() }],
    });
    h.report(done);
    expect(h.state(works)).toBe("done");

    const waits = await h.running();
    h.db
      .prepare(
        "INSERT INTO terminal_jobs (id, session, name, created, had_secret, suppressed) VALUES (?, ?, 'build', 1, 0, 0)",
      )
      .run(randomUUID(), waits);
    h.report(...refused(), done);
    expect(h.state(waits)).toBe("done");
  });

  test("does not come in a session with a parent or of a project, but in one that an agent started", async () => {
    const h = setup();
    const parent = await h.running();
    const signal = new AbortController().signal;
    const start = async (from: object) => {
      const { id } = h.sessions.start({
        project: projectId,
        agent: "test",
        [sender]: { session: parent, signal, ...from },
      } as Parameters<typeof h.sessions.start>[0]).session;
      h.sessions.send({ session: id, text: "go" });
      await tick();
      h.report(...refused(), done);
      return id;
    };
    expect(h.state(await start({ childStart: { parent } }))).toBe("done");
    const started = await start({});
    expect(h.data(started)).toMatchObject({ startedBy: parent, state: "needs-you" });

    const inProject = setup({ mission: () => ({ id: "m", part: null }) as never });
    const thread = await inProject.running();
    inProject.report(...refused(), done);
    expect(inProject.state(thread)).toBe("done");
  });
});

describe("the answer", () => {
  test.each([
    ["Let it do this", null, `${allowed}\n\n\`\`\`\n${push}\n\`\`\``],
    ["Go on without it", null, leftOut],
    ["Go on without it", "Open a pull request", `${leftOut}\n\nOpen a pull request`],
  ])("%s with %s goes to the agent as a message", async (label, written, text) => {
    const h = setup();
    const id = await h.asked();
    h.answer(id, chosen(label, written));
    expect(h.data(id)).toMatchObject({ state: "working", request: null, unread: false });
    expect(h.requests(id)[0]).toMatchObject({ outcome: "answered" });
    expect(h.messages(id)).toEqual(["go", text]);
    await tick();
    expect(h.last().turns.at(-1)).toBe(text);
    expect(h.data(id).mode).toBe("auto");
    h.report(done);
    expect(h.state(id)).toBe("done");
  });

  test("own words go alone", async () => {
    const h = setup();
    const id = await h.asked();
    h.answer(id, [{ chosen: [], written: "Ask Kim first" }]);
    expect(h.messages(id).at(-1)).toBe("Ask Kim first");
  });

  test("a command is not repeated when it is long or holds a secret", async () => {
    const h = setup();
    for (const command of [`echo ${"x".repeat(2000)}`, `curl ${secretValue}`]) {
      const id = await h.asked(step(command));
      h.answer(id, chosen("Let it do this"));
      expect(h.messages(id).at(-1)).toBe(allowed);
      h.report(done);
    }
  });

  test("a command with a code fence stands in a longer one", () => {
    const content = { ...step("echo '```'"), status: "declined" } as never;
    const [answer] = chosen("Let it do this");
    expect(refusalMessage({ refused: content }, answer!, (text) => text)).toBe(
      `${allowed}\n\n\`\`\`\`\necho '\`\`\`'\n\`\`\`\``,
    );
  });

  test("dismissing sends nothing, and neither it nor an answer says that the session finished", async () => {
    const h = setup();
    const id = await h.asked();
    h.answer(id, null);
    await tick();
    expect(h.data(id)).toMatchObject({ state: "done", request: null, unread: false });
    expect(h.requests(id)[0]).toMatchObject({ outcome: "dismissed" });
    expect(h.messages(id)).toEqual(["go"]);
    h.answer(await h.asked(), chosen("Go on without it"));
    expect(causes(h.sent)).toEqual(["needs-you", "needs-you"]);
  });

  test("another session cannot give it", async () => {
    const h = setup();
    const other = await h.running();
    const id = await h.asked();
    const params = {
      session: id,
      request: h.requests(id)[0]!.request,
      answer: { kind: "question", answers: chosen("Let it do this") },
      mayAnswer: true,
      [sender]: { session: other, signal: new AbortController().signal },
    } as const;
    expect(refusalOf(() => h.sessions.answer(params as never)).message).toBe(
      "Only a person can answer this question",
    );
    expect(h.state(id)).toBe("needs-you");
  });

  test("that cannot be sent leaves the question open", async () => {
    const h = setup();
    const id = await h.asked();
    const send = vi.spyOn(h.sessions, "send").mockImplementation(() => {
      throw new Error("full");
    });
    expect(() => h.answer(id, chosen("Let it do this"))).toThrow("full");
    send.mockRestore();
    expect(h.state(id)).toBe("needs-you");
    expect(h.requests(id)[0]).toMatchObject({ outcome: "open" });
  });
});

describe("the question stands", () => {
  test.each(["is closed for being idle", "exits"])("after the agent %s", async (how) => {
    const h = setup();
    const id = await h.asked();
    const agent = h.last();
    if (how === "exits") h.report({ type: "exited", code: 1, signal: null });
    else {
      h.clock.advance(idleCloseMs);
      await tick();
      expect(agent.closes).toBe(1);
    }
    expect(h.state(id)).toBe("needs-you");
    h.answer(id, chosen("Go on without it"));
    await tick();
    expect(h.last()).not.toBe(agent);
    expect(h.last().turns).toEqual([leftOut]);
  });

  test("while the agent cannot be changed", async () => {
    const h = setup();
    const id = await h.asked();
    const checks = { get: async () => ({ state: "ready", version: null }) as const };
    await expect(
      h.sessions.switchAgent({ session: id, agent: "test", giveSummary: false }, checks),
    ).rejects.toThrow("Answer the open request before switching.");
    expect(h.sessions.moveLive(id).question).toBe(true);
  });
});

describe("the question closes", () => {
  const closed = (h: ReturnType<typeof setup>, id: string, state: string) => {
    expect(h.data(id)).toMatchObject({ state, request: null });
    expect(h.requests(id)[0]).toMatchObject({ outcome: "cancelled" });
  };
  const scheduled = (into: "queue" | "fresh") => ({
    [scheduleDelivery]: {
      id: randomUUID(),
      signal: new AbortController().signal,
      ...(into === "fresh" && { into }),
      created: () => {},
      accepted: () => {},
    },
  });

  test("with a message, a compaction and a turn that the agent begins itself", async () => {
    const h = setup();
    const id = await h.asked();
    h.sessions.send({ session: id, text: "Something else" });
    closed(h, id, "working");
    h.report(done);
    expect(h.state(id)).toBe("done");

    const compacted = await h.asked();
    h.sessions.compact({ session: compacted });
    closed(h, compacted, "working");

    const own = await h.asked();
    h.report({ type: "turn-started" });
    closed(h, own, "working");
  });

  test.each(["queue", "fresh"] as const)(
    "with an automation that goes into the session by %s",
    async (into) => {
      const h = setup();
      const id = await h.asked();
      h.report({ type: "reference", reference: "conversation" });
      const agent = h.last();
      h.sessions.send({
        session: id,
        text: "Every morning",
        delivery: "queue",
        ...scheduled(into),
      } as never);
      await vi.waitFor(() => closed(h, id, "working"));
      await vi.waitFor(() => expect(h.last().turns.at(-1)).toContain("Every morning"));
      expect(h.last() === agent).toBe(into === "queue");
    },
  );

  test("with a stop and with archiving, without a word that the session finished", async () => {
    const h = setup();
    const stopped = await h.asked();
    await h.sessions.stop({ session: stopped });
    closed(h, stopped, "done");
    const archived = await h.asked();
    await h.sessions.archive({ session: archived, archived: true });
    expect(h.requests(archived)[0]).toMatchObject({ outcome: "cancelled" });
    expect(causes(h.sent)).toEqual(["needs-you", "needs-you"]);
  });

  test("when the conversation goes back to before it, also when that is undone", async () => {
    const h = setup({ copies: true });
    const id = await h.running("first");
    h.report({ type: "reference", reference: "conversation" });
    h.report({ type: "point", point: { after: "one" } }, done);
    h.sessions.send({ session: id, text: "second" });
    await tick();
    h.report({ type: "point", point: { after: "two" } }, ...refused(), done);
    expect(h.state(id)).toBe("needs-you");
    const item = h.items(id).findLast(({ kind }) => kind === "user")!.id;
    await h.sessions.goBack({ session: id, item });
    expect(h.data(id)).toMatchObject({ state: "done", request: null });
    await h.sessions.undoGoBack({ session: id });
    closed(h, id, "done");
  });

  test("at the next start of the server, which leaves the session done and unread", async () => {
    const first = setup();
    const id = await first.asked();
    await first.sessions.close();
    const h = setup({ db: first.db });
    closed(h, id, "done");
    expect(h.data(id).unread).toBe(true);
    expect(h.items(id).filter(({ kind }) => kind === "turn-end")).toEqual([]);
  });

  test("so that a later turn cut off by a restart is told apart from it", async () => {
    const first = setup();
    const id = await first.asked();
    first.sessions.send({ session: id, text: "Go on" });
    await tick();
    first.report({ type: "request", key: "r", details: commandApproval });
    expect(first.state(id)).toBe("needs-you");
    const h = setup({ db: first.db });
    expect(h.state(id)).toBe("stopped");
  });
});
