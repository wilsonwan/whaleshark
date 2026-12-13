import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AcpHooks } from "./acp-hooks.ts";
import { historyText, waitingKinds, waitingTitle } from "./acp-stand-in-scripts.ts";
import {
  agentText,
  begin,
  chooseStartScript,
  hookSets,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  standInSessions,
  storedReference,
  waitForExit,
  waitUntilGroupGone,
} from "./acp-server-support.ts";
import { acpTexts } from "./acp-texts.ts";
import { antigravity } from "./antigravity.ts";
import { copilot } from "./copilot.ts";
import { conversationGoneText } from "./sessions.ts";
import { acpTest } from "./test-acp-hooks.ts";
import {
  addProject,
  agentPids,
  connect,
  dataDir,
  home,
  kinds,
  known,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { withTimeout, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 90_000 });

useSessionServers();

async function openSession(hooks: AcpHooks, setup = "acp") {
  const server = await begin(setup);
  const client = await connect();
  const session = await startSession(client, hooks.id);
  return { server, client, session };
}

const itemsOf = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

const withoutText = (items: unknown[]) => JSON.parse(JSON.stringify(items)) as unknown[];

describe.each(hookSets)("the next send resumes the conversation of $name", (hooks) => {
  test("after the agent exited between turns", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForExit(server, session);
    expect(await turn(client, session, "history")).toBe("done");
    expect(agentPids(server, session)).toHaveLength(2);
    expect(standInSessions()).toHaveLength(1);
    expect(storedReference(session)).toBe(standInSessions()[0]);
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "agent", "user", "agent"]);
    expect(lastAgentText(items)).toBe(historyText(1));
    expect(states(client, session)).toEqual(["idle", "working", "done", "working", "done"]);
  });
});

describe("the next send resumes the conversation of Antigravity", () => {
  const hooks = antigravity;

  test("late tool kinds keep their positions and contents after restart", async () => {
    const { server, client, session } = await openSession(hooks);
    expect(await turn(client, session, "late-tools")).toBe("done");
    const before = await itemsOf(client, session);
    expect(before.filter((i) => i.kind === "tool")).toMatchObject([
      { status: "done", tool: { kind: "command", command: "ls", output: "out", exitCode: 0 } },
      { status: "done", tool: { kind: "read", path: "notes.txt" } },
      { status: "done", tool: { kind: "edit", changes: [{ path: "src/new.ts" }] } },
      { status: "done", tool: { kind: "other", name: "unknown" } },
    ]);
    await stop(server);
    await begin();
    expect(await itemsOf(await connect(), session)).toEqual(before);
  });

  test("after a server restart the agent resumes, and the timeline holds each earlier item once", async () => {
    const first = await begin();
    let client = await connect();
    const session = await startSession(client, hooks.id);
    expect(await turn(client, session, "default")).toBe("done");
    const before = withoutText(await timeline(client, session));
    await stop(first);

    const second = await begin();
    client = await connect();
    expect(await turn(client, session, "history")).toBe("done");
    const items = await timeline(client, session);
    expect(withoutText(items.slice(0, before.length))).toEqual(before);
    expect(kinds(items.slice(before.length))).toEqual(["user", "agent"]);
    expect(lastAgentText(known(items))).toBe(historyText(1));
    expect(standInSessions()).toHaveLength(1);
    expect(agentPids(second, session)).toHaveLength(1);
    const methods = sentMethods(session);
    expect(methods).toContain("session/resume");
    expect(methods).not.toContain("session/load");
  });
});

describe("a conversation only loaded by Antigravity", () => {
  const hooks = antigravity;
  test("after a server restart the replay is not shown, and the raw log holds its count and none of its lines", async () => {
    const first = await begin("acp-load");
    let client = await connect();
    const session = await startSession(client, hooks.id);
    expect(await turn(client, session, "default")).toBe("done");
    const before = withoutText(await timeline(client, session));
    await stop(first);

    await begin("acp-load");
    client = await connect();
    expect(await turn(client, session, "history")).toBe("done");
    const items = await timeline(client, session);
    expect(withoutText(items.slice(0, before.length))).toEqual(before);
    expect(kinds(items.slice(before.length))).toEqual(["user", "agent"]);
    expect(lastAgentText(known(items))).toBe(historyText(1));
    expect(JSON.stringify(items)).not.toContain("Earlier reply");
    const raw = rawEntries(session);
    expect(raw.filter((entry) => entry.includes("updates of a replayed conversation"))).toEqual([
      "(2 updates of a replayed conversation were left out)",
    ]);
    expect(raw.some((entry) => entry.includes("Earlier reply"))).toBe(false);
    expect(raw.some((entry) => entry.includes("Earlier message"))).toBe(false);
    const methods = sentMethods(session);
    expect(methods).toContain("session/load");
    expect(methods).not.toContain("session/resume");
  });
});

