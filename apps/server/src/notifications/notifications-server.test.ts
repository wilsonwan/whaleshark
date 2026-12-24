import { expect, test } from "vite-plus/test";
import {
  addProject,
  connect,
  entityData,
  start,
  startSession,
  stop,
  useSessionServers,
} from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";

useSessionServers();

function runServer() {
  return start("sessions", { WHALESHARK_TERMINAL_HOST: "detached" });
}

function subscribe(client: ProtocolClient) {
  return client.client.call("notifications.subscribe", {});
}

function sent(client: ProtocolClient) {
  return client.events.flatMap((event) =>
    event.name === "notifications.sent" ? [event.data] : [],
  );
}

async function waitForCause(client: ProtocolClient, cause: string, session: string) {
  await client.waitForEvent(
    (event) =>
      event.name === "notifications.sent" &&
      event.data.notification.cause === cause &&
      event.data.notification.session === session,
    15000,
  );
}

test("an open trust or approval request follows its directory change, stops are silent and only subscribers see the two turn outcomes", async () => {
  const server = await runServer();
  const first = await connect();
  const second = await connect();
  const other = await connect();
  const { epoch } = await first.client.call("directory.subscribe", {});
  expect(await subscribe(first)).toEqual({ epoch, notifications: [] });
  await subscribe(first);
  await subscribe(second);

  const project = await addProject(other, "ask");
  const expected = [];
  for (const [kind, text] of [
    ["trust", "silent"],
    ["approval", "approval"],
  ] as const) {
    const session = await startSession(other, "fake", project, "ask");
    await other.client.call("sessions.send", { session, text });
    await waitForCause(first, "needs-you", session);
    const index = first.events.findIndex(
      (event) => event.name === "notifications.sent" && event.data.notification.session === session,
    );
    const change = first.events[index - 1];
    if (change?.name !== "directory.changed")
      throw new Error("Expected the session change before the notification");
    const entity = change.data.entities[0];
    if (entity?.kind !== "session") throw new Error("Expected a session");
    expect(entity).toMatchObject({ id: session, data: { state: "needs-you", request: { kind } } });
    expected.push({
      epoch,
      notification: {
        id: expect.any(String),
        session,
        cause: "needs-you",
        request: { id: entity.data.request?.id, kind },
        at: expect.any(Number),
      },
    });
    await other.client.call("sessions.stop", { session });
    if (kind === "trust")
      await other.client.call("projects.setTrust", { project, trust: "trusted" });
  }

  const session = await startSession(other, "fake", project);
  for (const [text, cause] of [
    ["silent", "finished"],
    ["fail", "failed"],
  ] as const) {
    await other.client.call("sessions.send", { session, text });
    await waitForCause(first, cause, session);
    await waitForCause(second, cause, session);
    expected.push({
      epoch,
      notification: {
        id: expect.any(String),
        session,
        cause,
        request: null,
        at: expect.any(Number),
      },
    });
  }
  await other.client.call("ping", {});
  expect(sent(other)).toEqual([]);
  expect(sent(first)).toStrictEqual(expected);
  expect(sent(second)).toStrictEqual(sent(first));
  expect(await subscribe(first)).toEqual({
    epoch,
    notifications: [sent(first).at(-1)?.notification],
  });
  await stop(server);
}, 30000);

test("after a restart no old notification survives or precedes the next finish", async () => {
  const server = await runServer();
  const client = await connect();
  const { epoch } = await subscribe(client);
  const session = await startSession(client, "fake", undefined, "ask");
  await client.client.call("sessions.send", { session, text: "silent" });
  await waitForCause(client, "finished", session);
  await stop(server);

  const restarted = await runServer();
  const back = await connect();
  const reply = await subscribe(back);
  expect(reply.epoch).not.toBe(epoch);
  expect(reply.notifications).toEqual([]);
  expect(await entityData(back, "session", session)).toMatchObject({
    state: "done",
    unread: true,
  });
  await back.client.call("sessions.send", { session, text: "silent" });
  await waitForCause(back, "finished", session);
  expect(sent(back)).toMatchObject([
    { epoch: reply.epoch, notification: { session, cause: "finished" } },
  ]);
  await stop(restarted);
}, 30000);

test("every client hears that another hub was chosen, with the app that chose it", async () => {
  const server = await runServer();
  const chooser = await connect();
  const other = await connect();
  for (const client of [chooser, other]) await subscribe(client);
  const stamp = { at: Date.now(), count: 0, by: "00000000000a-1" };
  await chooser.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: null, stamp }],
  });
  await chooser.client.call("savedSettings.put", {
    settings: [
      {
        name: "hub.computer",
        value: "11111111-0000-4000-8000-000000000000",
        stamp: { ...stamp, count: 1 },
      },
    ],
  });
  await other.waitForEvent(
    (event) => event.name === "notifications.sent" && event.data.notification.change === "hub",
    15000,
  );
  expect(sent(other)).toMatchObject([
    {
      notification: {
        cause: "hub-changed",
        title: "Another computer is your hub now",
        by: "00000000000a",
      },
    },
  ]);
  expect((await subscribe(other)).notifications).toHaveLength(1);
  await stop(server);
});
