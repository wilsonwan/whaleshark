import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  begin,
  lastAgentText,
  rawEntries,
  sentMethods,
  standInSessions,
} from "./acp-server-support.ts";
import {
  addProject,
  connect,
  entityData,
  folder,
  home,
  known,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
} from "./test-session-server.ts";
import type { ProtocolClient, ServerProcess } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers("all");
const agent = "acptest";
const setup = "acp-conversation";
const wait = { timeout: 10000, interval: 1 };
const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));
const signal = (name: string) => writeFileSync(join(folder, name), "");
function finish() {
  for (const step of [1, 2, 3, 4]) signal("step-" + step);
}

afterEach(() => {
  for (const name of readdirSync(folder))
    if (/^(?:(?:step|answer|take)-\d+|stand-in-script|release)$/u.test(name))
      rmSync(join(folder, name), { force: true });
});

let running: { readonly name: string; readonly server: ServerProcess } | undefined;

async function serve(name: string): Promise<ServerProcess> {
  if (running?.name !== name) {
    if (running) await stop(running.server);
    running = { name, server: await begin(name) };
  }
  return running.server;
}

let sharedProject: string | undefined;

async function projectFor(client: ProtocolClient): Promise<string> {
  sharedProject ??= await addProject(client);
  return sharedProject;
}

async function restart(name: string): Promise<ServerProcess> {
  if (running) await stop(running.server);
  running = undefined;
  return serve(name);
}

