import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import {
  agentFieldsFeature,
  agentPreferencesSaveExample,
  encodeMessage,
  preamble,
  protocolMajor,
  settingsEntityId,
  type AgentPreferences,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  addProject,
  connect,
  dataDir,
  entityData,
  known,
  refusal,
  socketPath,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
} from "./test-session-server.ts";
import { RawClient, storedFiles, type ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 30000 });
useSessionServers();

const agentFolder = () => join(dataDir, "agents", "secrets", "fake");
const secretFile = () => join(agentFolder(), "env-SERVICE_TOKEN");
const mode = (path: string) => lstatSync(path).mode & 0o7777;

async function variables(client: ProtocolClient) {
  return (await entityData(client, "settings", settingsEntityId)).agentPreferences?.fake?.env;
}

function storedFilesWith(value: string) {
  return storedFiles(dataDir)
    .filter(({ bytes }) => bytes.includes(value))
    .map(({ path }) => relative(dataDir, path));
}

test("a secret value goes only to its private file, and the app gets back its name alone; removing or unticking it deletes its file, and a plain value then lives in the settings", async () => {
  const running = await start();
  const client = await connect();
  const value = "token-" + randomUUID();
  const raw = await RawClient.connect(socketPath);
  raw.hello();
  const call = async (id: number, method: string, params: unknown) => {
    raw.write(encodeMessage({ type: "request", id, method, params }));
    return raw.reply(id);
  };
  await call(1, "directory.subscribe", {});
  const reply = await call(2, "agents.setSecret", {
    agent: "fake",
    name: "SERVICE_TOKEN",
    value,
  });
  expect(reply).toMatchObject({ type: "reply", id: 2, result: {} });
  await call(3, "directory.subscribe", {});

  expect(Buffer.concat(raw.bytes).includes(value)).toBe(false);
  expect(Buffer.concat(raw.bytes).includes("SERVICE_TOKEN")).toBe(true);
  expect(JSON.stringify(client.events).includes(value)).toBe(false);
  expect(await variables(client)).toEqual([{ name: "SERVICE_TOKEN", secret: true }]);
  for (const folder of [join(dataDir, "agents"), join(dataDir, "agents", "secrets"), agentFolder()])
    expect(mode(folder)).toBe(0o700);
  expect(readdirSync(agentFolder())).toEqual(["env-SERVICE_TOKEN"]);
  expect(mode(secretFile())).toBe(0o600);
  expect(storedFilesWith(value)).toEqual([join("agents", "secrets", "fake", "env-SERVICE_TOKEN")]);

  const replaced = value + "-next";
  await client.client.call("agents.setSecret", {
    agent: "fake",
    name: "SERVICE_TOKEN",
    value: replaced,
  });
  expect(readFileSync(secretFile(), "utf8")).toBe(replaced);
  expect(readdirSync(agentFolder())).toEqual(["env-SERVICE_TOKEN"]);
  raw.destroy();
  const again = await connect();
  expect(await variables(again)).toEqual([{ name: "SERVICE_TOKEN", secret: true }]);
  const newer = "renewed-" + randomUUID();
  const updated = await again.client.call("agents.setSecret", {
    agent: "fake",
    name: "SERVICE_TOKEN",
    value: newer,
  });
  const snapshot = await again.client.call("directory.subscribe", {});
  for (const hidden of [value, replaced, newer])
    expect(JSON.stringify([updated, snapshot, again.events, client.events])).not.toContain(hidden);
  expect(readFileSync(secretFile(), "utf8")).toBe(newer);

  const secret = { agent: "fake", name: "SERVICE_TOKEN" };
  await client.client.call("agents.setSecret", { ...secret, value: "first-value" });
  await client.client.call("agents.setSecret", { ...secret, value: null });
  expect(existsSync(secretFile())).toBe(false);
  expect(await variables(client)).toBeUndefined();

  await client.client.call("agents.setSecret", { ...secret, value: "second-value" });
  await client.client.call("agents.setSecret", { ...secret, value: null });
  await client.client.call("settings.update", {
    agentPreferences: { fake: { env: [{ name: "SERVICE_TOKEN", value: "plain value" }] } },
  });
  expect(existsSync(secretFile())).toBe(false);
  expect(await variables(client)).toEqual([{ name: "SERVICE_TOKEN", value: "plain value" }]);

  await client.client.call("agents.setSecret", { ...secret, value: "third-value" });
  expect(await variables(client)).toEqual([{ name: "SERVICE_TOKEN", secret: true }]);
  await client.client.call("settings.update", { agentPreferences: { fake: {} } });
  expect(existsSync(agentFolder())).toBe(false);

  const short = await refusal(client.client.call("agents.setSecret", { ...secret, value: "abc" }));
  expect(short).toEqual({
    code: "invalid_params",
    message: "A secret value needs at least four characters.",
  });
  await stop(running);
  expect((running.stdout() + running.stderr()).includes(value)).toBe(false);
});

