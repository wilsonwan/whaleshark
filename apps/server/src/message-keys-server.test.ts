import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { beforeAll, expect, test } from "vite-plus/test";
import { claudeCodeId } from "./claude-code.ts";
import { maxHeldArchived } from "./sessions.ts";
import {
  addProject,
  connect,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForEmptyQueue,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

useSessionServers("all");

let server: ServerProcess;
let project: string;

const startPaced = () => start("sessions", { WHALESHARK_FAKE_PACED: "1" });

beforeAll(async () => {
  server = await startPaced();
  project = await addProject(await connect());
});

type Delivery = "start" | "queue" | "steer";

const send = (
  client: ProtocolClient,
  session: string,
  text: string,
  key?: string,
  delivery?: Delivery,
) => client.client.call("sessions.send", { session, text, key, delivery });

async function users(client: ProtocolClient, session: string) {
  return known(await timeline(client, session)).flatMap((item) =>
    item.kind === "user" ? [{ id: item.id, text: item.text }] : [],
  );
}

const queued = async (client: ProtocolClient, session: string) =>
  (await client.client.call("sessions.queue", { session })).entries.map(({ id, kind }) => ({
    id,
    kind,
  }));

test("a message whose reply was lost is sent again with its key and is there once, also after a restart", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const key = randomUUID();
  const lost = await connect();
  await send(lost, session, "silent once", key);
  lost.close();
  await waitForState(client, session, "done");

  expect(await send(client, session, "silent once", key)).toEqual({});
  expect(await users(client, session)).toEqual([{ id: key, text: "silent once" }]);
  await stop(server);

  server = await startPaced();
  const later = await connect();
  expect(await send(later, session, "silent once", key)).toEqual({});
  expect(await users(later, session)).toEqual([{ id: key, text: "silent once" }]);
  await send(later, session, "silent once", randomUUID());
  expect(await users(later, session)).toHaveLength(2);
});

test("going back and starting a new turn leaves a lost reply safe to retry", async () => {
  const other = await connect();
  const session = await startSession(other, claudeCodeId, project);
  const key = randomUUID();
  const lost = await connect();
  await send(lost, session, "remember original", key);
  lost.close();
  await waitForState(other, session, "done");

  await other.client.call("sessions.goBack", { session, item: key, keepFiles: true });
  expect(await turn(other, session, "remember replacement")).toBe("done");
  const before = await timeline(other, session);
  const later = await connect();
  expect(await send(later, session, "remember original", key)).toEqual({});
  expect(await timeline(other, session)).toEqual(before);

  expect(await turn(other, session, "remember")).toBe("done");
  expect(known(await timeline(other, session)).at(-1)).toMatchObject({
    kind: "agent",
    text: "I know: remember replacement | remember",
  });
});

test("a message that waits keeps its key through a restart, its own turn and being removed", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const [first, removed] = [randomUUID(), randomUUID()];
  await send(client, session, "slow");
  for (let time = 0; time < 2; time++) {
    await send(client, session, "silent first", first, "queue");
    await send(client, session, "silent removed", removed, "queue");
  }
  const entry = { id: first, kind: "follow-up" };
  expect(await queued(client, session)).toEqual([entry, { id: removed, kind: "follow-up" }]);
  await client.client.call("sessions.unqueue", { session, entry: removed });
  await send(client, session, "silent removed", removed, "queue");
  expect(await queued(client, session)).toEqual([entry]);
  await stop(server);

  server = await startPaced();
  const later = await connect();
  await send(later, session, "silent first", first);
  expect(await queued(later, session)).toEqual([entry]);
  await send(later, session, "silent now");
  await waitForEmptyQueue(later, session);
  await send(later, session, "silent first", first, "queue");
  await send(later, session, "silent removed", removed, "queue");
  expect(await users(later, session)).toEqual([
    expect.objectContaining({ text: "slow" }),
    expect.objectContaining({ text: "silent now" }),
    { id: first, text: "silent first" },
  ]);
});

