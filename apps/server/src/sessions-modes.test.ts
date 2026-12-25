import type { DatabaseSync } from "node:sqlite";
import type { OfferedMode, PermissionMode } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { isStorageError } from "./database.ts";
import { lateSwitchText } from "./session-errors.ts";
import { modeSwitchMs } from "./sessions.ts";
import {
  setup,
  projectId,
  refusalOf,
  tick,
  commandApproval,
  failureOf,
} from "./sessions-test-support.ts";

const everyOffer = (modes: readonly PermissionMode[]): OfferedMode[] =>
  modes.map((mode) => ({ mode, enforcedBy: "agent" }));

describe("a session's mode at start", () => {
  test.each<[PermissionMode, PermissionMode[], PermissionMode]>([
    ["full-access", ["ask", "accept-edits", "auto", "full-access"], "full-access"],
    ["auto", ["ask", "accept-edits", "full-access"], "accept-edits"],
    ["auto", ["ask", "full-access"], "ask"],
    ["full-access", ["ask"], "ask"],
  ])(
    "with the default %s and an agent that offers %j a session starts in %s",
    (preferred, offered, chosen) => {
      const { sessions } = setup({ defaultMode: preferred, offered: everyOffer(offered) });
      expect(sessions.start({ project: projectId, agent: "test" }).session.data.mode).toBe(chosen);
    },
  );

  test("an agent without a mode as strict as the default starts no session, and says what to do", () => {
    const { sessions } = setup({
      defaultMode: "ask",
      offered: everyOffer(["accept-edits", "full-access"]),
    });
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "test" }))).toEqual({
      code: "mode_unavailable",
      message:
        "The agent does not offer your default permission level, or a stricter one. Choose a level for this session or automation, or change the default in Settings.",
    });
    expect(sessions.size).toBe(0);
    const chosen = sessions.start({ project: projectId, agent: "test", mode: "accept-edits" });
    expect(chosen.session.data.mode).toBe("accept-edits");
  });

  test("a mode the client names and the agent offers is used, whatever the default is", () => {
    const { sessions, directory } = setup({ defaultMode: "full-access" });
    const { session } = sessions.start({ project: projectId, agent: "test", mode: "ask" });
    expect(session.data.mode).toBe("ask");
    expect(directory.get("session", session.id)?.data.mode).toBe("ask");
  });

  test("a mode the agent does not offer is refused with mode_unavailable, and no session is made", () => {
    const { sessions, db, directory } = setup({
      offered: everyOffer(["ask", "accept-edits", "full-access"]),
    });
    const seq = directory.seq;
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "auto" })),
    ).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" does not offer the mode auto',
    });
    expect(sessions.size).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect(directory.seq).toBe(seq);
  });

  test("a mode the client names is never mapped to another, even when the default would do", () => {
    const { sessions } = setup({
      defaultMode: "ask",
      offered: everyOffer(["ask", "full-access"]),
    });
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "accept-edits" }))
        .code,
    ).toBe("mode_unavailable");
  });

  test("the check refuses the mode with the project and the agent, and gives the mode a start would use", () => {
    const { sessions } = setup({
      defaultMode: "auto",
      offered: everyOffer(["ask", "full-access"]),
    });
    expect(sessions.checkStart({ project: projectId, agent: "test" }).mode).toBe("ask");
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "test", mode: "auto" }))
        .code,
    ).toBe("mode_unavailable");
    expect(
      refusalOf(() => sessions.checkStart({ project: "nope", agent: "test", mode: "auto" })).code,
    ).toBe("not_found");
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "other", mode: "auto" }))
        .code,
    ).toBe("unknown_agent");
  });

  test("an agent that has refused every mode offers none, and a start is refused", async () => {
    const { sessions, modes } = setup({ offered: everyOffer(["full-access"]) });
    modes.narrow("test", "full-access", "No.");
    expect(refusalOf(() => sessions.start({ project: projectId, agent: "test" }))).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" offers no permission mode now',
    });
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "full-access" }))
        .code,
    ).toBe("mode_unavailable");
  });

  test("saved modes change only as declared by the session adapter", () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test", mode: "ask" }).session;
    const plain = setup({ db: first.db });
    expect(plain.directory.get("session", id)?.data.mode).toBe("ask");
    expect(plain.items(id)).toEqual([]);
    const unavailable = setup({
      db: first.db,
      offered: [{ mode: "ask", enforcedBy: "agent" }],
      reopenMode: () => ({ mode: "auto", text: "Use auto." }),
    });
    expect(unavailable.directory.get("session", id)?.data.mode).toBe("ask");
    expect(unavailable.items(id)).toEqual([]);
    const mapped = setup({
      db: first.db,
      offered: [{ mode: "auto", enforcedBy: "agent" }],
      reopenMode: (mode) => (mode === "ask" ? { mode: "auto", text: "Use auto." } : undefined),
    });
    expect(mapped.directory.get("session", id)?.data.mode).toBe("auto");
    expect(mapped.items(id)).toMatchObject([{ kind: "notice", text: "Use auto." }]);
  });

  test("a stored session keeps its mode across a restart, and a mode off the ladder is read as ask", () => {
    const first = setup();
    const a = first.sessions.start({
      project: projectId,
      agent: "test",
      mode: "accept-edits",
    }).session;
    const b = first.sessions.start({ project: projectId, agent: "test" }).session;
    first.db.prepare("UPDATE sessions SET mode = 'plan' WHERE id = ?").run(b.id);
    const next = setup({ db: first.db });
    expect(next.directory.get("session", a.id)?.data.mode).toBe("accept-edits");
    expect(next.directory.get("session", b.id)?.data.mode).toBe("ask");
  });
});

