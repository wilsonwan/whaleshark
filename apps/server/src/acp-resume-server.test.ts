import { rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, test, vi } from "vite-plus/test";
import type { AcpHooks } from "./acp-hooks.ts";
import { historyText, waitingKinds, waitingTitle } from "./acp-stand-in-scripts.ts";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  releaseStartScript,
  sentMethods,
  standInSessions,
  storedReference,
  waitUntilGroupGone,
} from "./acp-server-support.ts";

import { antigravity } from "./antigravity.ts";
import { copilot } from "./copilot.ts";
import { conversationGoneText } from "./sessions.ts";

import {
  addProject,
  agentPids,
  connect,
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
} from "./test-session-server.ts";
import { type ProtocolClient } from "./test-support.ts";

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

describe("the timeline of Antigravity after a server restart", () => {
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

  test("a stop shows each as cancelled", async () => {
    const { client, session } = await openSession(hooks);
    await client.client.call("sessions.send", { session, text: "waiting" });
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