test("a missing or unreadable secret file fails the turn with an error that names the variable and holds no value", async () => {
  const running = await start();
  const client = await connect();
  const project = await addProject(client);
  const values: string[] = [];
  for (const spoil of [() => rmSync(secretFile()), () => chmodSync(secretFile(), 0o644)]) {
    const value = "token-" + randomUUID();
    values.push(value);
    await client.client.call("agents.setSecret", { agent: "fake", name: "SERVICE_TOKEN", value });
    const session = await startSession(client, "fake", project);
    spoil();
    expect(await turn(client, session, "hello")).toBe("error");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error:
        "The secret environment variable SERVICE_TOKEN of this agent is missing or cannot be read. Save its value again in Settings.",
    });
  }
  await stop(running);
  for (const value of values) {
    expect(JSON.stringify(client.events).includes(value)).toBe(false);
    expect((running.stdout() + running.stderr()).includes(value)).toBe(false);
  }
});

test("every connection is told to read an agent's models again when a secret, a variable or an added model changes", async () => {
  await start();
  const one = await connect();
  const two = await connect();
  const told = () =>
    two.events.flatMap((event) =>
      event.name === "agents.modelsChanged" ? [(event.data as { agent: string }).agent] : [],
    );
  const update = (agentPreferences: AgentPreferences) =>
    one.client.call("settings.update", { agentPreferences });

  await one.client.call("agents.setSecret", {
    agent: "fake",
    name: "SERVICE_TOKEN",
    value: "first-value",
  });
  await vi.waitFor(() => expect(told()).toContain("fake"));
  await two.client.call("agents.list", {});
  const before = told().length;
  await update({ fake: { env: [{ name: "REGION", value: "one" }] } });
  await vi.waitFor(() => expect(told()).toHaveLength(before + 1));
  const added = { env: [{ name: "REGION", value: "one" }], added: [{ id: "mine" }] };
  await update({ fake: added });
  await vi.waitFor(() => expect(told()).toHaveLength(before + 2));
  await update({ fake: { ...added, hidden: ["mine"] } });
  await two.client.call("agents.list", {});
  expect(told()).toHaveLength(before + 2);
  expect(new Set(told())).toEqual(new Set(["fake"]));
});

