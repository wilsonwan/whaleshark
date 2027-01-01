import { expect, test } from "vite-plus/test";
import { turnedOffText } from "@whaleshark/protocol";
import {
  addProject,
  connect,
  entityData,
  home,
  stop,
  waitForOpenRequests,
  waitForState,
  refusal,
  start,
  startSession,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

test("a model added by id is listed and can start a session", async () => {
  await start("switch-agent");
  const client = await connect();
  await client.client.call("settings.update", {
    agentPreferences: { fake: { added: [{ id: "added-one", name: "Added one" }] } },
  });
  const { models } = await client.client.call("agents.models", { agent: "fake" });
  expect(models.at(-1)).toMatchObject({ id: "added-one", name: "Added one", added: true });
  const project = await addProject(client);
  const started = await client.client.call("sessions.start", {
    project,
    agent: "fake",
    model: "added-one",
  });
  expect(started.session.id).toBeTruthy();
}, 60000);

test("a turned-off agent starts no session and takes no switch until it is turned on", async () => {
  await start("switch-agent");
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project);
  await client.client.call("settings.update", {
    agentPreferences: { fake: { off: true }, other: { off: true } },
  });
  expect(await refusal(startSession(client, "fake", project))).toEqual({
    code: "agent_unavailable",
    message: turnedOffText,
  });
  expect(
    await refusal(client.client.call("sessions.switchAgent", { session, agent: "other" })),
  ).toEqual({ code: "agent_unavailable", message: turnedOffText });
  await client.client.call("settings.update", { agentPreferences: {} });
  expect(await startSession(client, "fake", project)).toBeTruthy();
}, 60000);

test("two clients change independent folder choices that survive restart and reset to the computer", async () => {
  const server = await start("switch-agent");
  const first = await connect();
  const second = await connect();
  const project = await addProject(first);
  const elsewhere = (await second.client.call("projects.add", { path: home })).project.id;
  await first.client.call("settings.update", { agentPreferences: { other: { off: true } } });
  await Promise.all([
    first.client.call("projects.setChoices", {
      project,
      agentOverride: { agent: "fake", enabled: false },
    }),
    second.client.call("projects.setChoices", {
      project,
      agentOverride: { agent: "other", enabled: true },
    }),
  ]);
  await second.client.call("projects.setChoices", { project, startMode: "ask" });
  expect((await entityData(first, "project", project)).agentOverrides).toEqual({
    fake: false,
    other: true,
  });
  expect(await startSession(second, "other", project)).toBeTruthy();
  expect(await startSession(first, "fake", elsewhere)).toBeTruthy();
  expect(await refusal(startSession(first, "other", elsewhere))).toMatchObject({
    message: turnedOffText,
  });
  await stop(server);
  await start("switch-agent");
  const next = await connect();
  const blocked = { code: "agent_unavailable", message: expect.stringContaining("folder") };
  expect(await refusal(startSession(next, "fake", project))).toEqual(blocked);
  const session = await startSession(next, "other", project);
  expect(
    await refusal(next.client.call("sessions.switchAgent", { session, agent: "fake" })),
  ).toEqual(blocked);
  for (const agent of ["fake", "other"])
    await next.client.call("projects.setChoices", {
      project,
      agentOverride: { agent, enabled: null },
    });
  expect((await entityData(next, "project", project)).agentOverrides).toBeUndefined();
  expect(await startSession(next, "fake", project)).toBeTruthy();
  expect(await refusal(startSession(next, "other", project))).toMatchObject({
    message: turnedOffText,
  });
}, 60000);

test("a folder change leaves the question open and holds waiting work for the person", async () => {
  await start();
  const client = await connect();
  const project = await addProject(client);
  const session = await startSession(client, "fake", project, "ask");
  await client.client.call("sessions.send", { session, text: "approval" });
  const [request] = await waitForOpenRequests(client, session);
  await client.client.call("sessions.send", { session, delivery: "queue", text: "later" });
  await client.client.call("projects.setChoices", {
    project,
    agentOverride: { agent: "fake", enabled: false },
  });
  await client.client.call("sessions.answer", {
    session,
    request: request!.request,
    answer: { kind: "approval", choice: "deny" },
  });
  await waitForState(client, session, "done");
  const { entries } = await client.client.call("sessions.queue", { session });
  expect(entries).toMatchObject([{ text: "later", held: true }]);
  expect(
    await refusal(client.client.call("sessions.send", { session, text: "again" })),
  ).toMatchObject({
    code: "agent_unavailable",
    message: expect.stringContaining("folder"),
  });
}, 60000);
