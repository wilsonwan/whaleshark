import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryDatabase } from "./test-connection.ts";
import { discoverCopilot } from "./copilot-agents.ts";
import { deleteProjectRecords, deleteSessionRecords } from "./project-records.ts";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, onTestFinished, test } from "vite-plus/test";
import { lateModelSwitchText } from "./session-errors.ts";
import { SessionStore } from "./session-store.ts";
import { modeSwitchMs } from "./sessions.ts";
import {
  setup,
  projectId,
  tick,
  refusalOf,
  sessionChanges,
  refusalOfAsync,
} from "./sessions-test-support.ts";

function storedModel(db: DatabaseSync, id: string) {
  return db.prepare("SELECT model, thinking_level FROM sessions WHERE id = ?").get(id);
}

test.each([false, true])(
  "session and project removal clean up Copilot options (existing table: %s)",
  (existing) => {
    const db = memoryDatabase();
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'api', '/srv/api', 'trusted')",
    ).run(projectId);
    if (existing)
      db.exec(
        "CREATE TABLE session_copilot_options (session_id TEXT PRIMARY KEY REFERENCES sessions(id), tier TEXT, agent_id TEXT) STRICT",
      );
    const { sessions } = setup({ agent: "copilot", db });
    const start = () =>
      sessions.start({ project: projectId, agent: "copilot", model: "large", contextTier: "big" })
        .session.id;
    const first = start();
    const second = start();
    const options = db.prepare("SELECT session_id, tier FROM session_copilot_options");
    expect(options.all()).toHaveLength(2);
    deleteSessionRecords(db, first);
    expect(options.all()).toEqual([{ session_id: second, tier: "big" }]);
    deleteProjectRecords(db, projectId, 1234);
    expect(options.all()).toEqual([]);
  },
);

test.each(["user", "project"] as const)(
  "a saved %s agent reopens after the project moves",
  async (source) => {
    const home = mkdtempSync(join(tmpdir(), "copilot-move-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const before = join(home, "before");
    const after = join(home, "after");
    mkdirSync(before);
    mkdirSync(join(before, ".git"));
    const agents =
      source === "user" ? join(home, ".copilot", "agents") : join(before, ".github", "agents");
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, "editor.agent.md"), "Edit");
    const options = { agent: "copilot", copilotHome: home };
    const { sessions, projects, db, opened, report } = setup(options);
    projects.relocate(projectId, before, "null");
    const agent = discoverCopilot(home, projectId, before, true).agents[0]!;
    const { id } = sessions.start({
      project: projectId,
      agent: "copilot",
      copilotAgent: agent.id,
    }).session;
    sessions.send({ session: id, text: "first" });
    await tick();
    expect(opened[0]?.options.copilotAgent).toBe("editor");
    report({ type: "reference", reference: "original" });
    report({ type: "turn-ended", outcome: "done" });
    await sessions.close();
    renameSync(before, after);
    projects.relocate(projectId, after, "null");
    const next = setup({ ...options, db });
    expect(next.sessions.copilotAgents(projectId, after, id).agents[0]?.id).toBe(agent.id);
    expect(() => next.sessions.copilotAgents(projectId, after).resolve(agent.id)).toThrow();
    next.sessions.send({ session: id, text: "second" });
    await tick();
    expect(next.opened[0]?.options).toMatchObject({
      folder: after,
      copilotAgent: "editor",
      reference: "original",
    });
    if (source === "project") {
      next.projects.setTrust(projectId, "ask");
      expect(() => next.sessions.copilotAgents(projectId, after, id).resolve(agent.id)).toThrow(
        /trust/,
      );
    }
    await next.sessions.close();
  },
);

