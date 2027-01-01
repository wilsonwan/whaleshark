import { expect, test, vi } from "vite-plus/test";
import { backgroundEndedText } from "./claude-code-stand-in-scripts.ts";
import { claudeCodeId } from "./claude-code.ts";
import {
  addProject,
  connect,
  entityData,
  refusal,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForState,
} from "./test-session-server.ts";

useSessionServers("all");
vi.setConfig({ testTimeout: 30_000 });

let project: string | undefined;
async function setup(agent = "fake") {
  if (project === undefined) {
    await start();
    project = await addProject(await connect());
  }
  const client = await connect();
  const session = await startSession(client, agent, project);
  const items = () => timeline(client, session);
  const tasks = async () => (await items()).filter((item) => item.kind === "subagent");
  const run = async (text: string) => {
    await client.client.call("sessions.send", { session, text });
    return vi.waitFor(
      async () => {
        const active = (await tasks()).filter((item) => item.status === "running");
        if (active.length !== 1) throw new Error("Waiting for the running subagents");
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

test("a person stops one Claude Code subagent by item id and the turn continues", async () => {
  const { client, session, items, tasks, run, stop } = await setup(claudeCodeId);
  const item = await run("task-stop");
  expect(await refusal(stop((await items())[0]!.id))).toMatchObject({ code: "not_found" });
  expect(await stop(item)).toEqual({});
  await waitForState(client, session, "done");
  expect(await tasks()).toMatchObject([{ id: item, status: "stopped" }]);
  expect(await refusal(stop(item))).toMatchObject({ code: "invalid_params" });
  expect((await items()).at(-1)).toMatchObject({
    kind: "agent",
    text: "The main turn continued.",
  });
});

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

test("native steps and a late report survive reconnect without child tool rows", async () => {
  const { client, session } = await setup(claudeCodeId);
  expect(await turn(client, session, "task-steps")).toBe("done");
  const saved = await timeline(await connect(), session);
  expect(saved.map((item) => item.kind)).toEqual(["user", "subagent", "subagent"]);
  expect(saved.slice(1)).toMatchObject([
    {
      task: "Check the guide",
      steps: [
        { label: "List folder docs", status: "done" },
        { label: "Read docs/guide.md", status: "done" },
      ],
      status: "done",
      result: "**Passed**\n\nKeep <em>this</em>.",
    },
    {
      task: "Check examples",
      steps: [{ label: "Read examples.txt", status: "stopped" }],
      status: "stopped",
    },
  ]);
  expect(JSON.stringify(saved)).not.toMatch(/private|guide-task|other-task|toolu/);
});

test("Claude Code pairs each report with its run", async () => {
  const pairings = {
    "task-reuse": ["First report", "Second report"],
    "task-late-pair": ["From the tool", "From the agent"],
    "task-tool-identity": ["Finished", "Current"],
    "task-results": ["Nested", "Early", null],
  };
  const seen: Record<string, { tools: unknown[]; reports: (string | null)[] }> = {};
  for (const script of Object.keys(pairings)) {
    const { client, session, tasks, items } = await setup(claudeCodeId);
    expect(await turn(client, session, script)).toBe("done");
    seen[script] = {
      tools: (await items()).filter((item) => item.kind === "tool"),
      reports: (await tasks()).map((row) => row.result),
    };
  }
  expect(seen).toEqual(
    Object.fromEntries(
      Object.entries(pairings).map(([script, reports]) => [script, { tools: [], reports }]),
    ),
  );
});

test("Claude Code shows a plain failure and a readable report without task details", async () => {
  const { client, session, tasks } = await setup(claudeCodeId);
  expect(await turn(client, session, "task-details")).toBe("done");
  const rows = await tasks();
  expect(rows).toMatchObject([
    {
      status: "failed",
      error: "The subagent failed",
      name: "code review",
      description: "Check notes",
      progress: { lastTool: "Read file", summary: expect.stringContaining("Reading ") },
      result: expect.stringContaining("No report"),
    },
  ]);
  expect(JSON.stringify(rows)).not.toMatch(/local-review-125|\/work\/results/);
});

test("what Claude Code runs in the background is listed, stopped alone, and begins a turn when it ends", async () => {
  const { client, session, items } = await setup(claudeCodeId);
  const background = async () => (await entityData(client, "session", session)).background ?? [];
  expect(await turn(client, session, "background-long")).toBe("done");
  const [entry] = await background();
  expect(entry).toMatchObject({ kind: "command", text: "sleep 3600000", canStop: true });
  await client.client.call("sessions.stopBackground", { session, id: entry?.id ?? "" });
  expect(await background()).toMatchObject([{ id: entry?.id, end: { how: "stopped" } }]);
  expect(await turn(client, session, "background")).toBe("done");
  await vi.waitFor(
    async () =>
      expect((await items()).slice(-2)).toMatchObject([
        {
          kind: "notice",
          text: "“sleep 300” ended in the background, so the agent went on by itself.",
        },
        { kind: "agent", text: backgroundEndedText, streaming: false },
      ]),
    { timeout: 15_000 },
  );
  await vi.waitFor(async () =>
    expect(await entityData(client, "session", session)).toMatchObject({ state: "done" }),
  );
});

test("a stop between turns ends what Claude Code runs in the background", async () => {
  const { client, session } = await setup(claudeCodeId);
  expect(await turn(client, session, "background-long")).toBe("done");
  await client.client.call("sessions.stop", { session });
  const data = await entityData(client, "session", session);
  expect(data).not.toHaveProperty("background");
  expect(data.state).toBe("done");
  expect(await turn(client, session, "background-in-turn")).toBe("done");
});
