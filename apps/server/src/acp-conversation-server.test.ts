import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  rawEntries,
  sentMethods,
  standInSessions,
} from "./acp-server-support.ts";
import {
  addProject,
  agentPids,
  connect,
  entityData,
  folder,
  home,
  known,
  refusal,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
} from "./test-session-server.ts";
import { copilot } from "./copilot.ts";
import type { ProtocolClient } from "./test-support.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();
const agent = "acptest";
const setup = "acp-conversation";
const wait = { timeout: 10000 };
const items = async (client: ProtocolClient, session: string) =>
  known(await timeline(client, session));
const signal = (name: string) => writeFileSync(join(folder, name), "");
function finish() {
  for (const step of [1, 2, 3, 4]) signal("step-" + step);
}

test("Copilot reports live commands, context and corrected model names and lists models without a session", async () => {
  await begin("copilot-conversation");
  const client = await connect();
  const agent = "copilot";
  const declaration = async () =>
    (await client.client.call("agents.list", {})).agents.find((row) => row.id === agent);
  const before = await declaration();
  expect(before).toMatchObject({
    tools: false,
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
  expect(standInSessions()).toEqual([]);
  const session = await startSession(client, agent, undefined, "ask");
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
  expect(standInSessions()).toHaveLength(1);
  expect(await declaration()).toEqual(before);
});

test("Copilot refuses every queued control at delivery and keeps steering off", async () => {
  await begin("copilot-conversation");
  const client = await connect();
  const session = await startSession(client, "copilot");
  const prompts = () => sentMethods(session).filter((method) => method === "session/prompt");
  for (const [index, name] of copilot.hiddenCommands!.entries()) {
    rmSync(join(folder, "step-1"), { force: true });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "usage wait" });
    await vi.waitFor(() => expect(prompts()).toHaveLength(index + 1), wait);
    if (index === 0)
      expect(
        (
          await refusal(
            client.client.call("sessions.send", { session, text: "hello", delivery: "steer" }),
          )
        ).code,
      ).toBe("unsupported");
    await client.client.call("sessions.send", {
      session,
      text: " \t/" + name.toUpperCase() + " now",
      delivery: "queue",
    });
    signal("step-1");
    await waitForState(client, session, "error", from);
    expect((await items(client, session)).at(-1), name).toMatchObject({
      kind: "turn-end",
      outcome: "failed",
      error:
        "Whaleshark sets this for GitHub Copilot CLI itself. Use the session's controls instead.",
    });
    expect(prompts(), name).toHaveLength(index + 1);
  }
});

