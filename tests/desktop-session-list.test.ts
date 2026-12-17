import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import { connectDesktop, fastBackoff, live, until, type Desktop } from "./desktop-support";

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

const done = { ok: true, value: undefined };
const minute = 60_000;

describe("the session list through a real server", () => {
  test("marks seen, renames, pins, snoozes, archives, pages, searches, refreshes after a restart and unarchives", async () => {
    const home = join(folder.path, "home");
    const dataDir = join(folder.path, "data");
    const projectFolder = join(home, "whale");
    await mkdir(projectFolder, { recursive: true });
    const startServer = async (): Promise<ServerProcess> => {
      const started = startTestServer("sessions", ["run", "--data-dir", dataDir], {
        env: { HOME: home },
      });
      await started.waitForLog(/^Listening on /m);
      return started;
    };
    let server = await startServer();
    desktop = connectDesktop(join(dataDir, "server.sock"), fastBackoff);
    const { source } = desktop;
    const connection = await live(desktop);

    const added = await source.addProject(await realpath(projectFolder));
    if (!added.ok) throw new Error(added.failure.message);
    const project = added.value.id;
    expect(await source.setProjectTrust(project, "trusted")).toEqual(done);

    const agents = await source.listAgents();
    if (!agents.ok) throw new Error(agents.failure.message);
    const fakeName = agents.value.find((agent) => agent.id === "fake")?.name;

    const started = await source.startSession({
      project,
      agent: "fake",
      text: "default",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    if (started.outcome !== "started") throw new Error(JSON.stringify(started));
    const id = started.session;
    const entry = () => source.getState()?.sessions.find((session) => session.id === id);

    await until(() => entry()?.state === "done", "the turn to settle");
    await until(() => entry()?.unread === true, "the session to be unread");
    expect(entry()?.agentName).toBe(fakeName);

    expect(await source.markSeen(id)).toEqual(done);
    expect(entry()?.unread).toBe(true);
    const stopFollowing = source.subscribeTimeline(id, { item: () => {}, reload: () => {} });
    await until(
      () =>
        desktop!.outcomesOf("timeline.subscribe").some((outcome) => outcome.outcome === "result"),
      "the timeline followed",
    );

    expect(await source.markSeen(id)).toEqual(done);
    await until(() => entry()?.unread === false, "the session to be read");

    expect(await source.rename(id, "  e2e renamed  ")).toEqual(done);
    await until(() => entry()?.title === "e2e renamed", "the new title");

    expect(await source.pin(id)).toEqual(done);
    await until(() => entry()?.pinnedAt !== null, "the pin");

    const wakeAt = Date.now() + minute;
    expect(await source.snooze(id, wakeAt)).toEqual(done);
    await until(() => entry()?.snoozedUntil === wakeAt, "the snooze");
    expect(await source.wake(id)).toEqual(done);
    await until(() => entry()?.snoozedUntil === null, "the wake");

    expect(await source.archive(id)).toEqual(done);
    await until(() => entry()?.archivedAt != null, "the session to be archived");
    await until(() => source.getState()?.archivedCount === 1, "the archived count of 1");
    expect(entry()?.pinnedAt).toBeNull();

    source.loadArchived();
    await until(() => source.getState()?.archived.loaded === true, "the drawer's first page");
    expect(source.getState()?.archived.sessions.map((session) => session.id)).toEqual([id]);
    expect(source.getState()?.archived.more).toBe(false);

    const found = await source.searchArchived("renamed");
    expect(found?.ok && found.value.map((session) => session.id)).toEqual([id]);
    const missed = await source.searchArchived("nothing like it");
    expect(missed).toEqual({ ok: true, value: [] });

    source.retain([id]);
    server.child.kill("SIGTERM");
    await server.exited;
    server = await startServer();
    await live(desktop, connection);
    await until(
      () => desktop!.outcomesOf("sessions.get").some((outcome) => outcome.outcome === "result"),
      "the open archived session read again",
    );
    const refreshed = desktop.outcomesOf("sessions.get").at(-1);
    expect(refreshed).toMatchObject({
      outcome: "result",
      result: { sessions: [{ id, data: { archivedAt: expect.any(Number) } }], missing: [] },
    });
    expect(entry()).toMatchObject({ title: "e2e renamed", archivedAt: expect.any(Number) });
    expect(source.getState()?.archived.loaded).toBe(false);
    expect(source.getState()?.archivedCount).toBe(1);

    expect(await source.unarchive(id)).toEqual(done);
    await until(() => entry()?.archivedAt === null, "the session to be unarchived");
    await until(() => source.getState()?.archivedCount === 0, "the archived count of 0");
    stopFollowing();
  }, 120_000);
});
