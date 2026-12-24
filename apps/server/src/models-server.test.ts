import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode, type KnownItem } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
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
  known,
  kinds,
  refusal,
  root,
  start,
  startSession,
  states,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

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
  project: string,
  model: string,
  thinkingLevel?: string,
): Promise<string> {
  const params =
    thinkingLevel === undefined
      ? { project, agent: "fake", model }
      : { project, agent: "fake", model, thinkingLevel };
  return (await client.client.call("sessions.start", params)).session.id;
}

async function slowWorking(client: ProtocolClient, session: string): Promise<void> {
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
}

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;
  let client: ProtocolClient;
  let project: string;

  beforeAll(async () => {
    server = await start();
    client = await connect();
    project = await addProject(client);
  });

  const open = (agent = "fake") => startSession(client, agent, project);
  const openWithModel = (model: string, thinkingLevel?: string) =>
    startModelSession(client, project, model, thinkingLevel);

  test("agents.models lists the fake's two models, fake-large the default with three levels, and is unsupported for an agent that declares none", async () => {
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
    expect(await refusal(client.client.call("agents.models", { agent: "pager" }))).toMatchObject({
      code: errorCode.unsupported,
    });
  });

  test("a model at start is held by the session and reaches the fake, and with none the session holds none", async () => {
    const chosen = await openWithModel("fake-large", "high");
    expect(await sessionData(client, chosen)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "high",
    });
    expect(await turn(client, chosen, "model")).toBe("done");
    expect(await lastAgentText(client, chosen)).toBe(modelText("fake-large", "high"));

    const plain = await open();
    expect(await sessionData(client, plain)).toMatchObject({ model: null, thinkingLevel: null });
    expect(await turn(client, plain, "model")).toBe("done");
    expect(await lastAgentText(client, plain)).toBe(modelText(null, null));
  });

  test("a start with a level its model lacks is model_unavailable, and a level without a model invalid_params, and neither makes a session", async () => {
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
    expect(
      await refusal(
        client.client.call("sessions.start", { project, agent: "fake", thinkingLevel: "high" }),
      ),
    ).toMatchObject({ code: errorCode.invalidParams });
    expect(await sessionCount(client)).toBe(before);
  });

  test("switching to fake-small during slow: the fake switches, the directory shows it, and the turn goes on", async () => {
    const session = await openWithModel("fake-large", "high");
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

  test("switching the model of a session with no agent open is stored at once, and the next send opens the fake with it", async () => {
    const session = await open();
    await client.client.call("sessions.setModel", {
      session,
      model: "fake-large",
      thinkingLevel: "low",
    });
    expect(await sessionData(client, session)).toMatchObject({
      model: "fake-large",
      thinkingLevel: "low",
    });
    expect(agentPids(server, session)).toEqual([]);

    expect(await turn(client, session, "model")).toBe("done");
    expect(await lastAgentText(client, session)).toBe(modelText("fake-large", "low"));
    expect(agentPids(server, session)).toHaveLength(1);
  });

  test("switching to a model or level outside the list fails with model_unavailable, a level with no model with invalid_params, and the stored model stays", async () => {
    const session = await openWithModel("fake-large", "high");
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

  test("switching while the fake's process ends before it answers fails with agent_unavailable, and the stored model stays", async () => {
    const session = await openWithModel("fake-large", "high");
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

  test("compacting a done session runs a turn with a manual compaction and no user item, and the follow-up queued during it then runs", async () => {
    const session = await open();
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

  test("compacting fails with invalid_params on an idle session, session_busy during a turn, and unsupported for an adapter without compact", async () => {
    const idle = await open();
    expect(await refusal(client.client.call("sessions.compact", { session: idle }))).toMatchObject({
      code: errorCode.invalidParams,
    });
    expect(await sessionData(client, idle)).toMatchObject({ state: "idle" });

    const working = await open();
    await slowWorking(client, working);
    expect(
      await refusal(client.client.call("sessions.compact", { session: working })),
    ).toMatchObject({ code: errorCode.sessionBusy });
    await client.client.call("sessions.stop", { session: working });
    expect(await compactions(client, working)).toEqual([]);

    const pager = await open("pager");
    expect(await refusal(client.client.call("sessions.compact", { session: pager }))).toMatchObject(
      { code: errorCode.unsupported },
    );
  });

  test("compacting in a project whose trust is ask, the trust request comes first and the compaction runs after the answer", async () => {
    const path = join(root, "ask");
    mkdirSync(path);
    writeFileSync(join(path, "AGENTS.md"), "Whistle while you work.");
    const asking = (await client.client.call("projects.add", { path })).project.id;
    const session = await startSession(client, "fake", asking);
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
    const session = await open();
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

  test("a compaction the agent runs in a turn is recorded: auto-compact as auto and done, compact-fail as failed with its error while the turn ends normally", async () => {
    const auto = await open();
    expect(await turn(client, auto, "auto-compact")).toBe("done");
    const autoItems = known(await timeline(client, auto));
    expect(kinds(autoItems)).toEqual(["user", "agent", "compaction", "agent"]);
    expect(autoItems[2]).toMatchObject({ trigger: "auto", status: "done" });

    const failing = await open();
    expect(await turn(client, failing, "compact-fail")).toBe("done");
    const failedItems = known(await timeline(client, failing));
    expect(kinds(failedItems)).toEqual(["user", "compaction"]);
    expect(failedItems[1]).toMatchObject({
      trigger: "manual",
      status: "failed",
      error: compactionError,
    });
  });
});

describe("on a server of its own", () => {
  useSessionServers();

  test("switching to a model the fake refuses fails with model_unavailable and its text, and the stored model stays", async () => {
    await start("refusing-model");
    const client = await connect();
    const session = await startModelSession(client, await addProject(client), "fake-small");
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

  test("switching the model twice at once: one runs and the other is session_busy, while a mode switch at the same moment succeeds", async () => {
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

  test("a server killed during compact-slow: at the next start the compaction is cancelled, the turn interrupted, and the model, level and context as before", async () => {
    const server = await start();
    const client = await connect();
    const session = await startModelSession(client, await addProject(client), "fake-large", "high");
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

    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);

    const next = await start();
    expect(next.stderr()).toContain(`A manual compaction of session ${session} ended as cancelled`);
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
});