test.each([setup, "acp-conversation-load"])(
  "listing, switching and resuming a choice with %s",
  async (variant) => {
    const server = await begin(variant);
    let client = await connect();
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
    expect(standInSessions()).toEqual([]);
    const { models } = await client.client.call("agents.models", { agent });
    expect(models.map((model) => [model.id, model.default, model.thinkingLevels.length])).toEqual([
      ["one", true, 3],
      ["two", false, 3],
      ["three", false, 3],
      ["four", false, 0],
    ]);
    expect(standInSessions()).toEqual([]);
    const project = await addProject(client);
    const session = (
      await client.client.call("sessions.start", {
        agent,
        project,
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
    await stop(server);
    await begin(variant);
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
    expect(sentMethods(session)).toContain(variant === setup ? "session/resume" : "session/load");
    await client.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
    expect(await turn(client, session, "models")).toBe("done");
    expect(lastAgentText(await items(client, session))).toBe("one low");
  },
);

test("only live commands authorise compaction, and context settles at the last count", async () => {
  await begin(setup);
  const client = await connect();
  const session = await startSession(client, agent);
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

test.each(["bad-commands", "no-commands", "no-compact"])(
  "compact with %s sends no unauthorised prompt or invented item",
  async (script) => {
    await begin(setup);
    chooseStartScript(script);
    const client = await connect();
    const session = await startSession(client, agent);
    expect(await turn(client, session, "models")).toBe("done");
    const from = client.events.length;
    await client.client.call("sessions.compact", { session });
    await waitForState(client, session, script === "no-compact" ? "done" : "error", from);
    expect(sentMethods(session).filter((method) => method === "session/prompt")).toHaveLength(
      script === "no-compact" ? 2 : 1,
    );
    expect((await items(client, session)).some((item) => item.kind === "compaction")).toBe(false);
  },
);

async function steering(safe = true) {
  const server = await begin(safe ? setup : "acp-steer-keep");
  const client = await connect();
  const session = await startSession(client, agent);
  await client.client.call("sessions.send", { session, text: safe ? "steer" : "steer-keep" });
  await waitForAgentItem(client, session);
  const send = (text: string) =>
    client.client.call("sessions.send", { session, text, delivery: "steer" });
  const users = async () =>
    (await items(client, session)).filter((i) => i.kind === "user").map((i) => i.text);
  return { server, client, session, send, users };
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

test("a refused steer and a queued message run once in order", async () => {
  const { client, session, send, users } = await steering();
  await send("refuse");
  await client.client.call("sessions.send", { session, text: "commands", delivery: "queue" });
  await vi.waitFor(() => expect(rawEntries(session).join(" ")).toContain("Not accepted"), wait);
  finish();
  await vi.waitFor(
    async () => expect(await users()).toEqual(["steer", "refuse", "commands"]),
    wait,
  );
});

test("unsafe cancellation leaves steering unsupported and queued delivery intact", async () => {
  const { client, session, send, users } = await steering(false);
  expect((await refusal(send("never"))).code).toBe("unsupported");
  await client.client.call("sessions.send", { session, text: "models", delivery: "queue" });
  finish();
  await vi.waitFor(async () => expect(await users()).toEqual(["steer-keep", "models"]), wait);
});

test.each(["restart", "stop", "crash"])(
  "a %s holds a steer with only an echo and an answer",
  async (ending) => {
    const { server, session, send, client: original } = await steering();
    await send("uncertain");
    signal("answer-1");
    await vi.waitFor(() => expect(rawEntries(session).join(" ")).toContain("stopReason"), wait);
    if (ending === "stop") {
      await original.client.call("sessions.stop", { session });
      await waitForState(original, session, "stopped");
    } else if (ending === "crash") {
      const [pid] = agentPids(server, session);
      if (!pid) throw new Error("Missing stand-in process");
      process.kill(pid, "SIGKILL");
      await waitForState(original, session, "error");
    }
    await stop(server);
    await begin(setup);
    const client = await connect();
    expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
      { kind: "follow-up", text: "uncertain" },
    ]);
    expect(await turn(client, session, "models")).toBe("done");
    expect(
      (await items(client, session)).filter((i) => i.kind === "user").map((i) => i.text),
    ).toEqual(["steer", "models"]);
  },
);

test("the latest context is published while still working and again at settlement", async () => {
  await begin(setup);
  const client = await connect();
  const session = await startSession(client, agent);
  await client.client.call("sessions.send", { session, text: "usage wait" });
  await vi.waitFor(
    async () =>
      expect(await entityData(client, "session", session)).toMatchObject({
        state: "working",
        context: { used: 3, limit: 2 },
      }),
    wait,
  );
  signal("step-1");
  await waitForState(client, session, "done");
  expect((await entityData(client, "session", session)).context).toEqual({ used: 4, limit: 5 });
});

test("refusing the level restores the live pair and leaves the stored choice alone", async () => {
  await begin(setup);
  chooseStartScript("refuse-level");
  const client = await connect();
  const session = await startSession(client, agent);
  expect(await turn(client, session, "models")).toBe("done");
  expect(
    (
      await refusal(
        client.client.call("sessions.setModel", {
          session,
          model: "two",
          thinkingLevel: "high",
        }),
      )
    ).code,
  ).toBe("model_unavailable");
  expect(await entityData(client, "session", session)).toMatchObject({
    model: null,
    thinkingLevel: null,
  });
  expect(await turn(client, session, "models")).toBe("done");
  expect(lastAgentText(await items(client, session))).toBe("one low");
});

test.each(["grok", "copilot"])(
  "%s caches a bounded list without opening a session",
  async (agent) => {
    const grok = agent === "grok";
    await begin(grok ? "grok" : "copilot-conversation");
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
    expect(standInSessions()).toEqual([]);
    const reads = readFileSync(join(home, "model-reads"), "utf8");
    expect(JSON.parse(reads)).toMatchObject({ method: grok ? "initialize" : "models.list" });
  },
);