describe("an agent of Antigravity that can neither resume nor load", () => {
  const hooks = antigravity;
  test("is refused at its first open, and starts no conversation", async () => {
    const { server, client, session } = await openSession(hooks, "acp-neither");
    expect(await turn(client, session, "default")).toBe("error");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "failed", error: acpTexts.noResume(hooks.name) });
    expect(server.stderr()).toContain(
      `${hooks.id} in session ${session} advertises neither resume nor load`,
    );
    expect(standInSessions()).toEqual([]);
    expect(storedReference(session)).toBeNull();
    await waitUntilGroupGone(agentPids(server, session)[0] as number);
  });
});

describe("a conversation Antigravity cannot find", () => {
  const hooks = antigravity;
  test("fails the turn, clears the reference, and the next send starts a new conversation", async () => {
    const first = await begin();
    let client = await connect();
    const session = await startSession(client, hooks.id);
    expect(await turn(client, session, "default")).toBe("done");
    await stop(first);
    const reference = storedReference(session) as string;
    rmSync(join(home, ".acp-stand-in", reference));

    const second = await begin();
    client = await connect();
    expect(await turn(client, session, "history")).toBe("error");
    expect((await itemsOf(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(second.stderr()).toContain(
      `Cleared the agent's reference for session ${session}: the agent could not find its conversation`,
    );
    await waitUntilGroupGone(agentPids(second, session)[0] as number);
    await stop(second);
    expect(storedReference(session)).toBeNull();

    await begin();
    client = await connect();
    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(await itemsOf(client, session))).toBe(historyText(0));
    expect(storedReference(session)).not.toBeNull();
    expect(standInSessions()).toHaveLength(1);
  });
});

describe.each(hookSets)("stop with $name", (hooks) => {
  test("slow, stopped, ends as stopped within 6 seconds, and the same process serves the next turn", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const from = client.events.length;
    const asked = Date.now();
    expect(await client.client.call("sessions.stop", { session })).toEqual({});
    expect(Date.now() - asked).toBeLessThan(6000);
    expect(states(client, session, from)).toEqual(["stopped"]);
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ kind: "agent", streaming: false });
    expect(items[2]).toMatchObject({ outcome: "stopped" });
    expect(items[2]).not.toHaveProperty("error");
    expect(sentMethods(session).filter((method) => method === "session/cancel")).toHaveLength(1);

    expect(await turn(client, session, "history")).toBe("done");
    expect(lastAgentText(await itemsOf(client, session))).toBe(historyText(1));
    expect(new Set(agentPids(server, session)).size).toBe(1);
  });
});

describe("stop with Antigravity", () => {
  const hooks = antigravity;

  test("deaf, stopped, ends its process group after 5 seconds, ends as stopped, and the next send starts a new process", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "deaf" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    const asked = Date.now();
    await client.client.call("sessions.stop", { session });
    const took = Date.now() - asked;
    expect(took).toBeGreaterThanOrEqual(4900);
    expect(took).toBeLessThan(8000);
    expect(states(client, session).at(-1)).toBe("stopped");
    expect(server.stderr()).toContain(
      `Closed the agent of session ${session}: it did not end its turn within 5 seconds of the stop`,
    );
    const items = await itemsOf(client, session);
    expect(items[1]).toMatchObject({ kind: "agent", streaming: false });
    expect(items.at(-1)).toMatchObject({ outcome: "stopped" });
    await waitUntilGroupGone(pid as number);

    expect(await turn(client, session, "history")).toBe("done");
    expect(new Set(agentPids(server, session)).size).toBe(2);
    expect(standInSessions()).toHaveLength(1);
  });

  test("a stop while the session opens sends no prompt and ends the turn as stopped, within the 5 seconds", async () => {
    const { server, client, session } = await openSession(hooks);
    chooseStartScript("held-open");
    await client.client.call("sessions.send", { session, text: "default" });
    await vi.waitFor(() => expect(agentPids(server, session)).toHaveLength(1), { timeout: 10_000 });
    const stopped = client.client.call("sessions.stop", { session });
    await client.client.call("ping", {});
    releaseStartScript();
    await stopped;
    expect(states(client, session).at(-1)).toBe("stopped");
    const items = await itemsOf(client, session);
    expect(kinds(items)).toEqual(["user", "turn-end"]);
    expect(items[1]).toMatchObject({ outcome: "stopped" });
    expect(server.stderr()).not.toContain("it did not end its turn within 5 seconds of the stop");
    const methods = sentMethods(session);
    expect(methods).not.toContain("session/prompt");
    expect(methods).not.toContain("session/cancel");
    expect(methods).toContain("session/new");
  });
});

