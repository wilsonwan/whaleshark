import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { fullBelow, roomFrom } from "./full-disk.ts";
import {
  addProject,
  connect,
  dataDir,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
} from "./test-session-server.ts";
import { freeSpaceFile } from "./test-setups.ts";
import type { ProtocolClient } from "./test-support.ts";

useSessionServers();

const leave = (bytes: number) => writeFileSync(freeSpaceFile(dataDir), String(bytes));

function writtenState(session: string) {
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    return db.prepare("SELECT state FROM sessions WHERE id = ?").get(session)?.state;
  } finally {
    db.close();
  }
}

const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));

test("an answer goes on when the disk fills in its middle, and is written when there is room", async () => {
  leave(roomFrom);
  const server = await start("filling-disk", { WHALESHARK_FAKE_PACED: "1" });
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project);
  await client.client.call("sessions.send", { session, text: "default" });
  await waitForAgentItem(client, session);
  leave(fullBelow - 1);
  await waitForState(client, session, "done");
  const answer = await items(client, session);
  expect(answer.at(-1)).toMatchObject({ kind: "agent", streaming: false });
  expect(writtenState(session)).toBe("working");

  const full = {
    code: "storage_full",
    message: "The computer's disk is full. Free some space on it, then try again.",
  };
  const app = client.client;
  const refused = [
    app.call("sessions.send", { session, text: "silent" }),
    app.call("sessions.rename", { session, title: "Reef" }),
    app.call("projects.setSecret", { project, name: "KEY", value: "coral" }),
  ];
  for (const failure of await Promise.all(refused.map((sent) => refusal(sent))))
    expect(failure).toMatchObject(full);
  expect(await items(client, session)).toEqual(answer);

  leave(roomFrom);
  await expect.poll(() => writtenState(session), { timeout: 4000 }).toBe("done");
  await turn(client, session, "silent");
  await stop(server);
  await start("filling-disk");
  const later = await connect();
  expect((await items(later, session)).slice(0, answer.length)).toEqual(answer);
}, 30_000);

test("a turn can be stopped while the disk is full, and stopping the server writes that", async () => {
  leave(roomFrom);
  const server = await start("filling-disk");
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "slow" });
  leave(0);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  await stop(server);
  expect(writtenState(session)).toBe("stopped");
});
