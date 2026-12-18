import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { closingText, defaultText } from "../apps/server/src/claude-code-stand-in-scripts";
import { standInVersion } from "../apps/server/src/test-setups";
import {
  connectProtocolClient,
  killStartedServers,
  removeIsolatedEnvironment,
  startTestServer,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import type { TimelineItem } from "../apps/web/src/timeline/model";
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

describe("starting a session through a real server", () => {
  test("lists the agents, starts a Claude Code session, and refuses a start once Claude Code is missing", async () => {
    const home = join(folder.path, "home");
    const dataDir = join(folder.path, "data");
    const socketPath = join(dataDir, "server.sock");
    const projectFolder = join(home, "whale");
    await mkdir(projectFolder, { recursive: true });
    const startServer = async (setup: string): Promise<ServerProcess> => {
      const started = startTestServer(setup, ["run", "--data-dir", dataDir], {
        env: { HOME: home },
      });
      await started.waitForLog(/^Listening on /m);
      return started;
    };
    let server = await startServer("sessions");

    desktop = connectDesktop(socketPath, fastBackoff);
    const { source } = desktop;
    const connection = await live(desktop);

    const added = await source.addProject(await realpath(projectFolder));
    if (!added.ok) throw new Error(added.failure.message);
    const project = added.value.id;
    await until(
      () => source.getState()?.projects.some((entry) => entry.id === project) === true,
      "the project in the source",
    );

    const trusting = await connectProtocolClient(socketPath);
    try {
      await trusting.client.call("projects.setTrust", { project, trust: "trusted" });
    } finally {
      trusting.close();
    }

    const listed = await source.listAgents();
    if (!listed.ok) throw new Error(listed.failure.message);
    expect(listed.value).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "fake", state: "ready" }),
        expect.objectContaining({ id: "claudecode", state: "ready", version: standInVersion }),
      ]),
    );

    const started = await source.startSession({
      project,
      agent: "claudecode",
      text: "default",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    if (started.outcome !== "started") throw new Error(JSON.stringify(started));
    const session = started.session;
    const stateOf = () => source.getState()?.sessions.find((entry) => entry.id === session)?.state;
    await until(() => stateOf() !== undefined, "the session in the source");

    const items = new Map<string, TimelineItem>();
    const record = (item: TimelineItem) => {
      const before = items.get(item.id);
      if (!before || item.rev > before.rev) items.set(item.id, item);
    };
    source.subscribeTimeline(session, {
      item: record,
      reload: (page) => {
        items.clear();
        page.items.forEach(record);
      },
    });
    await until(
      () =>
        [...items.values()].some(
          (item) => item.kind === "agent" && !item.streaming && item.text === closingText,
        ),
      "the closing text",
    );
    await until(() => stateOf() === "done", "the session to be done");
    const ordered = [...items.values()].sort((a, b) => a.seq - b.seq);
    expect(ordered[0]).toMatchObject({ kind: "user", text: "default" });
    expect(ordered.map((item) => item.kind)).toEqual(
      expect.arrayContaining(["thinking", "agent", "tool"]),
    );
    expect(
      ordered.some((item) => item.kind === "agent" && item.text === defaultText.join("")),
    ).toBe(true);
    expect(desktop.outcomesOf("sessions.start")).toHaveLength(1);
    expect(desktop.outcomesOf("sessions.send")).toHaveLength(1);

    server.child.kill("SIGTERM");
    await server.exited;
    server = await startServer("claude-code-missing");
    await live(desktop, connection);

    const refused = await source.startSession({
      project,
      agent: "claudecode",
      text: "default",
      mode: null,
      model: null,
      thinkingLevel: null,
    });
    expect(refused).toMatchObject({
      outcome: "not-started",
      failure: { code: "agent_unavailable" },
    });
    expect(source.getState()?.sessions.map((entry) => entry.id)).toEqual([session]);
    expect(desktop.outcomesOf("sessions.start")).toHaveLength(2);
    expect(desktop.outcomesOf("sessions.send")).toHaveLength(1);
  }, 120_000);
});
