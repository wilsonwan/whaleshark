import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { closingMessage } from "../apps/server/src/fake-scripts";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ProtocolClient,
  type ServerProcess,
} from "../apps/server/src/test-support";
import type { TimelineItem, TimelinePage } from "../apps/web/src/timeline/model";
import { connectDesktop, fastBackoff, live, until, type Desktop } from "./desktop-support";

let folder: { path: string; remove: () => Promise<void> };
let desktop: Desktop | undefined;
let client: ProtocolClient | undefined;

beforeEach(async () => {
  folder = await temporaryFolder();
});
afterEach(async () => {
  desktop?.close();
  desktop = undefined;
  client?.close();
  client = undefined;
  killStartedServers();
  await folder.remove();
});
afterAll(removeIsolatedEnvironment);

function recordTimeline() {
  const received: TimelineItem[] = [];
  const reloads: TimelinePage[] = [];
  return {
    received,
    reloads,
    listener: {
      item: (item: TimelineItem) => received.push(item),
      reload: (page: TimelinePage) => reloads.push(page),
    },
    latest(): TimelineItem[] {
      const byId = new Map<string, TimelineItem>();
      for (const item of received) {
        const before = byId.get(item.id);
        if (!before || item.rev > before.rev) byId.set(item.id, item);
      }
      return [...byId.values()].sort((a, b) => a.seq - b.seq);
    },
  };
}

describe("sessions through a real server", () => {
  test("lists a session, follows its timeline live, sends and stops, catches up and reloads", async () => {
    const home = join(folder.path, "home");
    const dataDir = join(folder.path, "data");
    const socketPath = join(dataDir, "server.sock");
    const projectFolder = join(home, "whale");
    await mkdir(projectFolder, { recursive: true });
    const startServer = async (): Promise<ServerProcess> => {
      const started = startTestServer("sessions", ["run", "--data-dir", dataDir], {
        env: { HOME: home, WHALESHARK_FAKE_PACED: "0" },
      });
      await started.waitForLog(/^Listening on /m);
      return started;
    };
    let server = await startServer();

    client = await connectProtocolClient(socketPath);
    const { project } = await client.client.call("projects.add", {
      path: await realpath(projectFolder),
    });
    await client.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
    const { session: started } = await client.client.call("sessions.start", {
      project: project.id,
      agent: "fake",
    });
    const session = started.id;

    desktop = connectDesktop(socketPath, fastBackoff);
    const { source } = desktop;
    let connection = await live(desktop);
    const stateOf = () => source.getState()?.sessions.find((entry) => entry.id === session)?.state;
    await until(() => stateOf() !== undefined, "the session in the source");
    expect(source.getState()?.sessions).toMatchObject([
      { id: session, project: project.id, state: "idle", title: "" },
    ]);

    const timeline = recordTimeline();
    source.subscribeTimeline(session, timeline.listener);
    await until(() => timeline.reloads.length > 0, "the first delivery");
    expect(timeline.reloads).toEqual([{ items: [], hasOlder: false }]);
    expect(desktop.outcomesOf("timeline.subscribe").at(-1)).toMatchObject({
      outcome: "result",
      result: { reset: true },
    });

    expect(await source.send(session, "default", "start")).toEqual({ ok: true, value: undefined });
    await until(() => stateOf() === "done", "the session to be done");
    await until(
      () =>
        timeline
          .latest()
          .some((item) => item.kind === "agent" && !item.streaming && item.text === closingMessage),
      "the closing message",
    );
    const fetched = await source.fetchTimeline(session);
    expect(timeline.latest()).toEqual(fetched.items);
    const kinds = new Set(timeline.latest().map((item) => item.kind));
    expect(kinds).toContain("thinking");
    expect(kinds).toContain("agent");
    expect(kinds).toContain("tool");
    const tools = timeline
      .latest()
      .flatMap((item) => (item.kind === "tool" ? [item.tool.kind] : []));
    expect(tools).toEqual(expect.arrayContaining(["command", "edit"]));
    expect(timeline.reloads).toHaveLength(1);

    const streamingMessage = () =>
      timeline
        .latest()
        .findLast((item) => item.kind === "agent" && item.text.startsWith("Working"));
    expect(await source.send(session, "slow", "start")).toEqual({ ok: true, value: undefined });
    await until(() => streamingMessage()?.kind === "agent", "the slow message");
    const slowId = streamingMessage()!.id;
    const textOf = () => {
      const item = timeline.latest().find((entry) => entry.id === slowId);
      return item?.kind === "agent" ? item.text : "";
    };
    desktop.dropSocket();
    connection = await live(desktop, connection);
    const reconnected = connection;
    await until(() => {
      const newest = desktop!.outcomesOf("timeline.subscribe").at(-1);
      return newest?.outcome === "result" && newest.connection === reconnected;
    }, "the timeline subscription on the new connection");
    expect(desktop.outcomesOf("timeline.subscribe").at(-1)).toMatchObject({
      outcome: "result",
      connection,
      result: { reset: false },
    });
    const lengthAfterCatchUp = textOf().length;
    await until(() => textOf().length > lengthAfterCatchUp, "the text to grow after the catch-up");
    expect(timeline.reloads).toHaveLength(1);

    expect(await source.stop(session)).toEqual({ ok: true, value: undefined });
    await until(() => stateOf() === "stopped", "the session to be stopped");
    await until(
      () =>
        timeline.latest().some((item) => item.kind === "turn-end" && item.outcome === "stopped"),
      "the stopped turn end",
    );

    expect(await source.send(session, "slow", "start")).toEqual({ ok: true, value: undefined });
    await until(() => stateOf() === "working", "the session to work");
    await until(
      () => streamingMessage() !== undefined && streamingMessage()!.id !== slowId,
      "the second slow message",
    );
    server.child.kill("SIGTERM");
    await server.exited;
    server = await startServer();
    await live(desktop, connection);
    await until(() => timeline.reloads.length === 2, "the reload after the restart");
    expect(timeline.reloads[1]!.items.at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "interrupted",
    });
    await until(() => stateOf() === "stopped", "the session to be stopped after the restart");
  }, 120_000);
});