describe("choosing a model", () => {
  test("Pi status leaves the rest of the session unchanged and clears on exit", async () => {
    const { sessions, directory, report, items } = setup({ agent: "pi" });
    const { id } = sessions.start({ agent: "pi", project: projectId }).session;
    sessions.send({ session: id, text: "Hello" });
    await tick();
    report({ type: "turn-ended", outcome: "done" });
    const data = () => directory.get("session", id)?.data;
    const before = data();
    const history = items(id);
    report({ type: "pi-status", entries: ["Reading", "Waiting"] });
    expect(data()).toEqual({ ...before, piStatus: ["Reading", "Waiting"] });
    expect(items(id)).toEqual(history);
    report({ type: "exited", code: 0, signal: null });
    expect(data()).toEqual(before);
  });
  test("Pi keeps speed on effort changes and reopening, then clears it for an unsupported model", async () => {
    const agent = "pi";
    const first = setup({ agent });
    first.listing.models = first.listing.models.map((m) => ({ ...m, fast: m.id === "large" }));
    const { id } = first.sessions.start({
      agent,
      project: projectId,
      model: "large",
      fast: true,
    }).session;
    await first.sessions.setModel({ session: id, model: "large", thinkingLevel: null });
    expect(first.directory.get("session", id)?.data.fast).toBe(true);
    first.sessions.send({ session: id, text: "Hello" });
    await tick();
    first.report({ type: "reference", reference: "ref" });
    first.report({ type: "turn-ended", outcome: "done" });
    await first.sessions.close();
    const next = setup({ agent, db: first.db });
    next.sessions.send({ session: id, text: "Continue" });
    await tick();
    expect(next.opened[0]?.options).toMatchObject({ reference: "ref", fast: true });
    next.report({ type: "turn-ended", outcome: "done" });
    await next.sessions.setModel({ session: id, model: "small", thinkingLevel: null });
    expect(next.directory.get("session", id)?.data.fast).toBeUndefined();
  });
  test("Copilot keeps a window across a restart and an effort change, resets it and clears incompatible choices", async () => {
    const agent = "copilot";
    const first = setup({ agent });
    const { id } = first.sessions.start({
      project: projectId,
      agent,
      model: "large",
      contextTier: "big",
    }).session;
    await first.sessions.close();
    const next = setup({ db: first.db, agent });
    const store = new SessionStore(first.db);
    next.listing.models = next.listing.models.map((row) =>
      row.id === "large"
        ? {
            ...row,
            contextTiers: [
              { id: "base", tokens: 200000, extraCost: false },
              { id: "big", tokens: 936000, extraCost: true },
            ],
            defaultContextTier: "base",
          }
        : row,
    );
    const change = { session: id, model: "large", thinkingLevel: null };
    expect(store.session(id)?.contextTier).toBe("big");
    await next.sessions.setModel(change);
    expect(store.session(id)?.contextTier).toBe("big");
    await next.sessions.setModel({ ...change, contextTier: null });
    expect(store.session(id)?.contextTier).toBe("base");
    await expect(next.sessions.setModel({ ...change, contextTier: "missing" })).rejects.toThrow();
    expect(store.session(id)?.contextTier).toBe("base");
    await next.sessions.setModel({ ...change, model: "small" });
    expect(store.session(id)?.contextTier).toBeUndefined();
  });

  test("Codex keeps Fast mode across a restart before its first prompt", async () => {
    const agent = "codex";
    const first = setup({ agent });
    const { id } = first.sessions.start({
      project: projectId,
      agent,
      model: "large",
      fast: true,
    }).session;
    await first.sessions.close();
    const next = setup({ db: first.db, agent });
    next.sessions.send({ session: id, text: "go" });
    await tick();
    expect(next.opened[0]?.options.fast).toBe(true);
  });

  test.each(["standard", null])(
    "Codex keeps Fast when starting anew with a compatible model, then clears it for %s",
    async (target) => {
      const agent = "codex";
      const { sessions, listing, opened, report } = setup({ agent });
      listing.models = listing.models.flatMap((entry) => [
        { ...entry, fast: true },
        ...(entry.id === "small" ? [{ ...entry, id: "standard", name: "Standard" }] : []),
      ]);
      const { id } = sessions.start({
        project: projectId,
        agent,
        model: "large",
        fast: true,
      }).session;
      sessions.send({ session: id, text: "go" });
      await tick();
      expect(opened[0]?.options.fast).toBe(true);

      async function startAnew(model: string | null) {
        report({ type: "reference", reference: String(opened.length) });
        report({ type: "turn-ended", outcome: "done" });
        await sessions.setModel({ session: id, model, thinkingLevel: null });
        await sessions.switchAgent(
          { session: id, agent, giveSummary: false },
          { get: async () => ({ state: "ready", version: null }) },
        );
        sessions.send({ session: id, text: "again" });
        await tick();
        const options = opened.at(-1)?.options;
        expect(options?.model).toBe(model);
        return options?.fast;
      }

      expect(await startAnew("small")).toBe(true);
      expect(await startAnew(target)).toBeUndefined();
    },
  );

  test.each(["start", "change", "disable", "switch model"])(
    "Claude Code choices survive a restart after %s",
    async (action) => {
      const agent = "claudecode";
      const first = setup({ agent });
      const { id } = first.sessions.start({
        project: projectId,
        agent,
        model: "large",
        fast: action !== "change",
        ultracode: action !== "change",
      }).session;
      if (action === "disable")
        expect(new SessionStore(first.db).session(id)).toMatchObject({
          fast: true,
          ultracode: true,
        });
      if (action !== "start") {
        first.listing.models = first.listing.models.map((model) => ({ ...model, fast: true }));
        await first.sessions.setModel({
          session: id,
          model: action === "switch model" ? "small" : "large",
          thinkingLevel: null,
          ...(action !== "switch model" && {
            fast: action === "change",
            ultracode: action === "change",
          }),
        });
      }
      first.sessions.send({ session: id, text: "go" });
      await tick();
      first.report({ type: "reference", reference: "original" });
      first.report({ type: "turn-ended", outcome: "done" });
      await first.sessions.close();
      const next = setup({ db: first.db, agent });
      next.sessions.send({ session: id, text: "again" });
      await tick();
      const options = next.opened[0]?.options;
      expect(options?.reference).toBe("original");
      expect(!!options?.fast).toBe(action === "start" || action === "change");
      expect(!!options?.ultracode).toBe(action !== "disable");
    },
  );

  test("a start with a model and a level stores both, and the agent opens with them", async () => {
    const { sessions, db, opened } = setup();
    const { session } = sessions.start({
      project: projectId,
      agent: "test",
      model: "large",
      thinkingLevel: "high",
    });
    expect(session.data).toMatchObject({ model: "large", thinkingLevel: "high", context: null });
    expect(storedModel(db, session.id)).toEqual({ model: "large", thinking_level: "high" });
    sessions.send({ session: session.id, text: "go" });
    await tick();
    expect(opened[0]?.options).toMatchObject({ model: "large", thinkingLevel: "high" });
  });

  test("a level without a model is invalid, and makes no session", () => {
    const { sessions } = setup();
    expect(
      refusalOf(() =>
        sessions.checkStart({ project: projectId, agent: "test", thinkingLevel: "high" }),
      ),
    ).toEqual({ code: "invalid_params", message: "A thinking level needs a model" });
    expect(sessions.size).toBe(0);
  });

  test("a model for an agent that offers no choice of model is unsupported", () => {
    const { sessions } = setup({ capabilities: { models: false } });
    expect(
      refusalOf(() => sessions.checkStart({ project: projectId, agent: "test", model: "large" })),
    ).toEqual({ code: "unsupported", message: 'The agent "test" offers no choice of model' });
  });
});