test("Copilot reports live commands, context and corrected model names and lists models without a session", async () => {
  await serve("copilot-conversation");
  const client = await connect();
  const agent = "copilot";
  const declaration = async () =>
    (await client.client.call("agents.list", {})).agents.find((row) => row.id === agent);
  const before = await declaration();
  expect(before).toMatchObject({
    tools: true,
    capabilities: {
      commands: true,
      compact: true,
      contextUsage: true,
      models: true,
      steer: false,
      images: false,
      files: false,
      relayedServers: false,
    },
  });
  const listed = await client.client.call("agents.models", { agent });
  expect(listed.models.map((row) => row.id)).toEqual(["one", "two", "three", "four", "auto"]);
  expect(await client.client.call("agents.models", { agent })).toEqual(listed);
  const sessions = standInSessions();
  const session = await startSession(client, agent, await projectFor(client), "ask");
  expect(await turn(client, session, "copilot-model-fix")).toBe("done");
  expect((await items(client, session)).filter((row) => row.kind === "agent")).toMatchObject([
    { text: "before", model: "Model one" },
    { text: "after", model: "Model three" },
  ]);
  expect(await turn(client, session, "/modelled  Keep Case")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("/modelled  Keep Case");
  const commands = async () =>
    (await client.client.call("sessions.commands", { session })).commands.map((row) => row.name);
  expect(await commands()).toEqual(["compact", "hello"]);
  expect(await turn(client, session, "copilot-commands")).toBe("done");
  expect(await commands()).toEqual(["compact", "review"]);
  const from = client.events.length;
  await client.client.call("sessions.compact", { session });
  await waitForState(client, session, "done", from);
  expect((await entityData(client, "session", session)).context).toMatchObject({
    used: 12,
    limit: 100,
  });
  expect((await items(client, session)).filter((row) => row.kind === "compaction")).toMatchObject([
    { trigger: "manual", status: "done" },
  ]);
  expect(await turn(client, session, "/allow-all text")).toBe("error");
  expect(sentMethods(session).filter((method) => method === "session/prompt")).toHaveLength(4);
  expect(sentMethods(session)).not.toContain("session/set_config_option");
  expect(standInSessions()).toHaveLength(sessions.length + 1);
  expect(await declaration()).toEqual(before);
});

test("Copilot selects a trusted local agent, keeps the explicit model and only forwards allowed commands", async () => {
  await serve("copilot-conversation");
  const client = await connect();
  const project = await projectFor(client);
  mkdirSync(join(folder, ".git"), { recursive: true });
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  const read = () => client.client.call("copilot.agents", { target: { project } });
  for (const [root, dir, file] of [
    [home, ".copilot", "personal"],
    [folder, ".github", "team"],
  ] as const) {
    const path = join(root, dir, "agents");
    mkdirSync(path, { recursive: true });
    writeFileSync(
      join(path, file + ".agent.md"),
      "---\nname: Editor\ndescription: Check spelling\nmodel: three\n---\nPrivate instructions",
    );
  }
  const trusted = await read();
  expect(trusted.agents.map((a) => [a.name, a.source, a.description])).toEqual([
    ["Editor", "user", "Check spelling"],
    ["Editor", "project", "Check spelling"],
  ]);
  expect(JSON.stringify(trusted)).not.toContain("Private instructions");
  const params = {
    project,
    agent: "copilot",
    model: "two",
    thinkingLevel: "high",
    contextTier: "long_context",
    copilotAgent: trusted.agents[1]!.id,
  };
  await client.client.call("projects.setTrust", { project, trust: "ask" });
  expect(await read()).toMatchObject({
    agents: [{ source: "user" }],
    message: expect.stringContaining("trust"),
  });
  await expect(client.client.call("sessions.start", params)).rejects.toThrow();
  await client.client.call("projects.setTrust", { project, trust: "trusted" });
  await expect(
    client.client.call("sessions.start", { ...params, contextTier: "unlisted" }),
  ).rejects.toThrow();
  const session = (await client.client.call("sessions.start", params)).session.id;
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("team two high");
  expect(await entityData(client, "session", session)).toMatchObject({
    contextTier: "long_context",
    copilotAgent: params.copilotAgent,
  });
  await client.client.call("sessions.setModel", { session, model: "two", thinkingLevel: "low" });
  expect((await entityData(client, "session", session)).contextTier).toBe("long_context");
  await client.client.call("sessions.setModel", {
    session,
    model: "two",
    thinkingLevel: "low",
    contextTier: null,
  });
  expect((await entityData(client, "session", session)).contextTier).toBe("default");
  await turn(client, session, "native-commands");
  const commands = (await client.client.call("sessions.commands", { session })).commands.map(
    (c) => c.name,
  );
  for (const name of ["review", "research", "init"]) {
    expect(commands).toContain(name);
    expect(await turn(client, session, "/" + name + " test")).toBe("done");
    expect(lastAgentText(await items(client, session))).toBe("/" + name + " test");
  }
  expect(commands).not.toContain("agent");
  expect(commands).not.toContain("permissions");
});
test("Copilot restores a default selected before the first message after restart", async () => {
  await serve("copilot-conversation");
  let client = await connect();
  const session = await startSession(client, "copilot", await projectFor(client), "ask");
  await client.client.call("sessions.setModel", {
    session,
    model: "three",
    thinkingLevel: "medium",
  });
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("three medium");
  await restart("copilot-conversation");
  client = await connect();
  writeFileSync(join(folder, "stand-in-script"), "priced");
  await client.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("one low");
});

test("listing, switching and resuming a choice", async () => {
  await serve(setup);
  let client = await connect();
  const sessions = standInSessions();
  const listed = await client.client.call("agents.list", {});
  expect(listed.agents[0]?.capabilities).toMatchObject({
    models: true,
    images: true,
    files: true,
    commands: true,
    contextUsage: true,
    steer: true,
    compact: true,
    relayedServers: false,
  });
  expect(standInSessions()).toEqual(sessions);
  const { models } = await client.client.call("agents.models", { agent });
  expect(models.map((model) => [model.id, model.default, model.thinkingLevels.length])).toEqual([
    ["one", true, 3],
    ["two", false, 3],
    ["three", false, 3],
    ["four", false, 0],
  ]);
  expect(standInSessions()).toEqual(sessions);
  const session = (
    await client.client.call("sessions.start", {
      agent,
      project: await projectFor(client),
      model: "two",
      thinkingLevel: "medium",
    })
  ).session.id;
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("two medium");
  await client.client.call("sessions.setModel", { session, model: "one", thinkingLevel: "high" });
  expect(await turn(client, session, "reroute")).toBe("done");
  expect(
    (await items(client, session))
      .filter((item) => item.kind === "agent")
      .map((item) => [item.text, item.model]),
  ).toEqual([
    ["two medium", "Model two"],
    ["before", "Model one"],
    ["after", "Model three"],
  ]);
  expect(await entityData(client, "session", session)).toMatchObject({
    model: "one",
    thinkingLevel: "high",
  });
  await restart(setup);
  client = await connect();
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("one high");
  expect(
    (await items(client, session)).filter(
      (item) => item.kind === "compaction" || item.kind === "agent",
    ),
  ).toHaveLength(4);
  expect((await client.client.call("sessions.commands", { session })).known).toBe(false);
  expect((await entityData(client, "session", session)).context).toBeNull();
  expect(sentMethods(session)).toContain("session/resume");
  await client.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("one low");
});

async function steering() {
  await serve(setup);
  const client = await connect();
  const session = await startSession(client, agent, await projectFor(client));
  await client.client.call("sessions.send", { session, text: "steer" });
  await waitForAgentItem(client, session);
  const send = (text: string) =>
    client.client.call("sessions.send", { session, text, delivery: "steer" });
  const users = async () =>
    (await items(client, session)).filter((i) => i.kind === "user").map((i) => i.text);
  return { client, session, send, users };
}

test("identical steers need separate receipts, both answers and the original stop reason", async () => {
  const { client, session, send, users } = await steering();
  await send("same");
  await send("same");
  await vi.waitFor(
    () => expect(sentMethods(session).filter((name) => name === "session/prompt")).toHaveLength(3),
    wait,
  );
  signal("answer-1");
  signal("take-2");
  await vi.waitFor(async () => expect(await users()).toEqual(["steer", "same"]), wait);
  finish();
  await vi.waitFor(
    () =>
      expect(
        rawEntries(session).filter((entry) => entry.includes('"stopReason"')).length,
      ).toBeGreaterThanOrEqual(2),
    wait,
  );
  expect((await entityData(client, "session", session)).state).toBe("working");
  signal("take-1");
  await vi.waitFor(async () => expect(await users()).toEqual(["steer", "same", "same"]), wait);
  expect((await entityData(client, "session", session)).state).toBe("working");
  signal("answer-2");
  await waitForState(client, session, "done");
  expect((await client.client.call("sessions.queue", { session })).entries).toEqual([]);
  expect((await items(client, session)).filter((i) => i.kind === "tool")).toHaveLength(4);
});

test("a restart holds a steer with only an echo and an answer", async () => {
  const { session, send } = await steering();
  await send("uncertain");
  signal("answer-1");
  await vi.waitFor(() => expect(rawEntries(session).join(" ")).toContain("stopReason"), wait);
  await restart(setup);
  const client = await connect();
  expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
    { kind: "follow-up", text: "uncertain" },
  ]);
  expect(await turn(client, session, "models")).toBe("done");
  expect(
    (await items(client, session)).filter((i) => i.kind === "user").map((i) => i.text),
  ).toEqual(["steer", "models"]);
});

