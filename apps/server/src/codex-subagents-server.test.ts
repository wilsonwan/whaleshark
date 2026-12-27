import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { releaseFileName, subagentOutput, subagentSecretText } from "./codex-stand-in-scripts.ts";
import { WorkWatch } from "./self-update/work.ts";
import type { ServerProcess } from "./test-support.ts";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  home,
  known,
  refusal,
  socketPath,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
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

test("a slow turn survives when the previous background command keeps running", async () => {
  const { client, session, play, items } = await open();
  expect(await play("background-keeps")).toBe("done");
  await vi.waitFor(async () =>
    expect((await entityData(client, "session", session)).background).toHaveLength(1),
  );
  await client.client.call("sessions.send", { session, text: "background-stop" });
  await vi.waitFor(async () =>
    expect((await items()).filter((item) => item.kind === "tool")).toHaveLength(2),
  );
  await client.client.call("sessions.stop", { session });
  expect(await play("after-stop")).toBe("done");
});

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

test("failure and closure settle independently and a late report cannot change the end", async () => {
  const { play, children, client, log } = await open();
  expect(await play("subagent-fail")).toBe("done");
  expect(await children()).toMatchObject([
    { status: "failed", error: "The subagent failed", result: null },
    { status: "stopped", result: "late report" },
  ]);
  expect(JSON.stringify(client.events) + log()).not.toContain("private child failure");
});

test("an update waits for a child that outlives its turn", async ({ onTestFinished }) => {
  const { client, play, children, release, stopChild, session } = await open();
  const watch = new WorkWatch(socketPath);
  onTestFinished(() => watch.close());
  const background = async () => (await entityData(client, "session", session)).background ?? [];
  expect(await play("subagent-after-turn")).toBe("done");
  const first = (await children())[0]!;
  expect(first.status).toBe("running");
  expect(await stopChild(first.id)).toMatchObject({ code: errorCode.unsupported });
  expect((await watch.look()).kind).toBe("busy");
  const works = await background();
  expect(works).toMatchObject([{ id: first.id, kind: "subagent", item: first.id, canStop: false }]);
  expect(
    await refusal(client.client.call("sessions.stopBackground", { session, id: works[0]!.id })),
  ).toMatchObject({ code: errorCode.unsupported });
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
  expect(await background()).toEqual([]);
  expect((await watch.look()).kind).toBe("idle");
  expect(JSON.stringify(again.events)).not.toContain("idle-child");
});

test("refusing a child stop leaves both children and the parent alone until they finish", async () => {
  const { client, children, items, release, stopChild, log, session } = await open();
  await client.client.call("sessions.send", { session, text: "subagent-stop" });
  await vi.waitFor(async () => expect(await children()).toHaveLength(2), { timeout: 10000 });
  const first = (await children())[0]!;
  expect(await stopChild(first.id)).toMatchObject({ code: errorCode.unsupported });
  expect(await stopChild("unknown")).toMatchObject({ code: errorCode.notFound });
  expect(
    log()
      .split("\n")
      .filter((line) => line.includes(session)),
  ).not.toContainEqual(expect.stringContaining("turn/interrupt"));
  expect((await children()).map((i) => i.status)).toEqual(["running", "running"]);
  release();
  await waitForState(client, session, "done");
  expect((await children()).map((i) => i.status)).toEqual(["done", "done"]);
  expect((await items()).at(-1)).toMatchObject({ text: "Both finished." });
});

test("Codex output ending retires the idle child before the session is resumed", async () => {
  const { client, session, play, children } = await open();
  expect(await play("background-keeps")).toBe("done");
  expect(await play("subagent-after-turn")).toBe("done");
  const first = (await children())[0]!;
  expect(first.status).toBe("running");
  expect((await entityData(client, "session", session)).background).toMatchObject([
    { kind: "command", canStop: true },
    { kind: "subagent", item: first.id, canStop: false },
  ]);
  expect(await play("exit")).toBe("done");
  await vi.waitFor(
    async () => expect(await children()).toMatchObject([{ id: first.id, status: "stopped" }]),
    { timeout: 10000 },
  );
  expect(await entityData(client, "session", session)).not.toHaveProperty("background");
  expect(await play("subagent")).toBe("done");
  expect(await children()).toMatchObject([{ id: first.id, status: "stopped" }, { status: "done" }]);
});

test("the activity announcement stays running through wait and receives the child's summary", async () => {
  const { client, session, items, children, release, log } = await open();
  await client.client.call("sessions.send", { session, text: "subagent-check" });
  await vi.waitFor(
    async () =>
      expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
        { status: "running", tool: { name: "wait" } },
      ]),
    { timeout: 10000 },
  );
  const first = await children();
  expect(first).toMatchObject([
    { name: "report_ok", description: "codex-stand-in", status: "running" },
  ]);
  release();
  await waitForState(client, session, "done");
  const last = await children();
  expect(last).toMatchObject([
    { id: first[0]!.id, seq: first[0]!.seq, status: "done", result: "OK" },
  ]);
  expect(last[0]!.rev).toBeGreaterThan(first[0]!.rev);
  expect((await items()).filter((i) => i.kind === "tool")).toMatchObject([
    { status: "done", tool: { name: "wait" } },
  ]);
  expect(log()).not.toMatch(/check-child|report_ok|child-turn/u);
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

test("a command that Codex leaves running is listed until it ends, and stopped alone or by the next stop", async () => {
  const { client, session, play, items } = await open();
  const background = async () => (await entityData(client, "session", session)).background ?? [];
  expect(await play("background")).toBe("done");
  await vi.waitFor(async () => expect(await background()).toHaveLength(2));
  const [dev, watch] = await background();
  expect([dev, watch]).toMatchObject([
    { kind: "command", text: "pnpm dev", canStop: true },
    { kind: "command", text: "pnpm test --watch", canStop: true },
  ]);
  expect((await items()).filter((item) => item.kind === "tool")).toMatchObject([
    { status: "done", tool: { exitCode: null } },
    { status: "done", tool: { exitCode: null } },
  ]);
  await client.client.call("sessions.stopBackground", { session, id: watch?.id ?? "" });
  expect(await background()).toMatchObject([
    { id: dev?.id, canStop: true },
    { id: watch?.id, canStop: false, end: { how: "stopped" } },
  ]);
  await client.client.call("sessions.send", { session, text: "background-stop" });
  await waitForState(client, session, "working");
  await vi.waitFor(async () =>
    expect((await items()).filter((item) => item.kind === "tool")).toHaveLength(3),
  );
  await client.client.call("sessions.stop", { session });
  await vi.waitFor(async () =>
    expect(await background()).toMatchObject([
      { id: dev?.id, end: { how: "stopped" } },
      { id: watch?.id, end: { how: "stopped" } },
    ]),
  );
  expect(await play("background-short")).toBe("done");
  await vi.waitFor(
    async () =>
      expect((await background()).at(-1)).toMatchObject({ text: "sleep 1", end: { how: "done" } }),
    { timeout: 15_000 },
  );
});
