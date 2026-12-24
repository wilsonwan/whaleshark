import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { standInModels } from "../apps/server/src/claude-code-stand-in-scripts";
import { compactionError, modelText } from "../apps/server/src/fake-scripts";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
} from "../apps/server/src/test-support";
import {
  alreadySentText,
  leftQueueText,
  queueFullText,
} from "../apps/web/src/sessions/project-actions";
import type { Session } from "../apps/web/src/sessions/model";
import type { TimelineItem } from "../apps/web/src/timeline/model";
import { connectDesktop, live, until, type Desktop } from "./desktop-support";

let folder: { path: string; remove: () => Promise<void> };
let desktop: Desktop | undefined;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  desktop?.close();
  desktop = undefined;
  killStartedServers();
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

const wait = 60_000;

async function setUp(stepMs = 500) {
  const home = join(folder.path, "home");
  const dataDir = join(folder.path, "data");
  const projectFolder = join(home, "whale");
  await mkdir(projectFolder, { recursive: true });
  const server = startTestServer("sessions", ["run", "--data-dir", dataDir], {
    env: { HOME: home, WHALESHARK_FAKE_PACED: "0", WHALESHARK_FAKE_STEP_MS: String(stepMs) },
  });
  await server.waitForLog(/^Listening on /m);
  desktop = connectDesktop(join(dataDir, "server.sock"));
  const { source } = desktop;
  await live(desktop);
  const added = await source.addProject(await realpath(projectFolder));
  if (!added.ok) throw new Error(added.failure.message);
  const project = added.value.id;
  await until(
    () => source.getState()?.projects.some((entry) => entry.id === project) === true,
    "the project in the source",
  );
  const trusted = await source.setProjectTrust(project, "trusted");
  if (!trusted.ok) throw new Error(trusted.failure.message);

  const changes: Session[] = [];
  source.subscribe((change) => changes.push(...change.sessions));

  const start = async (text: string, model: string | null = null, level: string | null = null) => {
    const started = await source.startSession({
      project,
      agent: "fake",
      text,
      mode: null,
      model,
      thinkingLevel: level,
    });
    if (started.outcome !== "started") throw new Error(JSON.stringify(started));
    const session = started.session;
    await until(
      () => source.getState()?.sessions.some((entry) => entry.id === session) === true,
      "the session in the source",
    );
    return session;
  };
  const entry = (session: string) =>
    source.getState()?.sessions.find((candidate) => candidate.id === session);

  const items = new Map<string, TimelineItem>();
  const record = (item: TimelineItem) => {
    const before = items.get(item.id);
    if (!before || item.rev > before.rev) items.set(item.id, item);
  };
  const follow = (session: string) =>
    source.subscribeTimeline(session, {
      item: record,
      reload: (page) => {
        items.clear();
        page.items.forEach(record);
      },
    });
  const timeline = () => [...items.values()].sort((a, b) => a.seq - b.seq);
  const users = () => timeline().flatMap((item) => (item.kind === "user" ? [item.text] : []));
  const said = (text: string) =>
    timeline().some((item) => item.kind === "agent" && !item.streaming && item.text === text);
  const queue = async (session: string) => {
    const outcome = await source.queue(session);
    if (!outcome.ok) throw new Error(outcome.failure.message);
    return outcome.value;
  };
  const ok = (outcome: { ok: boolean }) => expect(outcome).toEqual({ ok: true, value: undefined });
  return { source, changes, start, entry, follow, timeline, users, said, queue, ok };
}

