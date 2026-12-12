import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { errorCode, type KnownItem, type SessionEntity } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import {
  compactionError,
  contextLimit,
  contextUsed,
  fakeModels,
  modelText,
} from "./fake-scripts.ts";
import { modelsReleaseFile, refusedModel } from "./test-setups.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  entityData,
  folder,
  known,
  kinds,
  refusal,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

const waitOptions = { timeout: 60_000, interval: 20 };

type Compaction = Extract<KnownItem, { kind: "compaction" }>;

const sessionData = (client: ProtocolClient, session: string) =>
  entityData(client, "session", session);

async function compactions(client: ProtocolClient, session: string): Promise<Compaction[]> {
  return known(await timeline(client, session)).filter(
    (item): item is Compaction => item.kind === "compaction",
  );
}

async function waitForCompaction(
  client: ProtocolClient,
  session: string,
  status: Compaction["status"],
): Promise<Compaction> {
  return vi.waitFor(async () => {
    const found = (await compactions(client, session)).find((item) => item.status === status);
    expect(found).toBeDefined();
    return found as Compaction;
  }, waitOptions);
}

async function waitForEnd(client: ProtocolClient, session: string, from: number) {
  await vi.waitFor(() => {
    const last = states(client, session, from).at(-1);
    expect(last).toBeDefined();
    expect(["working", "needs-you"]).not.toContain(last);
  }, waitOptions);
  return states(client, session, from).at(-1);
}

async function lastAgentText(client: ProtocolClient, session: string): Promise<string> {
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

const sessionCount = async (client: ProtocolClient) =>
  (await client.client.call("directory.subscribe", {})).entities.filter(
    (entity) => entity.kind === "session",
  ).length;

async function startModelSession(
  client: ProtocolClient,
  model: string,
  thinkingLevel?: string,
  agent = "fake",
): Promise<string> {
  const project = await addProject(client);
  const params =
    thinkingLevel === undefined
      ? { project, agent, model }
      : { project, agent, model, thinkingLevel };
  return (await client.client.call("sessions.start", params)).session.id;
}

async function slowWorking(client: ProtocolClient, session: string): Promise<void> {
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
}

describe("agents.models", () => {
  test("lists the fake's two models, fake-large the default with three levels", async () => {
    await start();
    const client = await connect();
    const { models } = await client.client.call("agents.models", { agent: "fake" });
    expect(models).toEqual(fakeModels);
    expect(models.filter((model) => model.default).map((model) => model.id)).toEqual([
      "fake-large",
    ]);
    expect(models.find((model) => model.id === "fake-large")?.thinkingLevels).toHaveLength(3);
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === "fake")?.capabilities).toMatchObject({
      models: true,
      compact: true,
      contextUsage: true,
    });
  });

  test("is unsupported for a test agent that does not declare models", async () => {
    await start();
    const client = await connect();
    expect(await refusal(client.client.call("agents.models", { agent: "pager" }))).toMatchObject({
      code: errorCode.unsupported,
    });
  });
});

describe("a model at start", () => {
  test("fake-large at high is held by the session, and the model script replies with both", async () => {
    await start();
    const client = await connect();
    const session = await startModelSession(client, "fake-large", "high");
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "high",
    });
    expect(await turn(client, session, "model")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(modelText("fake-large", "high"));
  });

  test("with no model the session holds none, and the model script says default", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await sessionData(client, session)).toMatchObject({
      model: null,
      thinkingLevel: null,
    });
    expect(await turn(client, session, "model")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(modelText(null, null));
  });

  test("fake-small at high fails with model_unavailable and makes no session", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const before = await sessionCount(client);
    expect(
      await refusal(
        client.client.call("sessions.start", {
          project,
          agent: "fake",
          model: "fake-small",
          thinkingLevel: "high",
        }),
      ),
    ).toMatchObject({ code: errorCode.modelUnavailable });
    expect(await sessionCount(client)).toBe(before);
  });

  test("a thinking level without a model fails with invalid_params", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    expect(
      await refusal(
        client.client.call("sessions.start", { project, agent: "fake", thinkingLevel: "high" }),
      ),
    ).toMatchObject({ code: errorCode.invalidParams });
    expect(await sessionCount(client)).toBe(0);
  });
});

