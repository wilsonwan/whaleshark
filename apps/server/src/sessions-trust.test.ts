import { type KnownItem, type ProjectTrust, trustWhyText } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { idleCloseMs } from "./sessions.ts";
import { setup, projectId, tick, otherProjectId, refusalOf } from "./sessions-test-support.ts";

describe("the trust request", () => {
  type RequestItem = Extract<KnownItem, { kind: "request" }>;

  async function undecided(options: Parameters<typeof setup>[0] = {}) {
    const context = setup({ trust: "ask", ...options });
    const requestItems = (id: string) =>
      context.items(id).filter((item) => item.kind === "request") as RequestItem[];
    const trustOf = () => context.projects.get(projectId)?.trust;
    const storedTrust = () =>
      context.db.prepare("SELECT trust FROM projects WHERE id = ?").get(projectId)?.trust;
    const answer = (session: string, trusted: boolean) => {
      const [item] = requestItems(session).filter((request) => request.outcome === "open");
      return context.sessions.answer({
        session,
        request: item?.request as string,
        answer: { kind: "trust", trusted },
      });
    };
    const sending = async (project = projectId) => {
      const { id } = context.sessions.start({ project, agent: "test" }).session;
      context.sessions.send({ session: id, text: "go" });
      await tick();
      return id;
    };
    return { ...context, requestItems, trustOf, storedTrust, answer, sending };
  }

  test("the first message in an undecided project adds a trust request, before anything is opened", async () => {
    const { sending, requestItems, state, directory, opened, environmentReads, trustOf, logs } =
      await undecided();
    const id = await sending();
    const [item] = requestItems(id);
    expect(item).toMatchObject({
      kind: "request",
      outcome: "open",
      details: { kind: "trust", folder: "/srv/api", why: trustWhyText },
    });
    expect(item).not.toHaveProperty("trusted");
    expect(state(id)).toBe("needs-you");
    expect(directory.get("session", id)?.data.request).toMatchObject({
      id: item?.request,
      kind: "trust",
    });
    expect(opened).toHaveLength(0);
    expect(environmentReads.count).toBe(0);
    expect(trustOf()).toBe("ask");
    expect(logs).toContain(`Opened the trust ${item?.request} in session ${id}`);
  });

  test("a folder with nothing to trust asks nothing, and its trust stays undecided", async () => {
    const looked: string[] = [];
    const { sending, requestItems, trustOf, storedTrust, last, sessions } = await undecided({
      holdsSomethingToTrust: async (folder) => {
        looked.push(folder);
        return false;
      },
    });
    const id = await sending();
    expect(new Set(looked)).toEqual(new Set(["/srv/api"]));
    expect(requestItems(id)).toEqual([]);
    expect(last().turns).toEqual(["go"]);
    expect(last().options.trusted).toBe(true);
    expect([trustOf(), storedTrust()]).toEqual(["ask", "ask"]);
    expect(sessions.isTrusted(projectId, id)).toBe(true);
    expect(await sessions.sideChatSource(id).trusted()).toBe(true);
  });

  test("an agent that runs without what a folder brings along does so while nobody decided", async () => {
    const { sending, last } = await undecided({
      holdsSomethingToTrust: async () => false,
      startsUntrusted: true,
    });
    await sending();
    expect(last().options.trusted).toBe(false);
    expect(last().turns).toEqual(["go"]);
  });

  test("something to trust that appears later closes the agent and asks before the next turn", async () => {
    const folder = { holds: false };
    const { sending, requestItems, answer, sessions, state, opened, last } = await undecided({
      holdsSomethingToTrust: async () => folder.holds,
    });
    const id = await sending();
    last().options.report({ type: "turn-ended", outcome: "done" });
    await tick();
    folder.holds = true;
    expect(await sessions.sideChatSource(id).trusted()).toBe(false);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(state(id)).toBe("needs-you");
    expect(requestItems(id).map((item) => item.outcome)).toEqual(["open"]);
    expect(sessions.isTrusted(projectId, id)).toBe(false);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.turns).toEqual(["go"]);
    answer(id, false);
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options.trusted).toBe(false);
    expect(last().turns).toEqual(["again"]);
  });

  test.each(["before", "during"])(
    "an agent exiting %s the folder check leaves the message for one new agent",
    async (when) => {
      let checking = false;
      let finish!: (holds: boolean) => void;
      const { sending, sessions, report, opened, state } = await undecided({
        holdsSomethingToTrust: async () => {
          if (!checking) return false;
          checking = false;
          return new Promise<boolean>((resolve) => (finish = resolve));
        },
      });
      const id = await sending();
      report({ type: "turn-ended", outcome: "done" });
      checking = when === "during";
      sessions.send({ session: id, text: "again" });
      if (checking) await tick();
      report({ type: "exited", code: 1, signal: null });
      if (when === "during") finish(false);
      await tick();
      expect(state(id)).toBe("working");
      expect(opened.map((agent) => agent.turns)).toEqual([["go"], ["again"]]);
    },
  );

  test("a turn stopped while the folder is looked at opens nothing", async () => {
    let answerLook!: (holds: boolean) => void;
    const { sending, sessions, opened, requestItems, state } = await undecided({
      holdsSomethingToTrust: () => new Promise((resolve) => (answerLook = resolve)),
    });
    const id = await sending();
    const stopped = sessions.stop({ session: id });
    answerLook(false);
    await stopped;
    expect(opened).toHaveLength(0);
    expect(requestItems(id)).toEqual([]);
    expect(state(id)).toBe("stopped");
  });

  test("a project set back to ask while the agent's environment is read is asked again before anything opens", async () => {
    const reset = { armed: true };
    const context = await undecided({
      onEnvironment: () => {
        if (!reset.armed) return;
        reset.armed = false;
        context.projects.setTrust(projectId, "ask");
      },
    });
    const { sending, requestItems, answer, opened, state } = context;
    const id = await sending();
    answer(id, true);
    await tick();
    expect(opened).toHaveLength(0);
    expect(state(id)).toBe("needs-you");
    expect(requestItems(id).map((item) => item.outcome)).toEqual(["answered", "open"]);
    answer(id, false);
    await tick();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.options.trusted).toBe(false);
  });

  test("trusting closes the request as answered, trusts the project, and opens the adapter trusted", async () => {
    const context = await undecided();
    const { sending, requestItems, answer, state, directory, trustOf, storedTrust, last, logs } =
      context;
    const id = await sending();
    const [item] = requestItems(id);
    const changes: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) changes.push(entity.kind);
    });
    expect(answer(id, true)).toEqual({});
    expect(requestItems(id)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(trustOf()).toBe("trusted");
    expect(storedTrust()).toBe("trusted");
    expect(directory.get("project", projectId)?.data.trust).toBe("trusted");
    expect(state(id)).toBe("working");
    expect(directory.get("session", id)?.data.request).toBeNull();
    expect(changes).toEqual(["project", "session"]);
    expect(logs).toContain(`Set the trust of the project ${projectId} to trusted`);
    expect(logs).toContain(`Closed the trust ${item?.request} in session ${id} as answered`);
    await tick();
    expect(last().options.trusted).toBe(true);
    expect(last().options.mode).toBe("full-access");
    expect(last().turns).toEqual(["go"]);
  });

  test("not trusting sets the project untrusted, records the answer, and opens the adapter untrusted", async () => {
    const { sending, requestItems, answer, trustOf, storedTrust, last, directory } =
      await undecided();
    const id = await sending();
    answer(id, false);
    expect(requestItems(id)[0]).toMatchObject({ outcome: "answered", trusted: false });
    expect(trustOf()).toBe("untrusted");
    expect(storedTrust()).toBe("untrusted");
    expect(directory.get("project", projectId)?.data.trust).toBe("untrusted");
    await tick();
    expect(last().options.trusted).toBe(false);
    expect(last().turns).toEqual(["go"]);
  });

  test("a project already trusted or untrusted asks nothing, and opens with that trust", async () => {
    for (const trust of ["trusted", "untrusted"] as const) {
      const { running, requestItems, last, opened } = await undecided({ trust });
      const id = await running();
      expect(requestItems(id)).toEqual([]);
      expect(opened).toHaveLength(1);
      expect(last().options.trusted).toBe(trust === "trusted");
    }
  });

  test("two sessions of one project each ask, and one answer closes both in one transaction", async () => {
    const context = await undecided();
    const { sending, requestItems, answer, state, directory, trustOf, opened, logs } = context;
    const a = await sending();
    const b = await sending();
    const other = await sending(otherProjectId);
    for (const id of [a, b, other]) expect(requestItems(id)).toHaveLength(1);
    expect(opened).toHaveLength(0);
    const changes: string[] = [];
    directory.subscribe(undefined, (change) => {
      for (const entity of change.entities) changes.push(`${entity.kind} ${entity.id}`);
    });
    answer(b, true);
    expect(requestItems(a)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(requestItems(b)[0]).toMatchObject({ outcome: "answered", trusted: true });
    expect(state(a)).toBe("working");
    expect(state(b)).toBe("working");
    expect(trustOf()).toBe("trusted");
    expect(changes).toEqual([`project ${projectId}`, `session ${a}`, `session ${b}`]);
    expect(logs.filter((line) => line.startsWith("Set the trust"))).toEqual([
      `Set the trust of the project ${projectId} to trusted`,
    ]);
    await tick();
    expect(opened.map((record) => [record.options.sessionId, record.options.trusted])).toEqual([
      [a, true],
      [b, true],
    ]);
    expect(opened.every((record) => record.turns.length === 1)).toBe(true);
    expect(requestItems(other)[0]).toMatchObject({ outcome: "open" });
    expect(state(other)).toBe("needs-you");
    expect(context.projects.get(otherProjectId)?.trust).toBe("ask");
  });

  test("an answer that cannot be committed is escalated once and thrown, and no request, session or project changes", async () => {
    const {
      sending,
      requestItems,
      answer,
      state,
      trustOf,
      storedTrust,
      failed,
      db,
      directory,
      opened,
    } = await undecided();
    const a = await sending();
    const b = await sending();
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    const seq = directory.seq;
    expect(() => answer(a, true)).toThrow("refused");
    expect(failed).toHaveLength(1);
    for (const id of [a, b]) {
      expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
      expect(state(id)).toBe("needs-you");
    }
    expect(trustOf()).toBe("ask");
    expect(storedTrust()).toBe("ask");
    expect(directory.seq).toBe(seq);
    db.exec("DROP TRIGGER refuse");
    await tick();
    expect(opened).toHaveLength(0);
  });

  test("a stop cancels the request, leaves the project undecided, opens nothing, and the next message asks again", async () => {
    const {
      sending,
      sessions,
      requestItems,
      state,
      items,
      trustOf,
      opened,
      environmentReads,
      directory,
    } = await undecided();
    const id = await sending();
    await sessions.stop({ session: id });
    expect(requestItems(id)[0]).toMatchObject({ outcome: "cancelled" });
    expect(requestItems(id)[0]).not.toHaveProperty("trusted");
    expect(items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "stopped" });
    expect(state(id)).toBe("stopped");
    expect(directory.get("session", id)?.data.request).toBeNull();
    expect(trustOf()).toBe("ask");
    expect(opened).toHaveLength(0);
    expect(environmentReads.count).toBe(0);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(requestItems(id).map((item) => item.outcome)).toEqual(["cancelled", "open"]);
    expect(state(id)).toBe("needs-you");
    expect(opened).toHaveLength(0);
  });

  test("a request open when the server stops is cancelled at the next start, and the project stays undecided", async () => {
    const first = await undecided();
    const id = await first.sending();
    const [item] = first.requestItems(id);
    await first.sessions.close();
    const next = setup({ db: first.db, clock: first.clock });
    expect(next.state(id)).toBe("stopped");
    const list = next.items(id);
    expect(list.find((entry) => entry.kind === "request")).toMatchObject({ outcome: "cancelled" });
    expect(list.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(next.projects.get(projectId)?.trust).toBe("ask");
    expect(next.logs).toContain(`Closed the trust ${item?.request} in session ${id} as cancelled`);
  });

  test("an approval's answer to the trust request is refused, and the request stays open", async () => {
    const { sending, sessions, requestItems, opened } = await undecided();
    const id = await sending();
    const [item] = requestItems(id);
    expect(
      refusalOf(() =>
        sessions.answer({
          session: id,
          request: item?.request as string,
          answer: { kind: "approval", choice: "yes" },
        }),
      ),
    ).toEqual({
      code: "invalid_params",
      message: "The answer is for an approval, and the request is a trust request",
    });
    expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
    expect(opened).toHaveLength(0);
  });

  test.each([
    ["trust", { kind: "trust", folder: "/srv/api", why: null }],
    ["secret", { kind: "secret", label: "Package registry token", reason: null }],
  ] as const)(
    "a %s request an adapter reports is dropped, the turn fails, and nothing is asked",
    async (kind, details) => {
      const { running, report, dropped, items, state, last } = setup();
      const id = await running();
      report({ type: "request", key: "t", details });
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a ${kind} request, which only the server asks`,
      ]);
      expect(items(id).some((item) => item.kind === "request")).toBe(false);
      expect(items(id).at(-1)).toMatchObject({
        outcome: "failed",
        error: "The agent asked something the server could not show",
      });
      expect(state(id)).toBe("error");
      expect(last().interrupts).toBe(1);
    },
  );

  test("a project's trust set while a request is open leaves it open, and its answer sets the trust again", async () => {
    const { sending, sessions, projects, requestItems, answer, state, trustOf, last, opened } =
      await undecided();
    const id = await sending();
    projects.setTrust(projectId, "trusted");
    sessions.trustChanged(projectId);
    expect(requestItems(id)[0]).toMatchObject({ outcome: "open" });
    expect(state(id)).toBe("needs-you");
    await tick();
    expect(opened).toHaveLength(0);
    answer(id, false);
    expect(trustOf()).toBe("untrusted");
    await tick();
    expect(last().options.trusted).toBe(false);
  });

  test("an answer that changes a trust another session opened with closes that session's adapter session", async () => {
    const { sending, sessions, projects, answer, report, opened, logs } = await undecided();
    const a = await sending();
    projects.setTrust(projectId, "trusted");
    sessions.trustChanged(projectId);
    const b = await sending();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.options.trusted).toBe(true);
    report({ type: "turn-ended", outcome: "done" });
    answer(a, false);
    expect(opened[0]?.closes).toBe(1);
    expect(logs).toContain(`Closed the agent of session ${b}: the trust of its project changed`);
    await tick();
    expect(opened[1]?.options.trusted).toBe(false);
  });
});

describe("a project's trust that changes", () => {
  const closedLine = (id: string) =>
    `Closed the agent of session ${id}: the trust of its project changed`;

  function setTrust(context: ReturnType<typeof setup>, project: string, trust: ProjectTrust) {
    if (context.projects.setTrust(project, trust)) context.sessions.trustChanged(project);
  }

  test("an idle session's adapter session closes at once, with one line, and the next message opens it untrusted", async () => {
    const context = setup();
    const { running, report, opened, logs, clock, sessions } = context;
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    expect(opened[0]?.closes).toBe(0);
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line === closedLine(id))).toHaveLength(1);
    clock.advance(idleCloseMs * 2);
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line.includes("it was idle"))).toEqual([]);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(opened[0]?.options.trusted).toBe(true);
    expect(opened[1]?.options.trusted).toBe(false);
    expect(opened[1]?.turns).toEqual(["again"]);
  });

  test("a working session's adapter session closes when its turn ends, and no idle timer starts", async () => {
    const context = setup();
    const { running, report, opened, logs, clock, state } = context;
    const id = await running();
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(0);
    expect(state(id)).toBe("working");
    expect(logs.some((line) => line === closedLine(id))).toBe(false);
    report({ type: "turn-ended", outcome: "done" });
    expect(opened[0]?.closes).toBe(1);
    expect(logs.filter((line) => line === closedLine(id))).toHaveLength(1);
    clock.advance(idleCloseMs * 2);
    expect(logs.filter((line) => line.includes("it was idle"))).toEqual([]);
  });

  test("the change applies to one turn only: the next adapter session is closed by the idle timer as usual", async () => {
    const context = setup();
    const { running, report, opened, sessions, clock } = context;
    const id = await running();
    setTrust(context, projectId, "untrusted");
    report({ type: "turn-ended", outcome: "done" });
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(opened).toHaveLength(2);
    context.report({ type: "turn-ended", outcome: "done" });
    expect(opened[1]?.closes).toBe(0);
    clock.advance(idleCloseMs);
    expect(opened[1]?.closes).toBe(1);
    expect(opened[0]?.closes).toBe(1);
  });

  test("a session of another project is left alone", async () => {
    const context = setup();
    const { sessions, opened, report } = context;
    const { id } = sessions.start({ project: otherProjectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    setTrust(context, projectId, "untrusted");
    expect(opened[0]?.closes).toBe(0);
  });

  test("a project set to ask is asked about again at the next open", async () => {
    const context = setup();
    const { running, report, sessions, opened, state } = context;
    const id = await running();
    report({ type: "turn-ended", outcome: "done" });
    setTrust(context, projectId, "ask");
    expect(opened[0]?.closes).toBe(1);
    sessions.send({ session: id, text: "again" });
    await tick();
    expect(state(id)).toBe("needs-you");
    expect(opened).toHaveLength(1);
  });

  test("an answer that changes the trust closes the working sessions of the project, not the ones it lets go on", async () => {
    const context = setup({ trust: "ask" });
    const { sessions, opened, state } = context;
    const a = context.sessions.start({ project: projectId, agent: "test" }).session.id;
    sessions.send({ session: a, text: "go" });
    await tick();
    const [request] = sessions
      .fetch({ session: a })
      .items.filter((item) => item.kind === "request") as Extract<KnownItem, { kind: "request" }>[];
    sessions.answer({
      session: a,
      request: request?.request as string,
      answer: { kind: "trust", trusted: true },
    });
    await tick();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.closes).toBe(0);
    expect(state(a)).toBe("working");
  });
});
