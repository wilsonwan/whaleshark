import { expect, test } from "vite-plus/test";
import { turnedOffText } from "@whaleshark/protocol";
import {
  addProject,
  connect,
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