test("retrying a removed message after cache eviction leaves the session archived", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const key = randomUUID();
  await send(client, session, "slow");
  await send(client, session, "silent removed", key, "queue");
  await client.client.call("sessions.unqueue", { session, entry: key });
  await client.client.call("sessions.stop", { session });
  await client.client.call("sessions.archive", { session, archived: true });
  for (let index = 0; index < maxHeldArchived * 2; index++) {
    const other = await startSession(client, "fake", project);
    await client.client.call("sessions.archive", { session: other, archived: true });
  }

  expect(await send(client, session, "silent removed", key, "queue")).toEqual({});
  const { sessions } = await client.client.call("sessions.get", { sessions: [session] });
  expect(sessions[0]?.data.archivedAt).toEqual(expect.any(Number));
  expect(await users(client, session)).toEqual([expect.objectContaining({ text: "slow" })]);
});

test("a message that steers is taken once", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const key = randomUUID();
  await send(client, session, "late-steer");
  await waitForAgentItem(client, session);
  for (let time = 0; time < 2; time++) await send(client, session, "use the helper", key, "steer");
  await waitForState(client, session, "done");
  await send(client, session, "use the helper", key, "steer");
  expect(await users(client, session)).toEqual([
    expect.objectContaining({ text: "late-steer" }),
    { id: key, text: "use the helper" },
  ]);
});

test("a message that was refused is taken when it comes again, and a key counts for its own session", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const other = await startSession(client, "fake", project);
  const key = randomUUID();
  await send(client, session, "slow");
  expect(await refusal(send(client, session, "silent", key, "start"))).toMatchObject({
    code: "session_busy",
  });
  await client.client.call("sessions.stop", { session });
  await send(client, session, "silent", key);
  await send(client, other, "silent", key);
  expect((await users(client, session)).at(-1)).toEqual({ id: key, text: "silent" });
  expect(await users(client, other)).toEqual([{ id: key, text: "silent" }]);
  expect(await refusal(send(client, session, "silent", "not-a-uuid"))).toMatchObject({
    code: "invalid_params",
  });
});

test.each(["unqueue", "sendQueued"] as const)(
  "a refresh still in transit cannot authorize %s of an edit",
  async (action) => {
    const older = await connect();
    const editor = await connect();
    const session = await startSession(editor, "fake", project);
    const entry = randomUUID();
    await send(editor, session, "late-steer");
    await waitForAgentItem(editor, session);
    await send(editor, session, "old", entry, "queue");
    await queued(older, session);
    await editor.client.call("sessions.editQueued", { session, entry, text: "use the helper" });
    await queued(editor, session);
    const act = () => older.client.call(`sessions.${action}`, { session, entry });
    expect(await refusal(act())).toMatchObject({ code: "conflict" });
    older.socket.pause();
    const refreshed = older.client.call("sessions.queue", { session });
    await once(older.socket, "readable");
    const stale = refusal(act());
    older.socket.resume();
    expect((await refreshed).entries).toMatchObject([{ id: entry, revision: 1 }]);
    expect(await stale).toMatchObject({ code: "conflict" });
    expect(await refusal(act())).toMatchObject({ code: "conflict" });
    await editor.client.call(`sessions.${action}`, { session, entry, revision: 1 });
    await editor.client.call("sessions.stop", { session });
  },
);

test("Undo and Send now keep the key of a message", async () => {
  const client = await connect();
  const session = await startSession(client, "fake", project);
  const [undone, between] = [randomUUID(), randomUUID()];
  const act = (method: "unqueue" | "restoreQueued" | "sendQueued", entry: string) =>
    client.client.call(`sessions.${method}`, { session, entry });
  await send(client, session, "late-steer");
  await waitForAgentItem(client, session);
  await send(client, session, "silent undone", undone, "queue");
  await send(client, session, "use the helper", between, "queue");

  await act("unqueue", undone);
  await send(client, session, "silent undone", undone, "queue");
  expect(await queued(client, session)).toEqual([{ id: between, kind: "follow-up" }]);
  await act("restoreQueued", undone);
  await send(client, session, "silent undone", undone, "queue");
  expect(await queued(client, session)).toEqual([
    { id: undone, kind: "follow-up" },
    { id: between, kind: "follow-up" },
  ]);

  await act("sendQueued", between);
  await waitForEmptyQueue(client, session);
  await waitForState(client, session, "done");
  for (const [text, key] of [
    ["silent undone", undone],
    ["use the helper", between],
  ] as const)
    await send(client, session, text, key);
  expect(await users(client, session)).toEqual([
    expect.objectContaining({ text: "late-steer" }),
    { id: between, text: "use the helper" },
    { id: undone, text: "silent undone" },
  ]);
});
