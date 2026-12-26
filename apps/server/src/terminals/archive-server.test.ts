import { randomUUID } from "node:crypto";
import { setup } from "../sessions-test-support.ts";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test, vi } from "vite-plus/test";
import { dataDir, folder, stop } from "../test-session-server.ts";
import {
  addProject,
  createTerminal,
  startTerminalServer,
  terminalClient,
  useTerminalServers,
} from "./test-terminal-server.ts";
import type { TerminalClient } from "./test-terminal-client.ts";

vi.setConfig({ testTimeout: 120_000 });

useTerminalServers();

async function listed(client: TerminalClient): Promise<string[]> {
  return (await client.client.call("terminals.list", {})).terminals.map((terminal) => terminal.id);
}

describe("the terminals of an archived session", () => {
  test("are closed before the archive's reply, and the project's terminal stays", async () => {
    await startTerminalServer();
    const client = await terminalClient();
    const project = await addProject(client, folder);
    const session = (await client.client.call("sessions.start", { project, agent: "fake" })).session
      .id;
    const ofProject = await createTerminal(client, { project });
    const first = await createTerminal(client, { session });
    const second = await createTerminal(client, { session });
    expect(await listed(client)).toEqual([ofProject.id, first.id, second.id]);

    await client.client.call("sessions.archive", { session, archived: true });
    expect(await listed(client)).toEqual([ofProject.id]);
  });

  test("survive restart for a moved family while ordinary archives are cleaned up", async () => {
    let server = await startTerminalServer();
    let client = await terminalClient();
    const project = await addProject(client, folder);
    const [archived, kept, moved, child] = await Promise.all(
      [0, 1, 2, 3].map(
        async () =>
          (await client.client.call("sessions.start", { project, agent: "fake" })).session.id,
      ),
    );
    await createTerminal(client, { session: archived as string });
    const ofKept = await createTerminal(client, { session: kept as string });
    const ofMoved = await createTerminal(client, { session: moved! });
    const ofChild = await createTerminal(client, { session: child! });
    await stop(server);
    const db = new DatabaseSync(join(dataDir, "server.db"), { timeout: 5000 });
    db.prepare("UPDATE sessions SET archived_at = 1 WHERE id = ?").run(archived as string);
    db.prepare("UPDATE sessions SET parent_id=? WHERE id=?").run(moved!, child!);
    await setup({ db }).sessions.archive({ session: moved!, archived: true }, undefined, {
      kind: "session-move",
      direction: "to",
      session: "there",
      computer: randomUUID(),
      name: "Desk",
      code: false,
    });
    db.close();

    server = await startTerminalServer();
    client = await terminalClient();
    await vi.waitFor(
      async () => {
        expect(await listed(client)).toEqual([ofKept.id, ofMoved.id, ofChild.id]);
      },
      { timeout: 60_000, interval: 50 },
    );
  });
});
