import { unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vite-plus/test";
import { goOnAfterMs } from "./cut-off.ts";
import { fullBelow, roomFrom } from "./full-disk.ts";
import {
  addProject,
  connect,
  dataDir,
  home,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";
import { TestClock } from "./test-sessions.ts";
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

async function missionData({ client }: ProtocolClient, id: string) {
  const { entities } = await client.call("directory.subscribe", {});
  return entities.find((entity) => entity.kind === "mission" && entity.id === id)?.data;
}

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

test("a stop on a full disk survives a crash before space returns", async () => {
  leave(roomFrom);
  const server = await start("filling-disk", { WHALESHARK_FAKE_PACED: "1" });
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
  leave(0);
  await client.client.call("sessions.stop", { session });
  await waitForState(client, session, "stopped");
  server.child.kill("SIGKILL");
  await server.exited;
  expect(writtenState(session)).toBe("working");

  leave(roomFrom);
  await start("worktree-cleanup");
  const later = await connect();
  const before = await items(later, session);
  writeFileSync(join(home, "advance"), String(goOnAfterMs + 1));
  await later.client.call("ping", {});
  expect(await items(later, session)).toEqual(before);
  const snapshot = await later.client.call("directory.subscribe", {});
  const entity = snapshot.entities.find((each) => each.kind === "session" && each.id === session);
  expect(entity?.data).toMatchObject({ state: "stopped" });
}, 30_000);

test("a failed stop write warns the person and still stops the turn", async () => {
  leave(roomFrom);
  await start("filling-disk", { WHALESHARK_FAKE_PACED: "1" });
  const client = await connect();
  const session = await startSession(client);
  await client.client.call("sessions.send", { session, text: "slow" });
  await waitForAgentItem(client, session);
  leave(0);
  unlinkSync(join(dataDir, "pending-stops"));
  const result = await refusal(client.client.call("sessions.stop", { session }));
  await waitForState(client, session, "stopped");
  expect(result).toMatchObject({
    code: "storage_full",
    message:
      "The agent stopped, but it may start again if the server restarts before there is space on the disk.",
  });
}, 30_000);

test("deleting an automation waits for disk space and survives a crash", async () => {
  leave(roomFrom);
  const server = await start("filling-disk");
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project);
  const at = Date.now() + 120_000;
  const { schedule } = await client.client.call("schedules.create", {
    name: "Tide",
    enabled: true,
    prompt: "silent",
    script: "echo tide",
    trigger: { kind: "time", time: { kind: "once", at } },
    target: { kind: "self", session },
  });
  const params = { id: schedule.id };
  leave(fullBelow - 1);
  expect(await refusal(client.client.call("schedules.delete", params))).toMatchObject({
    code: "storage_full",
  });
  expect(await client.client.call("schedules.get", params)).toEqual({ schedule });
  expect(await refusal(client.client.call("projects.remove", { id: project }))).toMatchObject({
    code: "storage_full",
  });
  const { sessions } = await client.client.call("sessions.get", { sessions: [session] });
  expect(sessions[0]?.data.archivedAt).toBeNull();
  leave(roomFrom);
  await client.client.call("schedules.delete", params);
  server.child.kill("SIGKILL");
  await server.exited;
  await start("worktree-cleanup");
  const later = await connect();
  writeFileSync(join(home, "advance"), String(at - new TestClock().now() + 1));
  await later.client.call("ping", {});
  expect(await refusal(later.client.call("schedules.get", params))).toMatchObject({
    code: "not_found",
  });
}, 30_000);

test("a paused project with an open question does not keep the server from starting on a full disk", async () => {
  leave(roomFrom);
  const server = await start("filling-disk");
  const client = await connect();
  const agent = { agent: "fake", model: null, thinkingLevel: null };
  const { mission } = await client.client.call("missions.create", {
    title: "Reef",
    icon: "🪸",
    goal: "The reef is mapped.",
    folders: [await addProject(client)],
    coordinator: agent,
    worker: agent,
    mode: "ask",
  });
  const { id } = mission;
  const session = mission.session!;
  await waitForState(client, session, "done");
  await client.client.call("sessions.send", { session, text: "question" });
  await waitForOpenRequests(client, session);
  await client.client.call("missions.pause", { id, paused: true });
  await stop(server);

  leave(fullBelow - 1);
  const restarted = await start("filling-disk");
  const cutOff = { pausedAt: expect.any(Number), cutOff: [session] };
  expect(await missionData(await connect(), id)).toMatchObject(cutOff);
  leave(roomFrom);
  await stop(restarted);
  await start("filling-disk");
  expect(await missionData(await connect(), id)).toMatchObject(cutOff);
}, 30_000);
