import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import { conversationGoneText } from "./sessions.ts";
import {
  agentPids,
  connect,
  dataDir,
  home,
  isRunning,
  known,
  kinds,
  start,
  startSession,
  states,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitUntilGone,
} from "./test-session-server.ts";
import { shortIdleMs } from "./test-setups.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

const claude = (client: ProtocolClient) => startSession(client, claudeCodeId);

async function recalled(client: ProtocolClient, session: string): Promise<string> {
  expect(await turn(client, session, "recall")).toBe("done");
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

function storedReference(session: string): string | null {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    const row = db
      .prepare("SELECT agent_reference AS reference FROM sessions WHERE id = ?")
      .get(session);
    if (row === undefined) throw new Error(`No session ${session}`);
    return row.reference === null ? null : String(row.reference);
  } finally {
    db.close();
  }
}

const resumes = (reference: string | null) => `Asked to resume ${reference}`;

async function waitForExit(server: ServerProcess, session: string): Promise<void> {
  await server.waitForLog(
    new RegExp(`^The agent process \\d+ of session ${session} ended with`, "m"),
  );
}

describe("the next send resumes Claude Code's conversation", () => {
  test("a first turn starts a new conversation, and its id is stored as the reference", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await recalled(client, session)).toBe("Asked to resume none");
    expect(server.stderr()).toContain(`Stored the agent's reference for session ${session}`);
    const reference = storedReference(session);
    expect(reference).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
    expect(server.stderr()).not.toContain(reference as string);
    expect(readdirSync(join(home, ".claude-stand-in"))).toEqual([reference]);
  });

  test("after the agent exited between turns", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForExit(server, session);
    const reference = storedReference(session);
    expect(await recalled(client, session)).toBe(resumes(reference));
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("after the agent crashed during a turn", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "crash")).toBe("error");
    const reference = storedReference(session);
    expect(reference).not.toBeNull();
    expect(await recalled(client, session)).toBe(resumes(reference));
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("after a stop that passed 5 seconds closed a deaf agent", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    await client.client.call("sessions.send", { session, text: "deaf" });
    await waitForAgentItem(client, session);
    await client.client.call("sessions.stop", { session });
    expect(states(client, session).at(-1)).toBe("stopped");
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
    const reference = storedReference(session);
    expect(reference).not.toBeNull();
    expect(await recalled(client, session)).toBe(resumes(reference));
  });

  test("after SIGTERM during slow: the turn is interrupted, the session stopped, and nothing runs by itself", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    server.child.kill("SIGTERM");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);
    const reference = storedReference(session);
    expect(reference).not.toBeNull();

    const next = await start();
    const again = await connect();
    const snapshot = await again.client.call("directory.subscribe", {});
    expect(
      snapshot.entities.find((entity) => entity.kind === "session" && entity.id === session)?.data,
    ).toMatchObject({ state: "stopped" });
    const items = known(await timeline(again, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
    expect(next.stderr()).not.toContain("Started the agent process");

    expect(await recalled(again, session)).toBe(resumes(reference));
    expect(agentPids(next, session)).toHaveLength(1);
  });

  test("after SIGTERM during ask with the request open: the request is cancelled, the turn interrupted, and the next send resumes", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, claudeCodeId, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "ask" });
    await waitForOpenRequests(client, session);
    const [pid] = agentPids(server, session);
    server.child.kill("SIGTERM");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);
    const reference = storedReference(session);
    expect(reference).not.toBeNull();

    const next = await start();
    const again = await connect();
    const items = known(await timeline(again, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "request", "turn-end"]);
    expect(items[2]).toMatchObject({ kind: "request", outcome: "cancelled" });
    expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
    expect(next.stderr()).not.toContain("Started the agent process");

    expect(await recalled(again, session)).toBe(resumes(reference));
    expect(agentPids(next, session)).toHaveLength(1);
  });

  test("after SIGTERM during steer with a steer not yet taken: at the next start the steer is a follow-up, and nothing runs on its own", async () => {
    const server = await start();
    const client = await connect();
    const session = await startSession(client, claudeCodeId, undefined, "ask");
    await client.client.call("sessions.send", { session, text: "steer" });
    await waitForOpenRequests(client, session);
    await client.client.call("sessions.send", {
      session,
      text: "Also reply blue",
      delivery: "steer",
    });
    await server.waitForLog(/Handed the queued message \S+ of session \S+ to its agent/u);
    const [pid] = agentPids(server, session);
    server.child.kill("SIGTERM");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);

    const next = await start();
    const again = await connect();
    const { entries } = await again.client.call("sessions.queue", { session });
    expect(entries.map(({ kind, text }) => ({ kind, text }))).toEqual([
      { kind: "follow-up", text: "Also reply blue" },
    ]);
    const items = known(await timeline(again, session));
    expect(kinds(items)).toEqual(["user", "tool:command", "request", "turn-end"]);
    expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
    expect(next.stderr()).not.toContain("Started the agent process");
    expect(next.stderr()).not.toContain("as a new turn");
  });

  test("after the idle close, which changes nothing in the timeline", async () => {
    const server = await start("idle");
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForExit(server, session);
    expect(await recalled(client, session)).toBe(resumes(storedReference(session)));
    const before = await timeline(client, session);
    const pids = agentPids(server, session);
    const pid = pids.at(-1) as number;
    await server.waitForLog(
      new RegExp(`^Closed the agent of session ${session}: it was idle after its turn ended$`, "m"),
      shortIdleMs + 10_000,
    );
    await waitUntilGone(pid);
    expect(await timeline(client, session)).toEqual(before);
    expect(states(client, session).at(-1)).toBe("done");
    expect(await recalled(client, session)).toBe(resumes(storedReference(session)));
  });

  test("a turn that fails at startup stores no reference, and the next send starts a new conversation", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "startup")).toBe("error");
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
    expect(storedReference(session)).toBeNull();
    expect(server.stderr()).not.toContain("Stored the agent's reference");
    expect(await recalled(client, session)).toBe("Asked to resume none");
  });

  test("a message from a subagent does not store a reference", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "subagentfirst")).toBe("error");
    const [pid] = agentPids(server, session);
    await waitUntilGone(pid as number);
    await stop(server);
    expect(storedReference(session)).toBeNull();
    expect(server.stderr()).not.toContain("Stored the agent's reference");

    await start();
    const again = await connect();
    expect(await recalled(again, session)).toBe("Asked to resume none");
  });

  test("the environment Claude Code gets has no CLAUDE_CODE_RESUME_INTERRUPTED_TURN", async () => {
    await start("sessions", { CLAUDE_CODE_RESUME_INTERRUPTED_TURN: "1" });
    const client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "env")).toBe("done");
    const reply = known(await timeline(client, session)).find((item) => item.kind === "agent");
    if (reply?.kind !== "agent") throw new Error("The agent said nothing");
    expect(reply.text.split("\n")).not.toContain("CLAUDE_CODE_RESUME_INTERRUPTED_TURN");
    expect(reply.text.split("\n")).toContain("HOME");
  });
});