describe("switching a session's mode", () => {
  const storedMode = (db: DatabaseSync, id: string) =>
    db.prepare("SELECT mode FROM sessions WHERE id = ?").get(id)?.mode;
  const shownMode = (context: ReturnType<typeof setup>, id: string) =>
    context.directory.get("session", id)?.data.mode;

  test("a switch with an adapter session open waits for the adapter, then stores and shows the mode", async () => {
    const context = setup();
    const { sessions, running, last, db, directory, logs } = context;
    const id = await running();
    const seq = directory.seq;
    await expect(sessions.setMode({ session: id, mode: "ask" })).resolves.toEqual({});
    expect(last().switches).toEqual(["ask"]);
    expect(storedMode(db, id)).toBe("ask");
    expect(shownMode(context, id)).toBe("ask");
    expect(directory.seq).toBe(seq + 1);
    expect(logs).toContain(`Set the mode of session ${id} to ask`);
  });

  test("the mode is stored only once the adapter has switched", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    let replied = false;
    const switching = sessions.setMode({ session: id, mode: "ask" }).then(() => (replied = true));
    await tick();
    expect(pending.map((call) => call.mode)).toEqual(["ask"]);
    expect(replied).toBe(false);
    expect(storedMode(db, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    pending[0]?.settle({ outcome: "switched" });
    await switching;
    expect(storedMode(db, id)).toBe("ask");
    expect(logs.filter((line) => line.startsWith("Set the mode"))).toHaveLength(1);
  });

  test.each([true, false])(
    "what the agent stopped for a switch is told in the conversation (in a turn: %s)",
    async (inTurn) => {
      const { sessions, running, report, manual, pending, items } = setup();
      manual.switches = true;
      const id = await running();
      if (!inTurn) report({ type: "turn-ended", outcome: "done" });
      const switching = sessions.setMode({ session: id, mode: "ask" });
      await tick();
      pending[0]?.settle({ outcome: "switched", notice: "Stopped two subagents." });
      await switching;
      expect(items(id).at(-1)).toMatchObject({ kind: "notice", text: "Stopped two subagents." });
    },
  );

  test("a switch during a turn leaves the turn and its open requests alone", async () => {
    const { sessions, running, report, items, state } = setup();
    const id = await running();
    report({
      type: "request",
      key: "r",
      details: commandApproval,
    });
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(state(id)).toBe("needs-you");
    expect(items(id).find((item) => item.kind === "request")).toMatchObject({ outcome: "open" });
  });

  test("a refusal fails with mode_unavailable and the refusal's text, cut, and leaves the stored mode", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, modes, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    pending[0]?.settle({ outcome: "refused", text: "🐋".repeat(2000) });
    const { code, message } = await failure;
    expect(code).toBe("mode_unavailable");
    expect(Array.from(message)).toHaveLength(1024);
    expect(message.endsWith("…")).toBe(true);
    expect(storedMode(db, id)).toBe("full-access");
    expect(shownMode(context, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(modes.offers("test", "ask")).toBe(false);
    expect(logs.filter((line) => line.startsWith("Stopped offering"))).toHaveLength(1);
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
  });

  test("an agent that does not switch within 10 seconds fails with timed_out, and the stored mode stays", async () => {
    const context = setup();
    const { sessions, running, manual, clock, db, directory, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    let failed = false;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" })).then((result) => {
      failed = true;
      return result;
    });
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(failed).toBe(false);
    clock.advance(1);
    expect(await failure).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the mode ask within 10 seconds",
    });
    expect(storedMode(db, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
  });

  describe("a switch that finishes after the call gave up on it", () => {
    const timedOut = async (context: ReturnType<typeof setup>, id: string) => {
      const failure = failureOf(context.sessions.setMode({ session: id, mode: "full-access" }));
      context.clock.advance(modeSwitchMs);
      expect((await failure).code).toBe("timed_out");
    };

    test("one that switched closes the adapter session once, so the next send opens in the stored mode", async () => {
      const context = setup({ defaultMode: "ask" });
      const { sessions, running, manual, pending, db, opened, items, state, logs } = context;
      manual.switches = true;
      const id = await running();
      await timedOut(context, id);
      expect(opened[0]?.closes).toBe(0);
      pending[0]?.settle({ outcome: "switched" });
      await tick();
      expect(opened[0]?.closes).toBe(1);
      expect(storedMode(db, id)).toBe("ask");
      expect(shownMode(context, id)).toBe("ask");
      expect(logs).toContain(
        `Closed the agent of session ${id}: its mode switch finished after the server gave up on it`,
      );
      expect(state(id)).toBe("error");
      expect(items(id).at(-1)).toMatchObject({
        kind: "turn-end",
        outcome: "failed",
        error: lateSwitchText,
      });
      sessions.send({ session: id, text: "again" });
      await tick();
      expect(opened.map((record) => record.options.mode)).toEqual(["ask", "ask"]);
      expect(opened[0]?.closes).toBe(1);
    });

    test("a refusal or a failure closes, narrows and stores nothing", async () => {
      for (const result of [
        { outcome: "refused", text: "No." },
        { outcome: "failed", text: "Gone." },
      ] as const) {
        const context = setup({ defaultMode: "ask" });
        const { running, manual, pending, db, opened, modes, directory, state } = context;
        manual.switches = true;
        const id = await running();
        await timedOut(context, id);
        const seq = directory.seq;
        pending[0]?.settle(result);
        await tick();
        expect(opened[0]?.closes).toBe(0);
        expect(modes.offers("test", "full-access")).toBe(true);
        expect(storedMode(db, id)).toBe("ask");
        expect(state(id)).toBe("working");
        expect(directory.seq).toBe(seq);
      }
    });
  });

  test("a timed-out switch does not narrow the agent, and the session can switch again", async () => {
    const { sessions, running, manual, clock, modes, db } = setup();
    manual.switches = true;
    const id = await running();
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    clock.advance(modeSwitchMs);
    await failure;
    expect(modes.offers("test", "ask")).toBe(true);
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a second switch of one session while one runs fails with session_busy, and the first goes on", async () => {
    const { sessions, running, manual, pending, db } = setup();
    manual.switches = true;
    const id = await running();
    const first = sessions.setMode({ session: id, mode: "ask" });
    expect(await failureOf(sessions.setMode({ session: id, mode: "accept-edits" }))).toMatchObject({
      code: "session_busy",
    });
    expect(pending).toHaveLength(1);
    pending[0]?.settle({ outcome: "switched" });
    await first;
    expect(storedMode(db, id)).toBe("ask");
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "accept-edits" });
    expect(storedMode(db, id)).toBe("accept-edits");
  });

  test("a mode the agent does not offer is refused with mode_unavailable, and the adapter is not asked", async () => {
    const { sessions, running, last } = setup({ offered: everyOffer(["ask", "full-access"]) });
    const id = await running();
    expect(await failureOf(sessions.setMode({ session: id, mode: "auto" }))).toEqual({
      code: "mode_unavailable",
      message: 'The agent "test" does not offer the mode auto',
    });
    expect(last().switches).toEqual([]);
  });

  test("with no adapter session open the mode is stored at once, and the next open gets it", async () => {
    const context = setup();
    const { sessions, db, directory, logs, opened, last } = context;
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const seq = directory.seq;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
    expect(shownMode(context, id)).toBe("ask");
    expect(directory.seq).toBe(seq + 1);
    expect(logs).toContain(`Set the mode of session ${id} to ask`);
    expect(opened).toHaveLength(0);
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(last().options.mode).toBe("ask");
    expect(last().switches).toEqual([]);
  });

  test("an adapter session still being opened is waited for, and then switched", async () => {
    const { sessions, failures, db, opened, last } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    let switched = false;
    const switching = sessions.setMode({ session: id, mode: "ask" }).then(() => (switched = true));
    await tick();
    expect(switched).toBe(false);
    expect(storedMode(db, id)).toBe("full-access");
    release();
    await switching;
    expect(opened).toHaveLength(1);
    expect(last().options.mode).toBe("full-access");
    expect(last().switches).toEqual(["ask"]);
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a mode that cannot be stored is thrown to the caller, and the next switch can run", async () => {
    const { sessions, db, directory } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const seq = directory.seq;
    db.exec("PRAGMA query_only = ON");
    await expect(sessions.setMode({ session: id, mode: "ask" })).rejects.toSatisfy(isStorageError);
    expect(directory.seq).toBe(seq);
    db.exec("PRAGMA query_only = OFF");
    expect(storedMode(db, id)).toBe("full-access");
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("an adapter that rejects the switch rejects the method, leaves the stored mode, and frees the session", async () => {
    const { sessions, running, failures, db, modes } = setup();
    const id = await running();
    failures.switch = new Error("The adapter broke");
    await expect(sessions.setMode({ session: id, mode: "ask" })).rejects.toThrow(
      "The adapter broke",
    );
    expect(storedMode(db, id)).toBe("full-access");
    expect(modes.offers("test", "ask")).toBe(true);
    failures.switch = undefined;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch the adapter reports as failed fails with agent_unavailable and its text, cut, and stores and narrows nothing", async () => {
    const context = setup();
    const { sessions, running, manual, pending, db, directory, modes, logs } = context;
    manual.switches = true;
    const id = await running();
    const seq = directory.seq;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    await tick();
    pending[0]?.settle({ outcome: "failed", text: "🐋".repeat(2000) });
    const { code, message } = await failure;
    expect(code).toBe("agent_unavailable");
    expect(Array.from(message)).toHaveLength(1024);
    expect(message.endsWith("…")).toBe(true);
    expect(storedMode(db, id)).toBe("full-access");
    expect(shownMode(context, id)).toBe("full-access");
    expect(directory.seq).toBe(seq);
    expect(modes.offers("test", "ask")).toBe(true);
    expect(logs.filter((line) => line.startsWith(`Could not switch session ${id}`))).toHaveLength(
      1,
    );
    expect(logs.some((line) => line.startsWith("Set the mode"))).toBe(false);
    expect(logs.some((line) => line.startsWith("Stopped offering"))).toBe(false);
    manual.switches = false;
    await sessions.setMode({ session: id, mode: "ask" });
    expect(storedMode(db, id)).toBe("ask");
  });

  test("a switch that resolves after its adapter session ended stores and narrows nothing, whatever it says", async () => {
    for (const result of [
      { outcome: "switched" },
      { outcome: "refused", text: "No." },
      { outcome: "failed", text: "Gone." },
    ] as const) {
      const context = setup();
      const { sessions, running, manual, pending, report, db, modes } = context;
      manual.switches = true;
      const id = await running();
      const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
      await tick();
      report({ type: "exited", code: 1, signal: null });
      pending[0]?.settle(result);
      expect((await failure).code).toBe("agent_unavailable");
      expect(storedMode(db, id)).toBe("full-access");
      expect(shownMode(context, id)).toBe("full-access");
      expect(modes.offers("test", "ask")).toBe(true);
    }
  });

  test("the 10 seconds count from the call and cover the wait for an adapter session being opened", async () => {
    const { sessions, failures, manual, pending, clock, db } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    manual.switches = true;
    let ended = false;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" })).then((result) => {
      ended = true;
      return result;
    });
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(ended).toBe(false);
    clock.advance(1);
    expect(await failure).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the mode ask within 10 seconds",
    });
    release();
    await tick();
    expect(pending).toHaveLength(0);
    expect(storedMode(db, id)).toBe("full-access");
  });

  test("a switch begun after a wait of 6 seconds for an opening adapter session times out 4 seconds later", async () => {
    const { sessions, failures, manual, pending, clock, db } = setup();
    let release = () => {};
    failures.hold = new Promise<void>((resolve) => (release = resolve));
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    sessions.send({ session: id, text: "go" });
    await tick();
    manual.switches = true;
    const failure = failureOf(sessions.setMode({ session: id, mode: "ask" }));
    clock.advance(6000);
    release();
    await tick();
    await tick();
    expect(pending).toHaveLength(1);
    clock.advance(4000);
    expect((await failure).code).toBe("timed_out");
    expect(storedMode(db, id)).toBe("full-access");
  });
});

