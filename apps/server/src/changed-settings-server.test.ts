import { settingsEntityId, type Params, type PriceRow } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import {
  connect,
  entityData,
  refusal,
  start,
  stop,
  useSessionServers,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

useSessionServers();

type Update = Params<"settings.update">;

const change = (client: ProtocolClient, update: Update) =>
  client.client.call("settings.update", update);

const settings = (client: ProtocolClient) => entityData(client, "settings", settingsEntityId);

const secret = (client: ProtocolClient, name: string) =>
  client.client.call("agents.setSecret", { agent: "fake", name, value: "made-up-secret" });

const price = (model: string, input: number, agent: string | null = null): PriceRow => ({
  agent,
  model,
  input,
  output: 1,
  cacheRead: 1,
  cacheWrite: 1,
});

let server: ServerProcess;
let one: ProtocolClient;
let two: ProtocolClient;

beforeEach(async () => {
  server = await start();
  [one, two] = await Promise.all([connect(), connect()]);
});

test("another app sees the title key added and removed at the same address", async () => {
  const endpoint = { kind: "anthropic", address: "https://models.example.test/v1" } as const;
  await change(one, { titleApi: { ...endpoint, model: "sample" } });
  const latest = () =>
    two.events
      .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []))
      .findLast((entity) => entity.kind === "settings")?.data;
  await one.client.call("titleApi.setKey", { ...endpoint, key: "sample-key" });
  await expect.poll(latest).toMatchObject({ titleKeySet: true });
  await one.client.call("titleApi.removeKey", {});
  await expect.poll(latest).toMatchObject({ titleKeySet: false });
  expect(await two.client.call("titleApi.state", {})).toEqual({
    keySet: false,
    canWriteTitles: false,
  });
});

test("quick replies changed from the same snapshot survive a restart", async () => {
  const { quickReplies } = await settings(one);
  expect(quickReplies).toEqual({});
  await Promise.all([
    change(one, {
      quickReplies: { ...quickReplies, codex: true },
      changed: { quickReplies: ["codex"] },
    }),
    change(two, { quickReplies: { ...quickReplies, pi: true }, changed: { quickReplies: ["pi"] } }),
  ]);
  const both = { codex: true, pi: true };
  expect((await settings(one)).quickReplies).toEqual(both);
  expect((await settings(two)).quickReplies).toEqual(both);
  await stop(server);
  await start();
  const next = await connect();
  expect((await settings(next)).quickReplies).toEqual(both);
  await change(next, { quickReplies: { pi: false }, changed: { quickReplies: ["codex"] } });
  expect((await settings(next)).quickReplies).toEqual({ pi: true });
  await change(next, { quickReplies: { codex: false } });
  expect((await settings(next)).quickReplies).toEqual({ codex: false });
});

test("two apps that set up agents at once keep both changes", async () => {
  await change(one, {
    agentPreferences: { fake: { hidden: ["a"], startWith: "b" }, codex: { off: true } },
  });
  await Promise.all([
    change(one, {
      agentPreferences: { fake: { hidden: ["a", "c"], startWith: "b" }, codex: { off: true } },
      changed: { agentPreferences: ["fake/hidden"] },
    }),
    change(two, {
      agentPreferences: { fake: { hidden: ["a"] }, codex: { off: true } },
      changed: { agentPreferences: ["fake/startWith"] },
    }),
    change(two, {
      agentPreferences: { fake: { hidden: ["a"], startWith: "b" } },
      changed: { agentPreferences: ["codex/off"] },
    }),
  ]);
  expect((await settings(one)).agentPreferences).toEqual({ fake: { hidden: ["a", "c"] } });
});

test("a secret that one app saves for an agent stays when another changes that agent", async () => {
  const region = { name: "REEF_REGION", value: "north" };
  await Promise.all([
    secret(one, "REEF_KEY"),
    change(two, {
      agentPreferences: { fake: { off: true, env: [region] } },
      changed: { agentPreferences: ["fake/off", "fake/env/REEF_REGION"] },
    }),
  ]);
  const { fake } = (await settings(one)).agentPreferences!;
  expect(fake?.off).toBe(true);
  expect(fake?.env).toHaveLength(2);
  expect(fake?.env).toEqual(expect.arrayContaining([region, { name: "REEF_KEY", secret: true }]));
  await change(two, {
    agentPreferences: {},
    changed: { agentPreferences: ["fake/off", "fake/env/REEF_REGION"] },
  });
  expect((await settings(one)).agentPreferences).toEqual({
    fake: { env: [{ name: "REEF_KEY", secret: true }] },
  });
});

test("two apps that choose the models of agents at once keep both lists", async () => {
  await change(one, { onlyModels: { fake: ["a"], codex: ["x"] } });
  await Promise.all([
    change(one, {
      onlyModels: { fake: ["a", "b"], codex: ["x"] },
      changed: { onlyModels: ["fake"] },
    }),
    change(two, { onlyModels: { fake: ["a"] }, changed: { onlyModels: ["codex"] } }),
    change(two, { onlyModels: { opencode: ["y"] }, changed: { onlyModels: ["opencode"] } }),
  ]);
  expect((await settings(one)).onlyModels).toEqual({ fake: ["a", "b"], opencode: ["y"] });
});

