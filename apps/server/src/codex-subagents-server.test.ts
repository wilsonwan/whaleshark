import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { releaseFileName, subagentOutput, subagentSecretText } from "./codex-stand-in-scripts.ts";
import type { ServerProcess } from "./test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  home,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

vi.setConfig({ testTimeout: 60000 });
useSessionServers("all");

let server: ServerProcess | undefined;
let project = "";

beforeEach(() => rmSync(join(home, ".codex-stand-in", releaseFileName), { force: true }));

async function open() {
  if (!server) {
    server = await start("codex");
    project = await addProject(await connect());
  }
  const client = await connect();
  const session = await startSession(client, "codex", project);
  await client.client.call("timeline.subscribe", { session });
  const items = async (from = client) => known(await timeline(from, session));
  const children = async (from = client) =>
    (await items(from)).filter((i) => i.kind === "subagent");
  const release = () => writeFileSync(join(home, ".codex-stand-in", releaseFileName), "");
  const play = (script: string) => turn(client, session, script);
  const stopChild = (item: string) =>
    refusal(client.client.call("sessions.stopSubagent", { session, item }));
  const log = () => readFileSync(join(dataDir, "logs", "agents.log"), "utf8");
  return { client, server, session, items, children, play, release, stopChild, log };
}

test("early child updates are replayed in order, including a nested spawn and distinct receivers", async () => {
  const { play, client, items, children, log, server } = await open();
  expect(await play("subagents")).toBe("done");
  const tasks = await children();
  expect(tasks).toMatchObject([
    {
      name: "explorer",
      depth: 1,
      status: "done",
      progress: { toolUses: 2, lastTool: "spawnAgent", tokens: 120, summary: null },
      resultCut: true,
    },
    { depth: 1, status: "stopped", result: null, progress: null },
    { depth: 2, status: "done", result: null },
  ]);
  expect(tasks[0]?.result).toBe("🐋".repeat(15999) + "…");
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    { status: "done", tool: { name: "wait" } },
    { status: "done", tool: { name: "spawnAgent" } },
  ]);
  expect(await children(await connect())).toEqual(tasks);
  const visible = JSON.stringify([client.events, await items()]) + log() + server.stderr();
  for (const text of [
    "first-child",
    "second-child",
    "inner-child",
    subagentOutput.trim(),
    subagentSecretText,
  ])
    expect(visible.includes(text)).toBe(false);
});

test("an idle child's later figures and end reach a reconnected client on the same item", async () => {
  const { play, children, release, stopChild, session } = await open();
  expect(await play("subagent-after-turn")).toBe("done");
  const first = (await children())[0]!;
  expect(first.status).toBe("running");
  expect(await stopChild(first.id)).toMatchObject({ code: errorCode.unsupported });
  const again = await connect();
  await again.client.call("timeline.subscribe", { session });
  release();
  await vi.waitFor(
    async () =>
      expect(await children(again)).toMatchObject([
        { id: first.id, seq: first.seq, status: "done", progress: { tokens: 120, toolUses: 1 } },
      ]),
    { timeout: 10000 },
  );
  expect((await children())[0]!.rev).toBeGreaterThan(first.rev);
  expect(JSON.stringify(again.events)).not.toContain("idle-child");
});

test("Codex output ending retires the idle child before the session is resumed", async () => {
  const { play, children } = await open();
  expect(await play("subagent-after-turn")).toBe("done");
  const first = (await children())[0]!;
  expect(first.status).toBe("running");
  expect(await play("exit")).toBe("done");
  await vi.waitFor(
    async () => expect(await children()).toMatchObject([{ id: first.id, status: "stopped" }]),
    { timeout: 10000 },
  );
  expect(await play("subagent")).toBe("done");
  expect(await children()).toMatchObject([{ id: first.id, status: "stopped" }, { status: "done" }]);
});

test("restart ignores the old activity and child turn but shows a fresh run on the same thread", async () => {
  const { session, children, play, release } = await open();
  const pending = play("subagent-check");
  await vi.waitFor(async () => expect(await children()).toHaveLength(1), { timeout: 10000 });
  release();
  expect(await pending).toBe("done");
  const [first] = await children();
  expect(first).toMatchObject({ status: "done", result: "OK" });
  await stop(server!);
  server = await start("codex");
  const client = await connect();
  await client.client.call("timeline.subscribe", { session });
  expect(await turn(client, session, "activity-resume")).toBe("done");
  const after = await children(client);
  expect(after).toHaveLength(2);
  expect(after[0]).toEqual(first);
  expect(after[1]).toMatchObject({ status: "done", result: "new answer" });
  expect(after[1]!.id).not.toBe(first!.id);
});