describe("the queue, models and compaction through a real server", () => {
  test("starts with a model and level, steers and queues during steps, removes an entry, switches the model and compacts", async () => {
    const { source, changes, start, entry, follow, timeline, users, said, queue, ok } =
      await setUp(200);

    const agents = await source.listAgents();
    if (!agents.ok) throw new Error(agents.failure.message);
    expect(agents.value.find((agent) => agent.id === "fake")?.capabilities).toEqual({
      steer: true,
      models: true,
      compact: true,
      contextUsage: true,
      commands: true,
      images: true,
      files: true,
      limits: true,
      limitStop: true,
      spendReset: true,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      audio: false,
      sideChat: false,
    });
    expect(agents.value.find((agent) => agent.id === "claudecode")?.capabilities).toEqual({
      steer: true,
      models: true,
      compact: true,
      contextUsage: true,
      commands: true,
      images: true,
      files: true,
      limits: true,
      limitStop: true,
      spendReset: false,
      subagents: true,
      stopSubagent: true,
      relayedServers: true,
      audio: false,
      sideChat: true,
    });

    expect(await source.listModels("fake")).toEqual({
      ok: true,
      value: [
        { id: "fake-small", name: "Fake small", description: null, isDefault: false, levels: [] },
        {
          id: "fake-large",
          name: "Fake large",
          description: "The larger of the fake agent's two models",
          isDefault: true,
          levels: [
            { id: "low", name: "Low" },
            { id: "medium", name: "Medium" },
            { id: "high", name: "High" },
          ],
          defaultLevel: "medium",
        },
      ],
    });
    expect(await source.listModels("claudecode")).toMatchObject({
      ok: true,
      value: standInModels.slice(1).map((model) => ({
        id: model.value,
        name: model.displayName,
        isDefault: model.value === "stand-in-large",
      })),
    });

    const session = await start("steps", "fake-large", "high");
    follow(session);
    await until(
      () => entry(session)?.model === "fake-large" && entry(session)?.thinkingLevel === "high",
      "the model and level the session started with",
      wait,
    );

    ok(await source.send(session, "left", "steer"));
    await until(
      () => changes.some((change) => change.id === session && change.queue.count === 1),
      "the steered message in the queue summary",
      wait,
    );
    ok(await source.send(session, "silent", "queue"));
    ok(await source.send(session, "model", "queue"));
    const followUps = async () =>
      (await queue(session)).filter((queued) => queued.kind === "follow-up");
    const waiting = await followUps();
    expect(waiting.map((queued) => queued.text)).toEqual(["silent", "model"]);

    const removed = waiting[0]!;
    const version = entry(session)!.queue.version;
    ok(await source.unqueue(session, removed.id));
    await until(() => entry(session)!.queue.version > version, "the queue version to change", wait);
    expect((await followUps()).map((queued) => queued.text)).toEqual(["model"]);
    expect(await source.unqueue(session, removed.id)).toEqual({
      ok: false,
      failure: { code: "not_found", message: leftQueueText },
    });

    await until(() => said("Steered: left"), "the steered reply", wait);
    await until(
      () => said(modelText("fake-large", "high")),
      "the queued message to run with the started model",
      wait,
    );
    await until(
      () => entry(session)?.state === "done" && entry(session)?.queue.count === 0,
      "the session to be done with an empty queue",
      wait,
    );
    expect(users()).toEqual(["steps", "left", "model"]);

    ok(await source.setModel(session, "fake-small", null));
    await until(
      () => entry(session)?.model === "fake-small" && entry(session)?.thinkingLevel === null,
      "the switched model",
      wait,
    );
    ok(await source.send(session, "model", "start"));
    await until(() => said(modelText("fake-small", null)), "the agent to run the new model", wait);
    await until(() => entry(session)?.state === "done", "the session to be done", wait);

    const refused = await source.setModel(session, "refuse-fake", null);
    expect(refused).toMatchObject({ ok: false, failure: { code: "model_unavailable" } });
    expect(!refused.ok && refused.failure.message).toBeTruthy();
    expect(entry(session)).toMatchObject({ model: "fake-small", thinkingLevel: null });
    ok(await source.setModel(session, "fake-large", "low"));
    await until(
      () => entry(session)?.model === "fake-large" && entry(session)?.thinkingLevel === "low",
      "the switched level",
      wait,
    );

    await until(() => entry(session)?.context != null, "the context figure", wait);
    const before = entry(session)!.context!;
    expect(before.limit).toBeGreaterThan(0);
    ok(await source.compact(session));
    await until(
      () =>
        timeline().some(
          (item) => item.kind === "compaction" && item.status === "done" && !item.automatic,
        ),
      "the compaction to be done",
      wait,
    );
    const compacted = timeline().find((item) => item.kind === "compaction");
    expect(compacted).toMatchObject({
      status: "done",
      automatic: false,
      tokensBefore: expect.any(Number),
      tokensAfter: expect.any(Number),
    });
    if (compacted?.kind !== "compaction" || compacted.status !== "done") throw new Error();
    expect(compacted.tokensAfter!).toBeLessThan(compacted.tokensBefore!);
    await until(
      () => entry(session)?.state === "done" && entry(session)!.context!.used < before.used,
      "the figure to drop",
      wait,
    );

    ok(await source.send(session, "slow", "start"));
    await until(() => entry(session)?.state === "working", "the turn to run", wait);
    expect(await source.compact(session)).toMatchObject({
      ok: false,
      failure: { code: "session_busy" },
    });
    ok(await source.stop(session));
    await until(() => entry(session)?.state === "stopped", "the turn to stop", wait);

    ok(await source.send(session, "auto-compact", "start"));
    await until(
      () =>
        timeline().some(
          (item) => item.kind === "compaction" && item.automatic && item.status === "done",
        ),
      "the automatic compaction",
      wait,
    );
    await until(() => entry(session)?.state === "done", "the session to be done", wait);
    ok(await source.send(session, "compact-fail", "start"));
    await until(
      () =>
        timeline().some(
          (item) =>
            item.kind === "compaction" &&
            item.status === "failed" &&
            item.error === compactionError,
        ),
      "the failed compaction",
      wait,
    );
  }, 180_000);

  test("a steered message the agent does not take cannot be removed, becomes a follow-up when the turn is stopped, and the queue holds twenty", async () => {
    const { source, entry, start, queue, ok } = await setUp();
    const session = await start("deaf-steer");
    await until(() => entry(session)?.state === "working", "the turn to run", wait);

    ok(await source.send(session, "silent", "queue"));
    ok(await source.send(session, "left", "steer"));
    const [first, steer] = await queue(session);
    expect(first).toMatchObject({ kind: "follow-up", text: "silent" });
    expect(steer).toMatchObject({ kind: "steer", text: "left" });
    expect(await source.unqueue(session, steer!.id)).toEqual({
      ok: false,
      failure: { code: "already_sent", message: alreadySentText },
    });

    for (let count = 3; count <= 20; count++) {
      ok(await source.send(session, "silent", "queue"));
    }
    expect(await source.send(session, "one too many", "queue")).toEqual({
      ok: false,
      failure: { code: "queue_full", message: queueFullText },
    });
    expect(entry(session)!.queue.count).toBe(20);

    ok(await source.stop(session));
    await until(() => entry(session)?.state === "stopped", "the turn to stop", wait);
    const waiting = await queue(session);
    expect(waiting).toHaveLength(20);
    expect(waiting.every((queued) => queued.kind === "follow-up")).toBe(true);
    expect(waiting.map((queued) => queued.text).slice(0, 2)).toEqual(["left", "silent"]);
    expect(entry(session)!.queue.count).toBe(20);
  }, 120_000);
});