describe("switching the model", () => {
  test("to fake-small during slow: the fake switches, the directory shows it, and the turn goes on", async () => {
    const server = await start();
    const client = await connect();
    const session = await startModelSession(client, "fake-large", "high");
    await slowWorking(client, session);
    expect(
      await client.client.call("sessions.setModel", {
        session,
        model: "fake-small",
        thinkingLevel: null,
      }),
    ).toEqual({});
    expect(await sessionData(client, session)).toMatchObject({
      state: "working",
      model: "fake-small",
      thinkingLevel: null,
    });
    expect(kinds(await timeline(client, session))).not.toContain("turn-end");

    await client.client.call("sessions.stop", { session });
    expect(await turn(client, session, "model")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(modelText("fake-small", null));
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("on a session whose process was closed for idleness is stored at once, and the next send opens the fake with it", async () => {
    const server = await start("idle");
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "silent")).toBe("done");
    const [pid] = agentPids(server, session);
    await server.waitForLog(
      new RegExp(`^Closed the agent of session ${session}: it was idle after its turn ended$`, "m"),
      30_000,
    );
    await waitUntilGone(pid as number);

    await client.client.call("sessions.setModel", {
      session,
      model: "fake-large",
      thinkingLevel: "low",
    });
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "low",
    });
    expect(agentPids(server, session)).toHaveLength(1);

    expect(await turn(client, session, "model")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(modelText("fake-large", "low"));
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("to a model the fake refuses fails with model_unavailable and its text, and the stored model stays", async () => {
    await start("refusing-model");
    const client = await connect();
    const session = await startModelSession(client, "fake-small");
    expect(await turn(client, session, "silent")).toBe("done");
    expect(
      await refusal(
        client.client.call("sessions.setModel", {
          session,
          model: refusedModel.id,
          thinkingLevel: null,
        }),
      ),
    ).toEqual({
      code: errorCode.modelUnavailable,
      message: "The fake agent refuses to run that model",
    });
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-small",
      thinkingLevel: null,
    });
  });

  test("to a model or level outside the list fails with model_unavailable, a level with no model with invalid_params, and the stored model stays", async () => {
    await start();
    const client = await connect();
    const session = await startModelSession(client, "fake-large", "high");
    for (const params of [
      { model: "fake-small", thinkingLevel: "high" },
      { model: "no-such-model", thinkingLevel: null },
    ]) {
      expect(
        await refusal(client.client.call("sessions.setModel", { session, ...params })),
      ).toMatchObject({ code: errorCode.modelUnavailable });
    }
    expect(
      await refusal(
        client.client.call("sessions.setModel", {
          session,
          model: null,
          thinkingLevel: "high",
        }),
      ),
    ).toMatchObject({ code: errorCode.invalidParams });
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "high",
    });
  });

  test("while the fake's process ends before it answers fails with agent_unavailable, and the stored model stays", async () => {
    await start();
    const client = await connect();
    const session = await startModelSession(client, "fake-large", "high");
    await client.client.call("sessions.send", { session, text: "switch-exit" });
    await waitForAgentItem(client, session);
    expect(
      await refusal(
        client.client.call("sessions.setModel", {
          session,
          model: "fake-small",
          thinkingLevel: null,
        }),
      ),
    ).toEqual({
      code: errorCode.agentUnavailable,
      message: "The agent ended before it switched",
    });
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "high",
    });
  });

  test("twice at once: one runs and the other is session_busy, while a mode switch at the same moment succeeds", async () => {
    await start("held-listing");
    const client = await connect();
    const session = await startSession(client);
    await slowWorking(client, session);

    const running = client.client.call("sessions.setModel", {
      session,
      model: "fake-small",
      thinkingLevel: null,
    });
    expect(
      await refusal(
        client.client.call("sessions.setModel", {
          session,
          model: "fake-large",
          thinkingLevel: "low",
        }),
      ),
    ).toMatchObject({ code: errorCode.sessionBusy });
    expect(await client.client.call("sessions.setMode", { session, mode: "accept-edits" })).toEqual(
      {},
    );
    expect(await sessionData(client, session)).toMatchObject({
      mode: "accept-edits",
      model: null,
    });

    writeFileSync(modelsReleaseFile(dataDir), "");
    await running;
    expect(await sessionData(client, session)).toMatchObject({
      mode: "accept-edits",
      model: "fake-small",
      thinkingLevel: null,
    });
    await client.client.call("sessions.stop", { session });
  });
});

