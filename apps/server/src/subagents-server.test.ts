import { expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import {
  connect,
  refusal,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30_000 });

async function setup(agent = "fake") {
  await start();
  const client = await connect();
  const session = await startSession(client, agent);
  const items = () => timeline(client, session);
  const tasks = async () => (await items()).filter((item) => item.kind === "subagent");
  const run = async (text: string, count = 1) => {
    await client.client.call("sessions.send", { session, text });
    return vi.waitFor(
      async () => {
        const active = (await tasks()).filter((item) => item.status === "running");
        if (active.length !== count) throw new Error("Waiting for the running subagents");
        return active[0]!.id;
      },
      { timeout: 15_000 },
    );
  };
  const stop = (item: string) => client.client.call("sessions.stopSubagent", { session, item });
  return { client, session, items, tasks, run, stop };
}

test("the fake keeps the last figures, bounds reports and announces six omitted runs", async () => {
  const { client, session, items, tasks } = await setup();
  for (const script of ["own-subagent", "own-subagent-fail", "own-subagent-many"]) {
    expect(await turn(client, session, script)).toBe("done");
  }
  const reports = await tasks();
  expect(reports).toHaveLength(66);
  expect(reports[0]).toMatchObject({
    status: "done",
    resultCut: true,
    progress: { tokens: 3, toolUses: 3 },
  });
  expect(reports[0]?.result).toHaveLength(16_000);
  expect(reports[1]).toMatchObject({ status: "failed", error: "The review failed" });
  expect((await items()).filter((item) => item.kind === "notice")).toMatchObject([
    { text: "6 subagents were omitted." },
  ]);
});

test.each(["fake", claudeCodeId])(
  "a person stops one %s subagent by item id and the turn continues",
  async (agent) => {
    const { client, session, items, tasks, run, stop } = await setup(agent);
    const item = await run(agent === "fake" ? "own-subagent-stop" : "task-stop");
    expect(await refusal(stop((await items())[0]!.id))).toMatchObject({ code: "not_found" });
    expect(await stop(item)).toEqual({});
    await waitForState(client, session, "done");
    expect(await tasks()).toMatchObject([{ id: item, status: "stopped" }]);
    expect(await refusal(stop(item))).toMatchObject({ code: "invalid_params" });
    if (agent === claudeCodeId)
      expect((await items()).at(-1)).toMatchObject({
        kind: "agent",
        text: "The main turn continued.",
      });
  },
);

test("the SDK delivers nested task events and a tool result after a terminal patch", async () => {
  const { client, session, items, tasks } = await setup(claudeCodeId);
  expect(await turn(client, session, "task-nested")).toBe("done");
  expect((await items()).map((item) => item.kind)).toEqual(["user", "subagent", "subagent"]);
  expect(await tasks()).toMatchObject([
    { depth: 1, status: "done", result: "Complete", name: null },
    {
      depth: 2,
      status: "failed",
      error: "Missing file",
      result: "No report",
      progress: { tokens: 100, toolUses: 3, lastTool: "Read", summary: null },
    },
  ]);
});

test("interrupting the main turn stops both unfinished foreground runs", async () => {
  const { client, session, tasks, run } = await setup(claudeCodeId);
  await run("task-interrupt", 2);
  await client.client.call("sessions.stop", { session });
  expect((await tasks()).map((task) => task.status)).toEqual(["stopped", "stopped"]);
});
