import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  agentPids,
  connect,
  databaseAtVersion,
  dataDir,
  folder,
  goesOn,
  kinds,
  known,
  start,
  startSession,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitUntilGone,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const fakeReference = (session: string) =>
  `fake-${createHash("sha256").update(session).digest("hex")}`;

async function recalled(client: ProtocolClient, session: string): Promise<string> {
  expect(await turn(client, session, "recall")).toBe("done");
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

const resumed = (session: string) => `Opened with the reference ${fakeReference(session)}`;

async function waitForExit(server: ServerProcess, session: string): Promise<void> {
  await server.waitForLog(
    new RegExp(`^The agent process \\d+ of session ${session} ended with`, "m"),
  );
}

function storedReferences(): Record<string, string | null> {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    return Object.fromEntries(
      db
        .prepare("SELECT id, agent_reference AS reference FROM sessions")
        .all()
        .map((row) => [String(row.id), row.reference === null ? null : String(row.reference)]),
    );
  } finally {
    db.close();
  }
}

describe("the next send resumes the agent's conversation", () => {
  useSessionServers("all");
  let server: ServerProcess;
  let project: string;

  beforeAll(async () => {
    server = await start();
    project = await addProject(await connect());
  });

  test("a first turn opens with no reference and stores the one the agent reported, and the turn after the agent exited resumes it", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    expect(await recalled(client, session)).toBe("Opened with the reference none");
    expect(server.stderr()).toContain(`Stored the agent's reference for session ${session}`);
    expect(server.stderr()).not.toContain(fakeReference(session));
    expect(await turn(client, session, "exit")).toBe("done");
    await waitForExit(server, session);
    expect(await recalled(client, session)).toBe(resumed(session));
    expect(agentPids(server, session)).toHaveLength(2);
    expect(storedReferences()).toEqual({ [session]: fakeReference(session) });
  });

  test("after SIGTERM during slow: the turn is interrupted, and nothing runs before the session goes on", async () => {
    const client = await connect();
    const session = await startSession(client, "fake", project);
    await client.client.call("sessions.send", { session, text: "slow" });
    await waitForAgentItem(client, session);
    const [pid] = agentPids(server, session);
    server.child.kill("SIGTERM");
    await withTimeout(server.exited, 10_000, "the server to exit");
    await waitUntilGone(pid as number);

    server = await start();
    const again = await connect();
    const snapshot = await again.client.call("directory.subscribe", {});
    expect(
      snapshot.entities.find((entity) => entity.kind === "session" && entity.id === session)?.data,
    ).toMatchObject({ state: "working", hold: goesOn });
    const items = known(await timeline(again, session));
    expect(kinds(items)).toEqual(["user", "agent", "turn-end"]);
    expect(items.at(-1)).toMatchObject({ outcome: "interrupted" });
    expect(server.stderr()).not.toContain("Started the agent process");

    expect(await turn(again, session, "silent")).toBe("done");
    expect(await recalled(again, session)).toBe(resumed(session));
    expect(agentPids(server, session)).toHaveLength(1);
  });
});

describe("migration 5", () => {
  useSessionServers();

  test("a database at version 4 is backed up and migrated, and its sessions remain with no reference", async () => {
    const project = "4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
    const session = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const db = await databaseAtVersion(4);
    db.prepare("INSERT INTO projects (id, name, path) VALUES (?, 'project', ?)").run(
      project,
      folder,
    );
    db.prepare(
      "INSERT INTO sessions (id, project_id, agent, title, state, created, last_activity, seq) VALUES (?, ?, 'fake', '', 'idle', 1, 1, 0)",
    ).run(session, project);
    db.close();

    const server = await start();
    expect(server.stderr()).toContain("Running migration 5: add the agent's reference to sessions");
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v4-\d{8}T\d{6}Z\.db$/)]);
    const backup = new DatabaseSync(join(dataDir, "backups", backups[0] ?? ""), { readOnly: true });
    expect(backup.prepare("PRAGMA user_version").get()?.user_version).toBe(4);
    backup.close();

    const client = await connect();
    const snapshot = await client.client.call("directory.subscribe", {});
    expect(snapshot.entities).toContainEqual(
      expect.objectContaining({ kind: "session", id: session }),
    );
    await client.client.call("projects.setTrust", { project, trust: "trusted" });
    expect(await recalled(client, session)).toBe("Opened with the reference none");
  });
});