describe("agents without models", () => {
  test("Claude Code, with the stand-in, declares none, and agents.models, sessions.compact and a start with a model are unsupported", async () => {
    await start();
    const client = await connect();
    const { agents } = await client.client.call("agents.list", {});
    expect(agents.find((agent) => agent.id === claudeCodeId)?.capabilities).toMatchObject({
      models: false,
      compact: false,
      contextUsage: false,
    });
    expect(
      await refusal(client.client.call("agents.models", { agent: claudeCodeId })),
    ).toMatchObject({ code: errorCode.unsupported });

    const project = await addProject(client);
    const session = await startSession(client, claudeCodeId, project);
    expect(await refusal(client.client.call("sessions.compact", { session }))).toMatchObject({
      code: errorCode.unsupported,
    });
    expect(
      await refusal(
        client.client.call("sessions.start", {
          project,
          agent: claudeCodeId,
          model: "any-model",
        }),
      ),
    ).toMatchObject({ code: errorCode.unsupported });
    expect(await sessionData(client, session)).toMatchObject({
      model: null,
      thinkingLevel: null,
      context: null,
    });
  });
});

describe("compacting", () => {
  test("a done session runs a turn with a manual compaction and no user item, and the follow-up queued during it then runs", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "model")).toBe("done");
    const from = client.events.length;

    expect(await client.client.call("sessions.compact", { session })).toEqual({});
    await client.client.call("sessions.send", {
      session,
      text: "silent follow-up",
      delivery: "queue",
    });
    await vi.waitFor(async () => {
      expect((await sessionData(client, session)).queue?.count).toBe(0);
      expect(states(client, session, from).at(-1)).toBe("done");
    }, waitOptions);

    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "compaction", "user"]);
    const compaction = items[2] as Compaction;
    expect(compaction).toMatchObject({ trigger: "manual", status: "done" });
    expect(compaction.tokensBefore).toBeGreaterThan(compaction.tokensAfter as number);
    expect(compaction.tokensAfter).toBe(contextUsed(0));
    expect(items[3]).toMatchObject({ kind: "user", text: "silent follow-up" });
    expect(await sessionData(client, session)).toMatchObject({
      state: "done",
      context: { used: contextUsed(0), limit: contextLimit },
    });
  });

  test("during a turn fails with session_busy, and on an idle session with invalid_params", async () => {
    await start();
    const client = await connect();
    const project = await addProject(client);
    const idle = await startSession(client, "fake", project);
    expect(await refusal(client.client.call("sessions.compact", { session: idle }))).toMatchObject({
      code: errorCode.invalidParams,
    });
    expect(await sessionData(client, idle)).toMatchObject({ state: "idle" });

    const working = await startSession(client, "fake", project);
    await slowWorking(client, working);
    expect(
      await refusal(client.client.call("sessions.compact", { session: working })),
    ).toMatchObject({ code: errorCode.sessionBusy });
    await client.client.call("sessions.stop", { session: working });
    expect(await compactions(client, working)).toEqual([]);
  });

  test("for a test adapter without compact fails with unsupported", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client, "pager");
    expect(await refusal(client.client.call("sessions.compact", { session }))).toMatchObject({
      code: errorCode.unsupported,
    });
  });

  test("in a project whose trust is ask, the trust request comes first and the compaction runs after the answer", async () => {
    const server = await start();
    const client = await connect();
    const project = await addProject(client, "ask");
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session, text: "silent" });
    await waitForOpenRequests(client, session);
    await client.client.call("sessions.stop", { session });
    expect(await sessionData(client, session)).toMatchObject({ state: "stopped" });
    const from = client.events.length;

    await client.client.call("sessions.compact", { session });
    const [request] = await waitForOpenRequests(client, session);
    expect(request?.details.kind).toBe("trust");
    await waitForState(client, session, "needs-you", from);
    expect(await compactions(client, session)).toEqual([]);
    expect(agentPids(server, session)).toEqual([]);

    await client.client.call("sessions.answer", {
      session,
      request: request?.request ?? "",
      answer: { kind: "trust", trusted: true },
    });
    expect(await waitForEnd(client, session, from)).toBe("done");
    expect(await compactions(client, session)).toMatchObject([
      { trigger: "manual", status: "done" },
    ]);
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("compact-slow stopped: the compaction is cancelled, the turn ends as stopped, and a queued follow-up waits", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    await client.client.call("sessions.send", { session, text: "compact-slow" });
    await waitForCompaction(client, session, "running");
    await client.client.call("sessions.send", {
      session,
      text: "silent follow-up",
      delivery: "queue",
    });

    await client.client.call("sessions.stop", { session });
    expect(await waitForEnd(client, session, 0)).toBe("stopped");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "compaction", "turn-end"]);
    expect(items[1]).toMatchObject({ trigger: "manual", status: "cancelled" });
    expect(items.at(-1)).toMatchObject({ outcome: "stopped" });
    expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
      { text: "silent follow-up" },
    ]);
    expect((await sessionData(client, session)).queue?.count).toBe(1);
  });

  test("auto-compact in a turn started by a message records an auto compaction", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "auto-compact")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "agent", "compaction", "agent"]);
    expect(items[2]).toMatchObject({ trigger: "auto", status: "done" });
  });

  test("compact-fail records the compaction as failed with its error, and the turn ends normally", async () => {
    await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "compact-fail")).toBe("done");
    const items = known(await timeline(client, session));
    expect(kinds(items)).toEqual(["user", "compaction"]);
    expect(items[1]).toMatchObject({
      trigger: "manual",
      status: "failed",
      error: compactionError,
    });
  });
});