test("only live commands authorise compaction, and context settles at the last count", async () => {
  await serve(setup);
  const client = await connect();
  const session = await startSession(client, agent, await projectFor(client));
  expect(await turn(client, session, "models")).toBe("done");
  const from = client.events.length;
  await client.client.call("sessions.compact", { session });
  await waitForState(client, session, "done", from);
  expect((await items(client, session)).filter((i) => i.kind === "compaction")).toMatchObject([
    { trigger: "manual", status: "done", tokensBefore: 90, tokensAfter: 12 },
  ]);
  expect(JSON.stringify(await items(client, session))).not.toContain("private summary");
  expect((await entityData(client, "session", session)).context).toMatchObject({
    used: 12,
    limit: 100,
  });
  expect(await turn(client, session, "usage")).toBe("done");
  expect((await entityData(client, "session", session)).context).toMatchObject({
    used: 3,
    limit: 2,
  });
  expect(await turn(client, session, "compact")).toBe("done");
  expect(
    (await items(client, session)).filter((i) => i.kind === "compaction").at(-1),
  ).toMatchObject({ trigger: "auto", status: "done" });
  expect(await turn(client, session, "/hello @notes.txt")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("/hello @notes.txt");
  expect((await client.client.call("sessions.commands", { session })).commands).toEqual([
    { name: "compact", description: "Compact", hint: null },
    { name: "hello", description: "Greet", hint: "a name" },
    { name: "clear", description: null, hint: null },
  ]);
  const { project } = await entityData(client, "session", session);
  await client.client.call("projects.setTrust", { project, trust: "ask" });
  expect((await client.client.call("sessions.commands", { session })).known).toBe(false);
});

test.each(["grok", "copilot"])(
  "%s caches a bounded list without opening a session",
  async (agent) => {
    const grok = agent === "grok";
    await restart(grok ? "grok" : "copilot-conversation");
    const sessions = standInSessions();
    rmSync(join(home, "model-reads"), { force: true });
    const client = await connect();
    const levels = [
      "x".repeat(33),
      "none",
      "none",
      "minimal",
      ...Array.from({ length: 12 }, (_, i) => String(i)),
    ];
    const primary = "x".repeat(100);
    const ids = [
      "bad id",
      primary + "x",
      primary,
      primary,
      "other",
      "auto",
      ...Array.from({ length: 100 }, (_, i) => String(i)),
    ];
    const rows = ids.map((id) => ({
      name: "M\n" + "a".repeat(200),
      description: "D\t" + "b".repeat(1000),
      ...(grok
        ? {
            modelId: id,
            _meta: {
              supportsReasoningEffort: id === primary,
              reasoningEfforts: levels.map((value) => ({
                value,
                label: "L\r" + "c".repeat(100),
                default: true,
              })),
            },
          }
        : {
            id,
            supportedReasoningEfforts: id === primary ? levels : undefined,
            defaultReasoningEffort: id === primary ? "minimal" : "missing",
            capabilities: { supports: { reasoning_effort: id === "auto" ? ["high"] : [] } },
          }),
    }));
    const path = join(home, "models");
    writeFileSync(
      path,
      JSON.stringify(
        grok ? { currentModelId: primary, availableModels: rows } : { result: { models: rows } },
      ),
    );
    const list = () => client.client.call("agents.models", { agent });
    const { models } = await list();
    expect(models).toHaveLength(100);
    expect(models.at(-1)?.id).toBe("96");
    expect(models.filter((row) => row.default).map((row) => row.id)).toEqual(grok ? [primary] : []);
    expect(models[0]).toMatchObject({
      id: primary,
      name: "M " + "a".repeat(197) + "…",
      description: "D " + "b".repeat(997) + "…",
      defaultThinkingLevel: grok ? "none" : "minimal",
    });
    expect(models[0]?.thinkingLevels.map((row) => row.id)).toEqual([
      "none",
      "minimal",
      "0",
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
    ]);
    expect(models[0]?.thinkingLevels[0]?.name).toBe(grok ? "L " + "c".repeat(97) + "…" : "none");
    expect(models[1]).toMatchObject({
      id: "other",
      thinkingLevels: [],
      defaultThinkingLevel: null,
    });
    expect(models[2]).toMatchObject({
      id: "auto",
      thinkingLevels: grok ? [] : [{ id: "high", name: "high" }],
      defaultThinkingLevel: null,
    });
    writeFileSync(path, "{}");
    expect(await list()).toEqual({ models });
    expect(standInSessions()).toEqual(sessions);
    const reads = readFileSync(join(home, "model-reads"), "utf8");
    const methods = reads
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { method: string }).method);
    expect(new Set(methods)).toEqual(new Set([grok ? "initialize" : "models.list"]));
  },
);