test("an agent signed in only through its variables is checked and lists its models with them, and is checked again when they change", async () => {
  const running = await start("keyed");
  const client = await connect();
  const keyed = async () =>
    (await client.client.call("agents.list", {})).agents.find((agent) => agent.id === "keyed");
  const models = () => client.client.call("agents.models", { agent: "keyed" });
  const token = { agent: "keyed", name: "KEYED_TOKEN" };
  const good = "good-" + randomUUID();
  const bad = "bad-" + randomUUID();

  expect(await keyed()).toMatchObject({
    state: "signed-out",
    message: "Set KEYED_TOKEN to sign in.",
  });
  await client.client.call("agents.setSecret", { ...token, value: good });
  expect(await keyed()).toMatchObject({ state: "ready" });
  expect((await models()).models.length).toBeGreaterThan(0);

  await client.client.call("agents.setSecret", { ...token, value: bad });
  expect(await keyed()).toMatchObject({
    state: "signed-out",
    message: "Keyed refused the token [secret].",
  });
  expect(await refusal(models())).toEqual({
    code: "agent_unavailable",
    message: "Keyed refused the token [secret].",
  });

  await client.client.call("agents.setSecret", { ...token, value: null });
  expect(await keyed()).toMatchObject({
    state: "signed-out",
    message: "Set KEYED_TOKEN to sign in.",
  });

  await client.client.call("settings.update", {
    agentPreferences: { keyed: { env: [{ name: "KEYED_TOKEN", value: "good-plain" }] } },
  });
  expect(await keyed()).toMatchObject({ state: "ready" });
  await client.client.call("settings.update", { agentPreferences: { keyed: {} } });
  expect(await keyed()).toMatchObject({
    state: "signed-out",
    message: "Set KEYED_TOKEN to sign in.",
  });

  await client.client.call("agents.setSecret", { ...token, value: good });
  expect(await keyed()).toMatchObject({ state: "ready" });
  rmSync(join(dataDir, "agents", "secrets", "keyed", "env-KEYED_TOKEN"));
  await client.client.call("settings.update", {
    agentPreferences: {
      keyed: {
        env: [
          { name: "KEYED_TOKEN", secret: true },
          { name: "OTHER", value: "1" },
        ],
      },
    },
  });
  const missing =
    "The secret environment variable KEYED_TOKEN of this agent is missing or cannot be read. Save its value again in Settings.";
  expect(await keyed()).toMatchObject({ state: "unknown", message: missing });
  expect(await refusal(models())).toEqual({ code: "agent_unavailable", message: missing });

  for (const value of [good, bad])
    expect(JSON.stringify(client.events).includes(value)).toBe(false);
  await stop(running);
  for (const value of [good, bad])
    expect((running.stdout() + running.stderr()).includes(value)).toBe(false);
});

describe("saving the agents from the phone", () => {
  const { saved, sent } = agentPreferencesSaveExample;
  const file = (agent: string) => join(dataDir, "agents", "secrets", agent, "env-SERVICE_TOKEN");

  async function withVariables() {
    await start();
    const client = await connect();
    await client.client.call("settings.update", { agentPreferences: saved });
    const values = { fake: "token-" + randomUUID(), other: "token-" + randomUUID() };
    for (const [agent, value] of Object.entries(values))
      await client.client.call("agents.setSecret", { agent, name: "SERVICE_TOKEN", value });
    const preferences = async () =>
      (await entityData(client, "settings", settingsEntityId)).agentPreferences;
    const kept = () => {
      for (const [agent, value] of Object.entries(values))
        expect(readFileSync(file(agent), "utf8")).toBe(value);
    };
    kept();
    return { client, preferences, kept };
  }

  async function phone(features: string[]) {
    const raw = await RawClient.connect(socketPath);
    raw.write(
      preamble,
      encodeMessage({
        type: "hello",
        protocol: protocolMajor,
        features,
        app: { name: "whaleshark-android", version: "1.0.0" },
      }),
    );
    let id = 0;
    return async (agentPreferences: unknown) => {
      raw.write(
        encodeMessage({
          type: "request",
          id: ++id,
          method: "settings.update",
          params: { agentPreferences },
        }),
      );
      expect(await raw.reply(id)).toMatchObject({ result: {} });
    };
  }

  test("what it sends after hiding a model keeps the variables of every agent and their secret values", async () => {
    const { preferences, kept } = await withVariables();
    await (
      await phone([agentFieldsFeature])
    )(sent);
    expect(await preferences()).toEqual(sent);
    kept();
  });

  test("an earlier version, which knows no variables, does not remove them", async () => {
    const { preferences, kept } = await withVariables();
    const save = await phone(["favorites"]);
    await save({ fake: { hidden: ["b"] }, other: { off: true } });
    expect(await preferences()).toEqual(sent);
    await save({ fake: { hidden: ["b"] } });
    expect(await preferences()).toEqual({ ...sent, other: { env: saved.other!.env } });
    kept();
  });

  test("a version that knows them, and the desktop app, can still remove them", async () => {
    const { client, preferences } = await withVariables();
    await (
      await phone([agentFieldsFeature])
    )({ other: saved.other! });
    expect(await preferences()).toEqual({ other: saved.other! });
    expect(existsSync(file("fake"))).toBe(false);
    await client.client.call("settings.update", { agentPreferences: { other: { off: true } } });
    expect(await preferences()).toEqual({ other: { off: true } });
    expect(existsSync(file("other"))).toBe(false);
  });
});