describe("an agent's refusal of a mode during a session", () => {
  test("it narrows the agent, logs one line, and leaves the list and the starts", async () => {
    const { running, report, modes, logs, sessions } = setup({ defaultMode: "auto" });
    await running();
    report({ type: "mode-refused", mode: "auto", text: "Needs a plan the user lacks." });
    expect(modes.offers("test", "auto")).toBe(false);
    report({ type: "mode-refused", mode: "auto", text: "Still not." });
    const narrowed = logs.filter((line) => line.startsWith("Stopped offering"));
    expect(narrowed).toEqual([
      'Stopped offering the mode auto of the agent test: the agent refused it with "Needs a plan the user lacks."',
    ]);
    expect(
      refusalOf(() => sessions.start({ project: projectId, agent: "test", mode: "auto" })).code,
    ).toBe("mode_unavailable");
    expect(sessions.start({ project: projectId, agent: "test" }).session.data.mode).toBe(
      "accept-edits",
    );
  });

  test("it is applied between turns too, while the adapter session stays open", async () => {
    const { running, report, modes, last } = setup();
    await running();
    report({ type: "turn-ended", outcome: "done" });
    report({ type: "mode-refused", mode: "ask", text: "No." });
    expect(modes.offers("test", "ask")).toBe(false);
    expect(last().closes).toBe(0);
  });

  test.each([["a mode off the ladder", { mode: "plan", text: "No." }]])(
    "%s is dropped and logged, and narrows nothing",
    async (_, fields) => {
      const { running, report, modes, dropped, logs } = setup();
      const id = await running();
      report({ type: "mode-refused", ...fields } as unknown as AdapterEvent);
      expect(dropped(id)).toEqual([
        `Dropped an event of session ${id}: a refused mode that cannot be read`,
      ]);
      expect(modes.offered("test")).toHaveLength(4);
      expect(logs.some((line) => line.startsWith("Stopped offering"))).toBe(false);
    },
  );
});
