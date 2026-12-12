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
import { withTimeout, type ProtocolClient } from "../test-support.ts";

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

test("each open request follows its directory change, stops are silent and only subscribers see the two turn outcomes", async () => {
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
    ["question", "question"],
    ["secret", "tools-secret"],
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

test("a returning client finds just the notifications still standing in the same epoch", async () => {
  const server = await runServer();
  const away = await connect();
  const { epoch } = await subscribe(away);
  away.close();
  const client = await connect();
  const project = await addProject(client);
  const done = await startSession(client, "fake", project);
  const waiting = await startSession(client, "fake", project, "ask");
  for (const [session, text, state] of [
    [done, "silent", "done"],
    [waiting, "approval", "needs-you"],
  ] as const) {
    await client.client.call("sessions.send", { session, text });
    await client.waitForEvent(
      (event) =>
        event.name === "directory.changed" &&
        event.data.entities.some(
          (entity) =>
            entity.kind === "session" && entity.id === session && entity.data.state === state,
        ),
      15000,
    );
  }
  const back = await connect();
  const reply = await subscribe(back);
  expect(reply).toMatchObject({
    epoch,
    notifications: [
      { session: done, cause: "finished", request: null },
      { session: waiting, cause: "needs-you", request: { kind: "approval" } },
    ],
  });
  await client.client.call("sessions.markRead", { session: done });
  expect(await subscribe(back)).toEqual({ epoch, notifications: [reply.notifications[1]] });
  await client.client.call("sessions.stop", { session: waiting });
  await client.client.call("sessions.send", { session: done, text: "fail" });
  await waitForCause(back, "failed", done);
  expect(sent(back).map((event) => event.notification.cause)).toEqual(["failed"]);
  await stop(server);
}, 30000);

test.each(["SIGTERM", "SIGKILL"] as const)(
  "after %s no old notification survives or precedes the next finish",
  async (signal) => {
    const server = await runServer();
    const client = await connect();
    const { epoch } = await subscribe(client);
    const session = await startSession(client, "fake", undefined, "ask");
    const killed = signal === "SIGKILL";
    await client.client.call("sessions.send", { session, text: killed ? "approval" : "silent" });
    await waitForCause(client, killed ? "needs-you" : "finished", session);
    if (killed) {
      server.child.kill(signal);
      await withTimeout(server.exited, 10000, "the server to exit");
    } else await stop(server);

    const restarted = await runServer();
    const back = await connect();
    const reply = await subscribe(back);
    expect(reply.epoch).not.toBe(epoch);
    expect(reply.notifications).toEqual([]);
    expect(await entityData(back, "session", session)).toMatchObject(
      killed ? { state: "stopped", request: null } : { state: "done", unread: true },
    );
    await back.client.call("sessions.send", { session, text: "silent" });
    await waitForCause(back, "finished", session);
    expect(sent(back)).toMatchObject([
      { epoch: reply.epoch, notification: { session, cause: "finished" } },
    ]);
    await stop(restarted);
  },
  30000,
);