describe("switching a session's model", () => {
  async function afterTurn(options: Parameters<typeof setup>[0] = {}) {
    const context = setup(options);
    const id = await context.running();
    context.report({ type: "turn-ended", outcome: "done" });
    return { ...context, id };
  }

  test("with no adapter session open, it is stored at once, and the next open uses it", async () => {
    const { sessions, db, directory, opened, logs } = setup();
    const { id } = sessions.start({ project: projectId, agent: "test" }).session;
    const changes = sessionChanges(directory, id);
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "low" });
    expect(changes).toEqual([expect.objectContaining({ model: "large", thinkingLevel: "low" })]);
    expect(storedModel(db, id)).toEqual({ model: "large", thinking_level: "low" });
    expect(logs).toContain(`Set the model of session ${id} to large and its thinking level to low`);
    expect(opened).toHaveLength(0);
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(opened[0]?.options).toMatchObject({ model: "large", thinkingLevel: "low" });
  });

  test("with an adapter session open, the agent switches first and then both are stored", async () => {
    const { sessions, db, directory, id, last, logs } = await afterTurn();
    await sessions.setModel({ session: id, model: "small", thinkingLevel: null });
    expect(last().modelSwitches).toEqual([{ model: "small", thinkingLevel: null }]);
    expect(directory.get("session", id)?.data).toMatchObject({
      model: "small",
      thinkingLevel: null,
    });
    expect(storedModel(db, id)).toEqual({ model: "small", thinking_level: null });
    expect(logs).toContain(
      `Set the model of session ${id} to small and its thinking level to the model's default`,
    );
  });

  test("a switch during a turn goes to the running agent, and the turn goes on", async () => {
    const { sessions, running, last, state, directory } = setup();
    const id = await running();
    await sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    expect(last().modelSwitches).toEqual([{ model: "large", thinkingLevel: "high" }]);
    expect(last().interrupts).toBe(0);
    expect(state(id)).toBe("working");
    expect(directory.get("session", id)?.data.model).toBe("large");
  });

  test.each([
    [
      "a model not in the agent's list",
      "huge",
      null,
      'The agent "test" does not offer the model "huge"',
    ],
    [
      "a level the model does not offer",
      "small",
      "high",
      'The model "small" does not offer the thinking level "high"',
    ],
  ] as const)(
    "%s is unavailable, and nothing is switched or stored",
    async (_, model, level, text) => {
      const { sessions, db, id, last } = await afterTurn();
      expect(
        await refusalOfAsync(() => sessions.setModel({ session: id, model, thinkingLevel: level })),
      ).toEqual({ code: "model_unavailable", message: text });
      expect(last().modelSwitches).toEqual([]);
      expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    },
  );

  test("an agent that offers no choice of model is unsupported, even for its defaults", async () => {
    const { sessions, id, last } = await afterTurn({ capabilities: { models: false } });
    expect(
      await refusalOfAsync(() =>
        sessions.setModel({ session: id, model: null, thinkingLevel: null }),
      ),
    ).toEqual({ code: "unsupported", message: 'The agent "test" offers no choice of model' });
    expect(last().modelSwitches).toEqual([]);
  });

  test("a refusal fails with model_unavailable and the agent's text, cut, and stores nothing", async () => {
    const { sessions, db, directory, id, manual, pendingModels } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    pendingModels[0]?.settle({ outcome: "refused", text: "x".repeat(2000) });
    expect(await switching).toEqual({
      code: "model_unavailable",
      message: `${"x".repeat(1023)}…`,
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(directory.get("session", id)?.data.model).toBeNull();
  });

  test("a model that only a new process of the agent knows is stored, and the next turn opens the agent with it", async () => {
    const { sessions, db, id, manual, pendingModels, opened, last } = await afterTurn();
    manual.modelSwitches = true;
    const switching = sessions.setModel({ session: id, model: "large", thinkingLevel: null });
    await tick();
    pendingModels[0]?.settle({ outcome: "refused", text: "Unknown", unlisted: true });
    expect(await switching).toEqual({});
    await tick();
    expect(opened[0]?.closes).toBe(1);
    expect(storedModel(db, id)).toEqual({ model: "large", thinking_level: null });
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options).toMatchObject({ model: "large", thinkingLevel: null });
  });

  test("a model that the process of a running turn does not know waits for the next turn, and stops nothing", async () => {
    const { sessions, running, manual, pendingModels, opened, last, state, report } = setup();
    const id = await running();
    manual.modelSwitches = true;
    const switching = sessions.setModel({ session: id, model: "large", thinkingLevel: null });
    await tick();
    pendingModels[0]?.settle({ outcome: "refused", text: "Unknown", unlisted: true });
    expect(await switching).toEqual({});
    expect(state(id)).toBe("working");
    expect(last().closes).toBe(0);
    expect(last().interrupts).toBe(0);
    report({ type: "turn-ended", outcome: "done" });
    await tick();
    expect(opened[0]?.closes).toBe(1);
    sessions.send({ session: id, text: "go" });
    await tick();
    expect(opened).toHaveLength(2);
    expect(last().options).toMatchObject({ model: "large" });
  });

  test("a failure fails with agent_unavailable and its text, and stores nothing", async () => {
    const { sessions, db, id, manual, pendingModels, logs } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: "low" }),
    );
    await tick();
    pendingModels[0]?.settle({ outcome: "failed", text: "The agent ended" });
    expect(await switching).toEqual({ code: "agent_unavailable", message: "The agent ended" });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(logs).toContain(
      `Could not switch session ${id} to the model large at the thinking level low: "The agent ended"`,
    );
  });

  test("an agent that ends before it answers fails the switch with agent_unavailable", async () => {
    const { sessions, db, id, manual, pendingModels, report } = await afterTurn();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    report({ type: "exited", code: 1, signal: null });
    pendingModels[0]?.settle({ outcome: "switched" });
    expect(await switching).toEqual({
      code: "agent_unavailable",
      message: "The agent ended before it switched",
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
  });

  test("replacement time does not count against the model deadline", async () => {
    const { sessions, db, running, manual, pending, pendingModels, clock, report } = setup();
    manual.replaces = manual.switches = manual.modelSwitches = true;
    const session = await running();
    const mode = sessions.setMode({ session, mode: "ask" });
    await tick();
    const model = sessions.setModel({ session, model: "large", thinkingLevel: "high" });
    const result = model.catch((error: unknown) => error);
    await tick();
    clock.advance(modeSwitchMs + 1);
    report({ type: "turn-ended", outcome: "done" });
    pending[0]!.settle({ outcome: "switched" });
    await mode;
    await tick();
    pendingModels[0]!.settle({ outcome: "switched" });
    expect(await result).toEqual({});
    expect(storedModel(db, session)).toEqual({ model: "large", thinking_level: "high" });
  });

  test("a switch the agent does not answer within 10 seconds times out and stores nothing; a late success closes the agent", async () => {
    const { sessions, db, id, manual, pendingModels, clock, last, logs } = await afterTurn();
    manual.modelSwitches = true;
    let settled = false;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    ).finally(() => (settled = true));
    await tick();
    clock.advance(modeSwitchMs - 1);
    await tick();
    expect(settled).toBe(false);
    clock.advance(1);
    expect(await switching).toEqual({
      code: "timed_out",
      message: "The agent did not switch to the model large within 10 seconds",
    });
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
    expect(last().closes).toBe(0);
    pendingModels[0]?.settle({ outcome: "switched" });
    await tick();
    expect(last().closes).toBe(1);
    expect(logs).toContain(
      `Closed the agent of session ${id}: its model switch finished after the server gave up on it`,
    );
    expect(storedModel(db, id)).toEqual({ model: null, thinking_level: null });
  });

  test("a late success during a turn fails the turn with its own text", async () => {
    const { sessions, running, manual, pendingModels, clock, items, state } = setup();
    const id = await running();
    manual.modelSwitches = true;
    const switching = refusalOfAsync(() =>
      sessions.setModel({ session: id, model: "large", thinkingLevel: null }),
    );
    await tick();
    clock.advance(modeSwitchMs);
    await switching;
    pendingModels[0]?.settle({ outcome: "switched" });
    await tick();
    expect(state(id)).toBe("error");
    expect(items(id).at(-1)).toEqual(
      expect.objectContaining({ kind: "turn-end", outcome: "failed", error: lateModelSwitchText }),
    );
  });

  test("a second model switch while one runs is busy, and a mode switch beside it succeeds", async () => {
    const { sessions, db, id, manual, pendingModels } = await afterTurn();
    manual.modelSwitches = true;
    const first = sessions.setModel({ session: id, model: "large", thinkingLevel: null });
    expect(
      await refusalOfAsync(() =>
        sessions.setModel({ session: id, model: "small", thinkingLevel: null }),
      ),
    ).toEqual({
      code: "session_busy",
      message: "The session is switching its model, so it cannot switch it again yet",
    });
    await sessions.setMode({ session: id, mode: "ask" });
    await tick();
    pendingModels[0]?.settle({ outcome: "switched" });
    await first;
    expect(storedModel(db, id)).toEqual({ model: "large", thinking_level: null });
    expect(db.prepare("SELECT mode FROM sessions WHERE id = ?").get(id)).toEqual({ mode: "ask" });
    manual.modelSwitches = false;
    await sessions.setModel({ session: id, model: "small", thinkingLevel: null });
    expect(storedModel(db, id)).toEqual({ model: "small", thinking_level: null });
  });

  test("the stored model survives a restart", async () => {
    const first = setup();
    const { id } = first.sessions.start({ project: projectId, agent: "test" }).session;
    await first.sessions.setModel({ session: id, model: "large", thinkingLevel: "high" });
    const next = setup({ db: first.db });
    expect(next.directory.get("session", id)?.data).toMatchObject({
      model: "large",
      thinkingLevel: "high",
    });
  });
});