test("two apps that change prices at once keep both prices", async () => {
  await change(one, { priceOverrides: [price("Reef", 1), price("Reef", 1, "fake")] });
  await Promise.all([
    change(one, {
      priceOverrides: [price("reef", 2), price("Reef", 1, "fake")],
      changed: { priceOverrides: ["/reef"] },
    }),
    change(two, {
      priceOverrides: [price("Reef", 1), price("Kelp", 3)],
      changed: { priceOverrides: ["fake/reef", "/kelp"] },
    }),
  ]);
  expect((await settings(one)).priceOverrides).toEqual([price("reef", 2), price("Kelp", 3)]);
});

test("the later of two changes of one entry wins, and a list that is not named is replaced", async () => {
  const model = (client: ProtocolClient, startWith: string) =>
    change(client, {
      agentPreferences: { fake: { startWith } },
      changed: { agentPreferences: ["fake/startWith"] },
    });
  await model(one, "a");
  await model(two, "b");
  expect((await settings(one)).agentPreferences).toEqual({ fake: { startWith: "b" } });
  await change(one, { agentPreferences: { codex: { off: true } }, changed: {} });
  expect((await settings(one)).agentPreferences).toEqual({ codex: { off: true } });
});

test("a change is refused when the lists of both apps together are too long", async () => {
  const full = Array.from({ length: 200 }, (_, index) => price(`m${index}`, 1));
  await change(one, { priceOverrides: full });
  const more = { priceOverrides: [price("Reef", 1)], changed: { priceOverrides: ["/reef"] } };
  expect(await refusal(change(two, more))).toMatchObject({ code: "invalid_params" });
  expect((await settings(one)).priceOverrides).toEqual(full);
});

test("two devices that answer for different agents at once both count, also after a restart", async () => {
  expect((await settings(one)).usageSources).toEqual({});
  await Promise.all([
    change(one, { usageSources: { fake: true }, changed: { usageSources: ["fake"] } }),
    change(two, { usageSources: { claudecode: false }, changed: { usageSources: ["claudecode"] } }),
  ]);
  const both = { fake: true, claudecode: false };
  expect((await settings(one)).usageSources).toEqual(both);
  await stop(server);
  await start();
  const next = await connect();
  expect((await settings(next)).usageSources).toEqual(both);
  expect((await next.client.call("usage.limits", {})).agents.slice(0, 2)).toMatchObject([
    { agent: "fake", state: "ok" },
    { agent: "claudecode", state: "missing", choice: "no" },
  ]);
});

test("the names and colours that two devices give at once both count, also after a restart", async () => {
  expect((await settings(one)).agentDetails).toEqual({});
  const reef = { name: "Reef", colour: "#d14343" };
  await Promise.all([
    change(one, { agentDetails: { fake: reef }, changed: { agentDetails: ["fake"] } }),
    change(two, {
      agentPreferences: { claudecode: { off: true } },
      agentDetails: { claudecode: { removed: true } },
      changed: { agentPreferences: ["claudecode/off"], agentDetails: ["claudecode"] },
    }),
  ]);
  const both = { fake: reef, claudecode: { removed: true } };
  expect((await settings(one)).agentDetails).toEqual(both);
  await stop(server);
  await start();
  const next = await connect();
  expect((await settings(next)).agentDetails).toEqual(both);

  const listed = async (id: string) =>
    (await next.client.call("agents.list", {})).agents.find((agent) => agent.id === id);
  const fake = await listed("fake");
  expect(fake).toMatchObject({ name: "Reef", usualName: expect.any(String) });
  expect(await listed("claudecode")).not.toHaveProperty("usualName");
  await change(next, { agentDetails: {}, changed: { agentDetails: ["fake"] } });
  expect(await listed("fake")).toMatchObject({ name: fake?.usualName });
  expect(await listed("fake")).not.toHaveProperty("usualName");
  expect((await settings(next)).agentDetails).toEqual({ claudecode: { removed: true } });
});

test.each([
  { name: "" },
  { name: " Reef" },
  { name: "Re\u0007ef" },
  { name: "r".repeat(41) },
  { colour: "red" },
  { colour: "#D14343" },
])("details of an agent such as %j are refused and change nothing", async (own) => {
  const reef = { fake: { name: "Reef" } };
  await change(one, { agentDetails: reef, changed: { agentDetails: ["fake"] } });
  const update = { agentDetails: { fake: own }, changed: { agentDetails: ["fake"] } };
  expect(await refusal(change(two, update))).toMatchObject({ code: "invalid_params" });
  expect((await settings(one)).agentDetails).toEqual(reef);
});

test("a cycle introduced by an entry merge rejects prices and names together", async () => {
  const first = { agent: null, model: "reef", countAs: "bay" };
  const second = { agent: "pi", model: "bay", countAs: "sea" };
  await change(one, { modelAliases: [first], changed: { modelAliases: ["/reef"] } });
  await change(two, { modelAliases: [second], changed: { modelAliases: ["pi/bay"] } });
  await change(one, { priceOverrides: [price("sea", 2)] });
  const kept = await settings(two);
  expect(kept.modelAliases).toEqual(expect.arrayContaining([first, second]));
  expect(
    await refusal(
      change(two, {
        modelAliases: [{ ...second, countAs: "REEF" }],
        priceOverrides: [],
        changed: { modelAliases: ["pi/bay"], priceOverrides: ["/sea"] },
      }),
    ),
  ).toMatchObject({ code: "invalid_params" });
  expect(await settings(one)).toEqual(kept);
  await change(one, { modelAliases: [], changed: { modelAliases: ["/reef"] } });
  expect((await settings(two)).modelAliases).toEqual([second]);
});
