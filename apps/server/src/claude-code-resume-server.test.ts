import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import { conversationGoneText } from "./sessions.ts";
import {
  agentPids,
  connect,
  dataDir,
  entityData,
  home,
  known,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForSession,
  waitUntilGone,
} from "./test-session-server.ts";
import type { ProtocolClient } from "./test-support.ts";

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

describe("the next send resumes Claude Code's conversation", () => {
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
});

describe.each(["original", "pending copy"])("Claude Code cannot find the %s", (kind) => {
  test("fails the turn with the plain text, clears the reference, and the next send starts a new conversation", async () => {
    const first = await start();
    let client = await connect();
    const source = await claude(client);
    expect(await turn(client, source, "models")).toBe("done");
    let session = source;
    if (kind === "pending copy") {
      const item = known(await timeline(client, source)).find((entry) => entry.kind === "user")!.id;
      session = (await client.client.call("sessions.copy", { session: source, item })).session;
      expect(await turn(client, session, "commands")).toBe("done");
      expect(storedReference(session)).toBeNull();
    }
    await waitForSession(client, session, (data) => data.context !== null, "the context");
    await stop(first);
    const reference = storedReference(source) as string;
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
    expect((await entityData(client, "session", session)).context).toBeNull();
    expect(server.stderr()).not.toContain(reference);
    await stop(server);
    expect(storedReference(session)).toBeNull();

    await start();
    client = await connect();
    expect((await entityData(client, "session", session)).context).toBeNull();
    expect(await recalled(client, session)).toBe("Asked to resume none");
    expect(storedReference(session)).not.toBe(reference);
  });
});