describe("a conversation Claude Code cannot find", () => {
  test("fails the turn with the plain text, clears the reference, and the next send starts a new conversation", async () => {
    const first = await start();
    let client = await connect();
    const session = await claude(client);
    expect(await turn(client, session, "exit")).toBe("done");
    await stop(first);
    const reference = storedReference(session) as string;
    rmSync(join(home, ".claude-stand-in", reference));

    const server = await start();
    client = await connect();
    expect(await turn(client, session, "recall")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: conversationGoneText,
    });
    expect(server.stderr()).toContain(
      `Cleared the agent's reference for session ${session}: the agent could not find its conversation`,
    );
    expect(server.stderr()).not.toContain(reference);
    await stop(server);
    expect(storedReference(session)).toBeNull();

    await start();
    client = await connect();
    expect(await recalled(client, session)).toBe("Asked to resume none");
    expect(storedReference(session)).not.toBe(reference);
  });
});

describe("a server killed while Claude Code runs", () => {
  test("the next server ends the agent that outlived it and records the turn as interrupted", async () => {
    const server = await start();
    const client = await connect();
    const session = await claude(client);
    await client.client.call("sessions.send", { session, text: "linger" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    const recordPath = join(dataDir, "agents", String(pid));
    expect(JSON.parse(readFileSync(recordPath, "utf8"))).toMatchObject({ pid });
    server.child.kill("SIGKILL");
    await withTimeout(server.exited, 10_000, "the server to exit");
    client.close();
    expect(isRunning(pid as number)).toBe(true);

    const next = await start();
    await waitUntilGone(pid as number);
    expect(
      next.stderr().match(new RegExp(`^Ended the agent process group ${pid} .*$`, "gm")) ?? [],
    ).toHaveLength(1);
    expect(readdirSync(join(dataDir, "agents"))).toEqual([]);
    const again = await connect();
    const items = known(await timeline(again, session));
    expect(items.at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
    expect(await recalled(again, session)).toBe(resumes(storedReference(session)));
  });
});