describe("tool calls of Antigravity that still wait for their details", () => {
  const hooks = antigravity;
  const expectCancelled = async (client: ProtocolClient, session: string) => {
    const tools = (await itemsOf(client, session)).filter((item) => item.kind === "tool");
    expect(tools.map((item) => [item.tool, item.status])).toEqual(
      waitingKinds.map((kind) => [
        expect.objectContaining({ kind: "other", name: waitingTitle(kind) }),
        "cancelled",
      ]),
    );
  };

  test.each(["waiting", "waiting-deaf"])("%s: a stop shows each as cancelled", async (script) => {
    const { client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: script });
    await waitForAgentItem(client, session);
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    await expectCancelled(client, session);
  });

  test("a stop of the server keeps each, and the next start shows them as cancelled", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "waiting-deaf" });
    await waitForAgentItem(client, session);
    await stop(server);
    await begin();
    await expectCancelled(await connect(), session);
  });
});

describe("two sessions at once", () => {
  test("one Antigravity and one test agent run slow with their own processes, items and seq, and stopping one leaves the other", async () => {
    const server = await begin();
    const client = await connect();
    const project = await addProject(client);
    const one = await startSession(client, antigravity.id, project);
    const two = await startSession(client, acpTest.id, project);
    await client.client.call("sessions.send", { session: one, text: "slow" });
    await client.client.call("sessions.send", { session: two, text: "slow" });
    await waitForAgentItem(client, one);
    await waitForAgentItem(client, two);
    const [first] = agentPids(server, one);
    const [second] = agentPids(server, two);
    expect(first).not.toBe(second);
    expect(standInSessions()).toHaveLength(2);
    await client.client.call("sessions.stop", { session: one });
    expect(states(client, one).at(-1)).toBe("stopped");
    expect(states(client, two).at(-1)).toBe("working");
    const firstItems = await timeline(client, one);
    const secondItems = await timeline(client, two);
    expect(firstItems.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(secondItems.map((item) => item.seq).slice(0, 2)).toEqual([1, 2]);
    expect(new Set([...firstItems, ...secondItems].map((item) => item.id)).size).toBe(
      firstItems.length + secondItems.length,
    );
    expect(known(firstItems)[1]).toMatchObject({ author: antigravity.name });
    expect(known(secondItems)[1]).toMatchObject({ author: acpTest.name });
    const textOf = async () => agentText(known(await timeline(client, two))[1]);
    const atStop = await textOf();
    await vi.waitFor(async () => expect((await textOf()).length).toBeGreaterThan(atStop.length), {
      timeout: 10_000,
      interval: 50,
    });
    expect(states(client, two).at(-1)).toBe("working");
    expect(sentMethods(two).filter((method) => method === "session/cancel")).toEqual([]);
    await client.client.call("sessions.stop", { session: two });
    expect(states(client, two).at(-1)).toBe("stopped");
  });
});

describe("restart with Antigravity", () => {
  const hooks = antigravity;
  test("SIGTERM during slow: the process ends, the server exits within 5 seconds, and the next start records the turn as interrupted", async () => {
    const { server, client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    const asked = Date.now();
    server.child.kill("SIGTERM");
    const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
    expect(code).toBe(0);
    expect(Date.now() - asked).toBeLessThan(5000);
    await waitUntilGone(pid as number);
    await waitUntilGroupGone(pid as number);
    const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
    expect(db.prepare("SELECT state FROM sessions").get()?.state).toBe("working");
    db.close();

    const next = await begin();
    expect(next.stderr()).toContain(`Recorded the turn of session ${session} as interrupted`);
    const again = await connect();
    const { entities } = await again.client.call("directory.subscribe", {});
    expect(
      entities.find((entity) => entity.kind === "session" && entity.id === session)?.data,
    ).toMatchObject({ state: "stopped" });
    const items = await itemsOf(again, session);
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items[1]).toMatchObject({ streaming: false });
    expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
    expect(next.stderr()).not.toContain("Started the agent process");

    expect(await turn(again, session, "history")).toBe("done");
    expect(standInSessions()).toHaveLength(1);
    expect(agentPids(next, session)).toHaveLength(1);
  });

  test("a stop of the server ends every process, even one that ignores a cancel, within 5 seconds", async () => {
    const server = await begin();
    const client = await connect();
    const project = await addProject(client);
    const sessions = [
      await startSession(client, hooks.id, project),
      await startSession(client, hooks.id, project),
    ];
    for (const session of sessions) {
      await client.client.call("sessions.send", { session, text: "deaf" });
      await waitForAgentItem(client, session);
    }
    const asked = Date.now();
    await stop(server);
    expect(Date.now() - asked).toBeLessThan(5000);
    for (const session of sessions) {
      await waitUntilGroupGone(agentPids(server, session)[0] as number, 100);
    }
  });
});

test("Copilot never replaces history after a missing session/load", async () => {
  const first = await begin("acp-load");
  const client = await connect();
  const session = await startSession(client, copilot.id, undefined, "auto");
  expect(await turn(client, session, "mode")).toBe("done");
  await stop(first);
  rmSync(join(home, ".acp-stand-in", storedReference(session)!));
  await begin("acp-load");
  const next = await connect();
  expect(await turn(next, session, "history")).toBe("error");
  expect((await itemsOf(next, session)).at(-1)).toMatchObject({
    kind: "turn-end",
    error: conversationGoneText,
  });
  expect(
    sentMethods(session).filter((method) =>
      ["session/new", "session/load", "session/prompt"].includes(method),
    ),
  ).toEqual(["session/new", "session/prompt", "session/load"]);
});

test.each(["missing", "blocked command"])(
  "Copilot reopens an empty session after %s without loading it",
  async (scenario) => {
    const first = await begin("acp-load");
    const client = await connect();
    const session = await startSession(client, copilot.id, undefined, "ask");
    if (scenario === "missing") chooseStartScript("missing");
    expect(await turn(client, session, scenario === "missing" ? "mode" : "/allow-all text")).toBe(
      "error",
    );
    expect(sentMethods(session)).toContain("session/new");
    expect(sentMethods(session)).not.toContain("session/prompt");
    await stop(first);
    expect(storedReference(session)).toBeNull();
    chooseStartScript("off");
    await begin("acp-load");
    const next = await connect();
    expect(await turn(next, session, "history")).toBe("done");
    expect(sentMethods(session).filter((method) => method === "session/new")).toHaveLength(2);
    expect(sentMethods(session)).not.toContain("session/load");
    expect(lastAgentText(await itemsOf(next, session))).toBe(historyText(0));
    expect(JSON.stringify(await itemsOf(next, session))).not.toContain(conversationGoneText);
  },
);

test("Copilot holds a streamed reply until release or stop, independently of Antigravity", async () => {
  const server = await begin();
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, copilot.id, project);
  const other = await startSession(client, antigravity.id, project);
  await client.client.call("sessions.send", { session, text: "background" });
  await waitForAgentItem(client, session);
  expect(await turn(client, other, "env")).toBe("done");
  expect(states(client, session).at(-1)).toBe("working");
  expect(lastAgentText(await itemsOf(client, session))).toBe("Background work started.");
  expect(lastAgentText(await itemsOf(client, other))).not.toContain("_meta");
  expect(agentPids(server, session)[0]).not.toBe(agentPids(server, other)[0]);
  await client.client.call("sessions.stop", { session });
  expect(states(client, session).at(-1)).toBe("stopped");
  expect(sentMethods(session)).toContain("session/cancel");
  expect(states(client, other).at(-1)).toBe("done");
  const from = client.events.length;
  await client.client.call("sessions.send", { session, text: "background" });
  await vi.waitFor(async () => expect(kinds(await itemsOf(client, session)).at(-1)).toBe("agent"), {
    timeout: 10000,
  });
  expect(states(client, session).at(-1)).toBe("working");
  releaseStartScript();
  await waitForState(client, session, "done", from);
  expect(agentPids(server, session)).toHaveLength(1);
});

test("a Copilot session event is logged once without a timeline item", async () => {
  const { client, session } = await openSession(copilot);
  expect(await turn(client, session, "copilot-event")).toBe("done");
  expect(kinds(await itemsOf(client, session))).toEqual(["user"]);
  expect(
    rawEntries(session).filter((line) => line.includes("github.com/copilot/sessionEvent")),
  ).toHaveLength(1);
});