describe("the context figure", () => {
  test("after a restart, the session holds the last figure, and the directory shows it after the new start", async () => {
    const first = await start();
    const client = await connect();
    const session = await startSession(client);
    expect(await turn(client, session, "model")).toBe("done");
    expect(await turn(client, session, "model")).toBe("done");
    const figure = { used: contextUsed(2), limit: contextLimit };
    expect((await sessionData(client, session)).context).toEqual(figure);
    await stop(first);

    await start();
    const again = await connect();
    expect((await sessionData(again, session)).context).toEqual(figure);
  });
});

describe("restart during compact-slow", () => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    test(`${signal}: at the next start the compaction is cancelled, the turn interrupted, and the model, level and context as before`, async () => {
      const server = await start();
      const client = await connect();
      const session = await startModelSession(client, "fake-large", "high");
      expect(await turn(client, session, "model")).toBe("done");
      const before = await sessionData(client, session);
      expect(before).toMatchObject({
        model: "fake-large",
        thinkingLevel: "high",
        context: { used: contextUsed(1), limit: contextLimit },
      });
      await client.client.call("sessions.send", { session, text: "compact-slow" });
      await waitForCompaction(client, session, "running");
      const [pid] = agentPids(server, session);

      server.child.kill(signal);
      const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
      if (signal === "SIGTERM") expect(code).toBe(0);
      await waitUntilGone(pid as number);

      const next = await start();
      expect(next.stderr()).toContain(
        `A manual compaction of session ${session} ended as cancelled`,
      );
      const again = await connect();
      const items = known(await timeline(again, session));
      expect(kinds(items)).toEqual(["user", "agent", "user", "compaction", "turn-end"]);
      expect(items[3]).toMatchObject({ trigger: "manual", status: "cancelled" });
      expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
      expect(await sessionData(again, session)).toMatchObject({
        state: "stopped",
        model: before.model,
        thinkingLevel: before.thinkingLevel,
        context: before.context,
      });
      expect(agentPids(next, session)).toEqual([]);
    });
  }
});

describe("migration 8", () => {
  test("a database at version 7 is backed up and migrated, and every session has no model, level or context", async () => {
    const old = await start("real-seven");
    await stop(old);
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const session = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const dbPath = join(dataDir, "server.db");
    const db = new DatabaseSync(dbPath);
    expect(db.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
    db.prepare(
      "INSERT INTO projects (id, name, path, trust) VALUES (?, 'project', ?, 'trusted')",
    ).run(project, folder);
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', '', 'done', 1, 1, 0)",
    ).run(session, project);
    db.close();

    const server = await start();
    expect(server.stderr()).toContain(
      "Running migration 8: add the model, the thinking level and the context figure to sessions",
    );
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v7-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(7);
    backup.close();

    const client = await connect();
    const data: SessionEntity["data"] = await sessionData(client, session);
    expect(data).toMatchObject({ state: "done", model: null, thinkingLevel: null, context: null });
    const migrated = new DatabaseSync(dbPath, { readOnly: true });
    expect(migrated.prepare("PRAGMA user_version").get()?.user_version).toBe(14);
    migrated.close();
  });
});
