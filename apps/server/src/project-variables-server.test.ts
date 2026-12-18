import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AgentVariable } from "@whaleshark/protocol";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  agentPids,
  connect,
  dataDir,
  entityData,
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
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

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

function closedFor(server: ServerProcess, session: string, owner: "agent" | "project") {
  return server
    .stderr()
    .includes(
      `Closed the agent of session ${session}: the environment variables of its ${owner} changed`,
    );
}

function contentsIfPresent(path: string) {
  try {
    return lstatSync(path).isFile() ? readFileSync(path) : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function storedFilesWith(value: string) {
  return readdirSync(dataDir, { recursive: true, encoding: "utf8" }).filter(
    (file) => contentsIfPresent(join(dataDir, file))?.includes(value) === true,
  );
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
      error: `The secret environment variable WS_TEST_KEY of the project ${name} is missing or cannot be read. Save its value again in Settings.`,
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
      const [idlePid] = agentPids(server, idle);

      await change(client, project, "second-value");
      await waitUntilGone(idlePid as number);
      expect(closedFor(server, idle, owner)).toBe(true);
      expect(await reported(client, idle)).toBe(shown("second-value"));
      expect(new Set(agentPids(server, idle)).size).toBe(2);

      const working = await startSession(client, "fake", project);
      const from = client.events.length;
      await client.client.call("sessions.send", { session: working, text: "slow" });
      await waitForState(client, working, "working", from);
      const [workingPid] = agentPids(server, working);

      await change(client, project, "third-value");
      expect(isRunning(workingPid as number)).toBe(true);
      expect(closedFor(server, working, owner)).toBe(false);

      await client.client.call("sessions.stop", { session: working });
      await waitUntilGone(workingPid as number);
      expect(closedFor(server, working, owner)).toBe(true);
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
    expect(closedFor(server, session, "project")).toBe(false);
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
