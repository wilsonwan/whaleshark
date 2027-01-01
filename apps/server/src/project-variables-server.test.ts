import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { join, relative } from "node:path";
import {
  changedVariablesFeature,
  maxAgentVariables,
  type AgentVariable,
} from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  agentPids,
  connect,
  dataDir,
  entityData,
  firstAgentPid,
  isRunning,
  known,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForState,
  waitUntilGone,
} from "./test-session-server.ts";
import { storedFiles, type ProtocolClient, type ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const secretsRoot = () => join(dataDir, "projects", "secrets");
const mode = (path: string) => lstatSync(path).mode & 0o7777;

async function lastAgentText(client: ProtocolClient, session: string): Promise<string> {
  const reply = known(await timeline(client, session))
    .filter((item) => item.kind === "agent")
    .at(-1);
  if (reply?.kind !== "agent") throw new Error("The agent said nothing");
  return reply.text;
}

async function reported(client: ProtocolClient, session: string): Promise<string> {
  expect(await turn(client, session, "variables")).toBe("done");
  return lastAgentText(client, session);
}

const setVariables = (client: ProtocolClient, project: string, env: AgentVariable[]) =>
  client.client.call("projects.setVariables", { project, env });

const closedLine = (session: string, owner: "agent" | "project") =>
  new RegExp(
    `Closed the agent of session ${session}: the environment variables of its ${owner} changed`,
  );

function storedFilesWith(value: string) {
  return storedFiles(dataDir)
    .filter(({ bytes }) => bytes.includes(value))
    .map(({ path }) => relative(dataDir, path));
}

async function newProject(client: ProtocolClient) {
  const path = join(dataDir, "..", "project-" + randomUUID());
  mkdirSync(path, { recursive: true });
  const { id } = (await client.client.call("projects.add", { path })).project;
  await client.client.call("projects.setTrust", { project: id, trust: "trusted" });
  return id;
}

const clearAgentVariables = (client: ProtocolClient) =>
  client.client.call("settings.update", { agentPreferences: { fake: {} } });

describe("on one server", () => {
  useSessionServers("all");

  let server: ServerProcess;

  beforeAll(async () => {
    server = await start();
  });

  test("folder keys survive a day and both replaced and withdrawn values can be restored", async () => {
    const client = await connect();
    const project = await newProject(client);
    const name = "WS_TEST_KEY";
    const set = (value: string | null) =>
      client.client.call("projects.setSecret", { project, name, value });
    await set("first test value");
    expect(
      (
        await refusal(
          client.client.call("projects.setSecret", {
            project,
            name,
            value: "a racing save",
            onlyIfAbsent: true,
          }),
        )
      ).code,
    ).toBe("already_exists");
    const file = join(secretsRoot(), project, "env-" + name);
    utimesSync(file, 1, 1);
    const session = await startSession(client, "fake", project);
    expect(await reported(client, session)).toBe("WS_TEST_KEY=[secret] (16)");
    await set("second test value");
    const first = (await client.client.call("projects.retiredSecrets", { project })).entries[0]!;
    expect(first.name).toBe(name);
    await set(null);
    expect(existsSync(file)).toBe(false);
    const removed = await client.client.call("projects.retiredSecrets", { project });
    expect(removed.entries).toHaveLength(2);
    expect(JSON.stringify(removed)).not.toContain("test value");
    await client.client.call("projects.restoreSecret", { project, id: first.id });
    expect(await reported(client, session)).toBe("WS_TEST_KEY=[secret] (16)");
  });

  test("a replacement stays in one folder across reconnects and unrelated writes from older clients", async () => {
    const one = await connect();
    const project = await newProject(one);
    const other = await newProject(one);
    const name = "PROXY_TOKEN";
    const value = "distinctive-" + randomUUID();
    const replacement = "replacement-" + randomUUID();
    await setVariables(one, project, [{ name: "OLD", value: "plain" }]);
    await one.client.call("projects.setSecret", { project, name, value, replace: "OLD" });
    const again = await connect();
    const reply = await again.client.call("projects.setSecret", {
      project,
      name,
      value: replacement,
    });
    const older = await connect(undefined, changedVariablesFeature);
    await setVariables(older, other, [{ name, value: "other" }]);
    await setVariables(older, project, [
      { name, secret: true },
      { name: "REGION", value: "west" },
    ]);
    const snapshot = await again.client.call("directory.subscribe", {});
    expect((await entityData(again, "project", project)).env).toEqual([
      { name, secret: true },
      { name: "REGION", value: "west" },
    ]);
    expect((await entityData(again, "project", other)).env).toEqual([{ name, value: "other" }]);
    for (const hidden of [value, replacement])
      expect(
        JSON.stringify([reply, snapshot, again.events, one.events, older.events]),
      ).not.toContain(hidden);
  });

  test("project variables go over agent variables, which go over inherited ones", async () => {
    const client = await connect();
    const project = await newProject(client);
    await client.client.call("settings.update", {
      agentPreferences: {
        fake: {
          env: [
            { name: "WS_TEST_BOTH", value: "agent" },
            { name: "WS_TEST_AGENT", value: "agent" },
          ],
        },
      },
    });
    await setVariables(client, project, [
      { name: "WS_TEST_BOTH", value: "project" },
      { name: "WS_TEST_PROJECT", value: "project" },
    ]);
    const session = await startSession(client, "fake", project);
    expect(await reported(client, session)).toBe(
      ["WS_TEST_AGENT=agent (5)", "WS_TEST_BOTH=project (7)", "WS_TEST_PROJECT=project (7)"].join(
        "\n",
      ),
    );
    const other = await startSession(client, "fake", await newProject(client));
    expect(await reported(client, other)).toBe(
      ["WS_TEST_AGENT=agent (5)", "WS_TEST_BOTH=agent (5)"].join("\n"),
    );
    await clearAgentVariables(client);
  });

  test("two apps that change different variables at once keep both changes", async () => {
    const [one, two] = await Promise.all([connect(), connect()]);
    const project = await newProject(one);
    const base = [
      { name: "WS_TEST_A", value: "1" },
      { name: "WS_TEST_B", value: "1" },
    ];
    await setVariables(one, project, base);
    const value = "token-" + randomUUID();
    const change = (client: ProtocolClient, env: AgentVariable[], changed: string[]) =>
      client.client.call("projects.setVariables", { project, env, changed });
    await Promise.all([
      one.client.call("projects.setSecret", { project, name: "WS_TEST_KEY", value }),
      change(two, [base[0]!, { name: "WS_TEST_B", value: "2" }], ["WS_TEST_B"]),
      change(one, [base[1]!], ["WS_TEST_A"]),
    ]);
    expect((await entityData(one, "project", project)).env).toEqual([
      { name: "WS_TEST_B", value: "2" },
      { name: "WS_TEST_KEY", secret: true },
    ]);
    expect(storedFilesWith(value)).toHaveLength(1);

    await change(one, [{ name: "WS_TEST_B", value: "3" }], ["WS_TEST_B"]);
    await change(two, [{ name: "WS_TEST_B", value: "4" }], ["WS_TEST_B"]);
    expect((await entityData(one, "project", project)).env?.[0]).toEqual({
      name: "WS_TEST_B",
      value: "4",
    });
  });

  test("a change is refused when it would leave a project with too many variables", async () => {
    const client = await connect();
    const project = await newProject(client);
    const full = Array.from({ length: maxAgentVariables }, (_, at) => ({
      name: `WS_TEST_${at}`,
      value: "x",
    }));
    await setVariables(client, project, full);
    const one = { project, env: [{ name: "WS_TEST_MORE", value: "x" }], changed: ["WS_TEST_MORE"] };
    expect(await refusal(client.client.call("projects.setVariables", one))).toMatchObject({
      code: "invalid_params",
      message: "A folder has at most 32 environment variables",
    });
    expect((await entityData(client, "project", project)).env).toEqual(full);
  });

  test("a missing project secret fails the turn with an error that names it and the project", async () => {
    const client = await connect();
    const project = await newProject(client);
    const value = "token-" + randomUUID();
    await client.client.call("projects.setSecret", { project, name: "WS_TEST_KEY", value });
    rmSync(join(secretsRoot(), project, "env-WS_TEST_KEY"));
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "hello")).toBe("error");
    const { name } = await entityData(client, "project", project);
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error: `The secret environment variable WS_TEST_KEY of the folder ${name} is missing or cannot be read. Save its value again in Settings.`,
    });
  });

  const changes: {
    owner: "agent" | "project";
    how: string;
    change: (client: ProtocolClient, project: string, value: string) => Promise<unknown>;
    shown: (value: string) => string;
  }[] = [
    {
      owner: "project",
      how: "the project's list",
      change: (client, project, value) =>
        setVariables(client, project, [{ name: "WS_TEST_VALUE", value }]),
      shown: (value) => `WS_TEST_VALUE=${value} (${value.length})`,
    },
    {
      owner: "project",
      how: "a project secret",
      change: (client, project, value) =>
        client.client.call("projects.setSecret", { project, name: "WS_TEST_VALUE", value }),
      shown: (value) => `WS_TEST_VALUE=[secret] (${value.length})`,
    },
    {
      owner: "agent",
      how: "the agent's settings",
      change: (client, _project, value) =>
        client.client.call("settings.update", {
          agentPreferences: { fake: { env: [{ name: "WS_TEST_VALUE", value }] } },
        }),
      shown: (value) => `WS_TEST_VALUE=${value} (${value.length})`,
    },
    {
      owner: "agent",
      how: "an agent secret",
      change: (client, _project, value) =>
        client.client.call("agents.setSecret", { agent: "fake", name: "WS_TEST_VALUE", value }),
      shown: (value) => `WS_TEST_VALUE=[secret] (${value.length})`,
    },
  ];

  test.each(changes)(
    "a change to $how closes an idle agent at once and a working one when its turn ends, and the next turn gets the new value",
    async ({ owner, change, shown }) => {
      const client = await connect();
      const project = await newProject(client);
      await change(client, project, "first");
      const idle = await startSession(client, "fake", project);
      expect(await reported(client, idle)).toBe(shown("first"));
      const idlePid = await firstAgentPid(server, idle);

      await change(client, project, "second-value");
      await waitUntilGone(idlePid);
      await server.waitForLog(closedLine(idle, owner));
      expect(await reported(client, idle)).toBe(shown("second-value"));
      expect(new Set(agentPids(server, idle)).size).toBe(2);

      const working = await startSession(client, "fake", project);
      const from = client.events.length;
      await client.client.call("sessions.send", { session: working, text: "slow" });
      await waitForState(client, working, "working", from);
      const workingPid = await firstAgentPid(server, working);

      await change(client, project, "third-value");
      expect(isRunning(workingPid)).toBe(true);
      expect(server.stderr()).not.toMatch(closedLine(working, owner));

      await client.client.call("sessions.stop", { session: working });
      await waitUntilGone(workingPid);
      await server.waitForLog(closedLine(working, owner));
      expect(await reported(client, working)).toBe(shown("third-value"));
      if (owner === "agent") await clearAgentVariables(client);
    },
  );

  test("a change to another project's variables closes nothing", async () => {
    const client = await connect();
    const project = await newProject(client);
    const session = await startSession(client, "fake", project);
    expect(await turn(client, session, "silent")).toBe("done");
    const [pid] = agentPids(server, session);
    await setVariables(client, await newProject(client), [{ name: "WS_TEST_VALUE", value: "x" }]);
    await setVariables(client, project, []);
    expect(isRunning(pid as number)).toBe(true);
    expect(server.stderr()).not.toMatch(closedLine(session, "project"));
  });

  test("a project secret goes only to its private file, reaches the agent, and clients get its name alone; one for a missing project or too short is refused; the values of a project that is gone are deleted when the server starts", async () => {
    const first = server;
    let client = await connect();
    const value = "token-" + randomUUID();
    const unknown = client.client.call("projects.setSecret", {
      project: randomUUID(),
      name: "WS_TEST_KEY",
      value,
    });
    expect((await refusal(unknown)).code).toBe("not_found");
    expect(storedFilesWith(value)).toEqual([]);
    const project = await newProject(client);
    const short = client.client.call("projects.setSecret", {
      project,
      name: "WS_TEST_KEY",
      value: "abc",
    });
    expect(await refusal(short)).toEqual({
      code: "invalid_params",
      message: "A secret value needs at least four characters.",
    });

    await client.client.call("projects.setSecret", { project, name: "WS_TEST_KEY", value });
    expect((await entityData(client, "project", project)).env).toEqual([
      { name: "WS_TEST_KEY", secret: true },
    ]);
    const folder = join(secretsRoot(), project);
    for (const path of [join(dataDir, "projects"), secretsRoot(), folder])
      expect(mode(path)).toBe(0o700);
    expect(readdirSync(folder)).toEqual(["env-WS_TEST_KEY"]);
    expect(mode(join(folder, "env-WS_TEST_KEY"))).toBe(0o600);
    expect(storedFilesWith(value)).toEqual([
      join("projects", "secrets", project, "env-WS_TEST_KEY"),
    ]);
    expect(JSON.stringify(client.events).includes(value)).toBe(false);

    const session = await startSession(client, "fake", project);
    expect(await reported(client, session)).toBe(`WS_TEST_KEY=[secret] (${value.length})`);
    expect(JSON.stringify(client.events).includes(value)).toBe(false);
    await stop(first);

    const gone = join(secretsRoot(), randomUUID());
    mkdirSync(gone, { mode: 0o700 });
    server = await start();
    const next = server;
    expect(existsSync(gone)).toBe(false);
    expect(readdirSync(folder)).toEqual(["env-WS_TEST_KEY"]);

    client = await connect();
    await setVariables(client, project, []);
    expect(existsSync(folder)).toBe(false);
    expect((await entityData(client, "project", project)).env).toBeUndefined();
    await stop(next);
    for (const server of [first, next])
      expect((server.stdout() + server.stderr()).includes(value)).toBe(false);
  });
});
