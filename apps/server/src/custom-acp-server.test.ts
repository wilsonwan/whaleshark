import { createHash, randomUUID } from "node:crypto";
import { Directory } from "./directory.ts";
import { tgzOf } from "./read-aloud/test-tar.ts";
import { testZip } from "./test-zip.ts";
import { offersAgent } from "./test-acp-offers.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  renameSync,
  chmodSync,
  rmdirSync,
  rmSync,
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";
import { sessionsStartResultSchema, settingsEntityId } from "@whaleshark/protocol";
import type { AgentAdapter } from "./adapter.ts";
import { TextCleaner } from "./clean-text.ts";
import * as listing from "./acp-listing.ts";
import { CustomAcp } from "./custom-acp.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";
import { acpTexts } from "./acp-texts.ts";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { commitAll, initRepository, testGitEnvironment, write } from "./git-test-support.ts";
import {
  begin,
  chooseStartScript,
  lastAgentText,
  releaseStartScript,
  sentMethods,
} from "./acp-server-support.ts";
import { askText, historyText } from "./acp-stand-in-scripts.ts";
import { acpStandIn } from "./test-setups.ts";
import {
  addProject,
  folder,
  home,
  root,
  connect,
  dataDir,
  entityData,
  known,
  refusal,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
} from "./test-session-server.ts";

// Each test starts a server, and many start it twice.
vi.setConfig({ testTimeout: 60_000 });

useSessionServers();

test("a local command asks permission, loads after restart and leaves readable history", async () => {
  const server = await begin();
  let peer = await connect();
  const { command, args } = acpStandIn({ capabilities: ["load", "close"] });
  const { id } = await peer.client.call("agents.acp", {
    action: "add",
    name: "Pebble",
    command,
    args: [...args],
    env: { SERVICE_TOKEN: "invented-value" },
  });
  const listed = await peer.client.call("agents.list", {});
  expect(JSON.stringify(listed)).not.toContain("invented-value");
  expect(listed.agents.find((agent) => agent.id === id)).toMatchObject({
    name: "Pebble",
    acp: { program: { command, args, variables: ["SERVICE_TOKEN"] } },
    permissionModes: [{ mode: "accept-edits" }, { mode: "auto" }],
    capabilities: { steer: false, models: false },
  });
  const session = await startSession(peer, id, undefined, "accept-edits");
  expect(await turn(peer, session, "ask allow_once,reject_once")).toBe("needs-you");
  const [request] = await waitForOpenRequests(peer, session);
  if (request?.details.kind !== "approval") throw new Error("Expected permission");
  const choice = request.details.choices.find((option) => option.allows)!;
  const from = peer.events.length;
  await peer.client.call("sessions.answer", {
    session,
    request: request.request,
    answer: { kind: "approval", choice: choice.id },
  });
  await waitForState(peer, session, "done", from);
  expect(lastAgentText(known(await timeline(peer, session)))).toBe(askText("allow_once"));
  expect(await turn(peer, session, "ask")).toBe("needs-you");
  await expect(peer.client.call("agents.acp", { action: "remove", id: id! })).rejects.toThrow(
    /running/,
  );
  const stopping = peer.events.length;
  await peer.client.call("sessions.stop", { session });
  await waitForState(peer, session, "stopped", stopping);
  await stop(server);
  const restarted = await begin();
  peer = await connect();
  expect(await turn(peer, session, "history")).toBe("done");
  await peer.client.call("agents.acp", { action: "remove", id: id! });
  expect(lastAgentText(known(await timeline(peer, session)))).toBe(historyText(2));
  const after = await peer.client.call("agents.list", {});
  expect(after.agents.some((a) => a.id === id)).toBe(false);
  expect(after.removed).toEqual({ [id!]: "Pebble" });
  await stop(restarted);
  await begin();
  peer = await connect();
  expect(await peer.client.call("agents.list", {})).toMatchObject({ removed: { [id!]: "Pebble" } });
  await expect(peer.client.call("sessions.send", { session, text: "hello" })).rejects.toThrow(
    "Pebble was removed.",
  );
}, 60000);

test("a stale registry update cannot reinstall a removed program", async () => {
  mkdirSync(dataDir);
  const client = setupConnection({
    handlers: setupHandlers({ dataDir, environment: async () => ({}) }),
  });
  client.hello();
  client.request(1, "agents.acp", {
    action: "install",
    update: "acpone",
    key: "pebble",
    version: "2.0.0",
    command: "npx",
    args: ["-y", "pebble@2.0.0"],
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(client.sent.at(-1)).toMatchObject({ error: { message: "This agent has been removed." } });
});

test("a missing command is named", async () => {
  await begin();
  const peer = await connect();
  const preferences = async () =>
    (await entityData(peer, "settings", settingsEntityId)).agentPreferences;
  const before = await preferences();
  await expect(
    peer.client.call("agents.acp", {
      action: "add",
      name: "Pebble",
      command: "missing-pebble-cli",
      args: [],
      env: { TOKEN: "invented-value" },
    }),
  ).rejects.toThrow(/missing-pebble-cli/);
  expect(await preferences()).toEqual(before);
}, 60000);

async function added(load: boolean, env: Record<string, string> = {}) {
  const server = await begin();
  const peer = await connect();
  const { command, args } = acpStandIn({ capabilities: load ? ["conversation", "load"] : [] });
  const { id } = await peer.client.call("agents.acp", {
    action: "add",
    command,
    args: [...args],
    name: "Pebble",
    env,
  });
  return { server, peer, agent: id! };
}
test("a failed removal leaves the command installed without a removed name", async () => {
  const { peer, agent } = await added(true);
  await startSession(peer, agent, undefined, "auto");
  const blocked = join(dataDir, "custom-acp.json.new");
  mkdirSync(blocked);
  await expect(peer.client.call("agents.acp", { action: "remove", id: agent })).rejects.toThrow();
  const listed = await peer.client.call("agents.list", {});
  expect(listed.agents.find((item) => item.id === agent)?.name).toBe("Pebble");
  expect(listed.removed?.[agent]).toBeUndefined();
  rmdirSync(blocked);
  await peer.client.call("agents.acp", { action: "remove", id: agent });
  expect((await peer.client.call("agents.list", {})).removed?.[agent]).toBe("Pebble");
}, 60000);

test("a non-private secret folder blocks removal before the command changes", async () => {
  const { server, peer, agent } = await added(true, { SERVICE_TOKEN: "invented-value" });
  await startSession(peer, agent, undefined, "auto");
  const secrets = join(dataDir, "agents", "secrets", agent);
  chmodSync(secrets, 0o755);
  await expect(peer.client.call("agents.acp", { action: "remove", id: agent })).rejects.toThrow(
    /private/,
  );
  chmodSync(secrets, 0o700);
  await stop(server);
  await begin();
  const next = await connect();
  const listed = await next.client.call("agents.list", {});
  expect(listed.agents.find((item) => item.id === agent)?.name).toBe("Pebble");
  expect(listed.removed?.[agent]).toBeUndefined();
  await next.client.call("agents.acp", { action: "remove", id: agent });
  expect(existsSync(secrets)).toBe(false);
}, 60000);

test("a cleanup failure after removal can be retried by the next preference change", async () => {
  const { peer, agent } = await added(true, { SERVICE_TOKEN: "invented-value" });
  const secrets = join(dataDir, "agents", "secrets", agent);
  const blocked = join(secrets, "blocked");
  mkdirSync(blocked);
  writeFileSync(join(blocked, "file"), "");
  chmodSync(blocked, 0o000);
  try {
    await peer.client.call("agents.acp", { action: "remove", id: agent });
  } finally {
    if (existsSync(blocked)) chmodSync(blocked, 0o700);
  }
  await peer.client.call("settings.update", { agentPreferences: { copilot: { off: true } } });
  expect(existsSync(secrets)).toBe(false);
}, 60000);

test("switching away from a removed command preserves its name after restart", async () => {
  const { server, peer, agent } = await added(true);
  const session = await startSession(peer, agent, undefined, "auto");
  await peer.client.call("agents.acp", { action: "remove", id: agent });
  await peer.client.call("sessions.switchAgent", { session, agent: "copilot" });
  await stop(server);
  await begin();
  const next = await connect();
  const from = { id: agent, name: "Pebble (removed)" };
  expect(await timeline(next, session)).toMatchObject([{ kind: "agent-switch", from }]);
  expect((await entityData(next, "session", session)).earlierAgents).toEqual([from]);
}, 60000);

test("removing a command drops its details, and its conversations keep the name it was given", async () => {
  const { server, peer, agent } = await added(true);
  const session = await startSession(peer, agent, undefined, "auto");
  await peer.client.call("settings.update", {
    agentPreferences: { [agent]: { hidden: ["a"] } },
    agentDetails: { [agent]: { name: "Reef", colour: "#d14343" }, copilot: { name: "Helper" } },
  });
  const listed = await peer.client.call("agents.list", {});
  expect(listed.agents.find(({ id }) => id === agent)).toMatchObject({
    name: "Reef",
    usualName: "Pebble",
  });
  await peer.client.call("agents.acp", { action: "remove", id: agent });
  const { agentDetails, agentPreferences } = await entityData(peer, "settings", settingsEntityId);
  expect(agentDetails).toEqual({ copilot: { name: "Helper" } });
  expect(agentPreferences).toEqual({});
  expect(await peer.client.call("agents.list", {})).toMatchObject({ removed: { [agent]: "Reef" } });
  await peer.client.call("sessions.switchAgent", { session, agent: "copilot" });
  await stop(server);
  await begin();
  const next = await connect();
  const from = { id: agent, name: "Reef (removed)" };
  const to = { id: "copilot", name: "Helper" };
  expect(await timeline(next, session)).toMatchObject([{ kind: "agent-switch", from, to }]);
}, 60000);

test("a program without permission controls decides when to ask", async () => {
  await begin();
  const peer = await connect();
  const { command, args } = acpStandIn({ capabilities: [] });
  const { id } = await peer.client.call("agents.acp", {
    action: "add",
    command,
    args: [...args],
    name: "Pebble",
    env: { STAND_IN_MODES: "none" },
  });
  expect(
    (await peer.client.call("agents.list", {})).agents.find((a) => a.id === id)?.permissionModes,
  ).toEqual([{ mode: "auto", enforcedBy: "agent" }]);
  const session = await startSession(peer, id, undefined, "auto");
  expect(await turn(peer, session, "default")).toBe("done");
}, 60000);
test("adding and refreshing keep the command readable and prevent unsupported moves", async () => {
  const { peer, agent } = await added(false);
  const saved = () => JSON.parse(readFileSync(join(dataDir, "custom-acp.json"), "utf8"))[0];
  expect(saved()).not.toHaveProperty("canResume");
  const project = await addProject(peer);
  const session = await startSession(peer, agent, project, "accept-edits");
  expect(await turn(peer, session, "default")).toBe("done");
  await peer.client.call("sessions.archive", { session, archived: true });
  await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(saved()).not.toHaveProperty("canResume");
  const path = folder + "-new";
  renameSync(folder, path);
  await expect(peer.client.call("projects.relocate", { project, path })).rejects.toThrow(
    /Pebble cannot resume/,
  );
}, 60000);

test("a saved command without resume information is checked before moving", async () => {
  const { peer, agent, server } = await added(false);
  const { session } = await peer.client.call("sessions.start", {
    agent,
    project: "no-folder",
    mode: "accept-edits",
  });
  await peer.client.call("projects.setTrust", { project: session.data.project, trust: "trusted" });
  expect(await turn(peer, session.id, "default")).toBe("done");
  await stop(server);
  const path = join(dataDir, "custom-acp.json");
  const rows = JSON.parse(readFileSync(path, "utf8"));
  delete rows[0].canResume;
  writeFileSync(path, JSON.stringify(rows));
  await begin();
  const again = await connect();
  await expect(
    again.client.call("projects.create", { session: session.id, name: "Notes", parent: folder }),
  ).rejects.toThrow(/Pebble cannot resume/);
}, 60000);

test("renaming the repository keeps a conversation open in an independent worktree", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "file", "first");
  commitAll(env, folder);
  const { peer, agent } = await added(false);
  const project = await addProject(peer);
  const {
    session: { id: session },
  } = await peer.client.call("sessions.start", {
    agent,
    project,
    mode: "accept-edits",
    worktree: { base: { kind: "current" }, branch: "notes" },
  });
  expect(await turn(peer, session, "default")).toBe("done");
  const path = folder + "-new";
  renameSync(folder, path);
  expect((await peer.client.call("projects.relocate", { project, path })).warning).toBe("");
  expect(await turn(peer, session, "history")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe(historyText(1));
}, 60000);

test("a move leaves a conversation that cannot reopen in its original folder", async () => {
  const env = testGitEnvironment(root);
  initRepository(env, folder);
  write(folder, "file", "first");
  commitAll(env, folder);
  const { peer, agent } = await added(false);
  const project = await addProject(peer);
  const session = await startSession(peer, agent, project, "accept-edits");
  expect(await turn(peer, session, "default")).toBe("done");
  write(folder, "file", "second");
  await expect(
    peer.client.call("sessions.moveToWorktree", { session, branch: "new" }),
  ).rejects.toThrow(/Pebble cannot resume/);
  expect(readFileSync(join(folder, "file"), "utf8")).toBe("second");
  const path = folder + "-new";
  renameSync(folder, path);
  await expect(peer.client.call("projects.relocate", { project, path })).rejects.toThrow(
    /Pebble cannot resume/,
  );
  renameSync(path, folder);
  expect(await turn(peer, session, "history")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe(historyText(1));
}, 60000);

test("a program without load cannot silently start over", async () => {
  const { server, peer, agent } = await added(false);
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "default")).toBe("done");
  await stop(server);
  await begin();
  const again = await connect();
  expect(await turn(again, session, "history")).toBe("error");
  expect(known(await timeline(again, session)).at(-1)).toMatchObject({
    error: acpTexts.noResume("Pebble"),
  });
}, 60000);
test.each([false, true])(
  "return to the original model after loading (discovered later: %s)",
  async (later) => {
    const { server, peer, agent } = await added(
      true,
      later ? { STAND_IN_FIRST_MODEL: "empty" } : {},
    );
    if (later) {
      await peer.client.call("agents.setSecret", {
        agent,
        name: "STAND_IN_FIRST_MODEL",
        value: "alternate",
      });
      await peer.client.call("agents.models", { agent, refresh: "now" });
    }
    const session = await startSession(peer, agent, undefined, "accept-edits");
    await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: null });
    expect(await turn(peer, session, "models")).toBe("done");
    await stop(server);
    await begin();
    const again = await connect();
    expect(await turn(again, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(again, session)))).toBe("two low");
    await again.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
    expect(await turn(again, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(again, session)))).toBe("one low");
  },
  60000,
);
test("refresh asks the program for models and saves the answer", async () => {
  const { server, peer, agent } = await added(true, { STAND_IN_FIRST_MODEL: "empty" });
  const models = async () =>
    (await peer.client.call("agents.list", {})).agents.find((a) => a.id === agent)?.capabilities
      ?.models;
  expect(await models()).toBe(false);
  await peer.client.call("agents.setSecret", {
    agent,
    name: "STAND_IN_FIRST_MODEL",
    value: "alternate",
  });
  const fresh = await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(fresh.models[0]?.id).toBe("extra");
  expect(await models()).toBe(true);
  await stop(server);
  await begin();
  expect(await (await connect()).client.call("agents.models", { agent })).toEqual(fresh);
}, 60000);

test.each(["stored", "hidden"])(
  "sign-in is explicit when the method is %s",
  async (login) => {
    const { peer, agent } = await added(false, { STAND_IN_LOGIN: "save-" + login });
    await peer.client.call("agents.acp", { action: "signIn", id: agent, method: "silent" });
    const session = await startSession(peer, agent, undefined, "accept-edits");
    expect(await turn(peer, session, "hello")).toBe("done");
  },
  60000,
);

test("a permission change preserves the legacy model selector", async () => {
  const { peer, agent } = await added(false, { STAND_IN_FIRST_MODEL: "legacy" });
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "models")).toBe("done");
  await peer.client.call("sessions.setMode", { session, mode: "auto" });
  await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: null });
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("two low");
}, 60000);

test("refresh recognises external login and keeps the discovered capabilities", async () => {
  const { peer, agent, server } = await added(true, { STAND_IN_LOGIN: "required" });
  const listed = async (client: typeof peer) =>
    (await client.client.call("agents.list", {})).agents.find((a) => a.id === agent);
  expect(await listed(peer)).toMatchObject({ state: "signed-out" });
  const from = peer.events.length;
  await expect(peer.client.call("agents.models", { agent, refresh: "now" })).rejects.toThrow(
    /sign in/i,
  );
  expect(peer.events.slice(from).some((event) => event.name === "agents.modelsChanged")).toBe(true);
  await peer.client.call("agents.setSecret", { agent, name: "STAND_IN_LOGIN", value: "stored" });
  await peer.client.call("agents.models", { agent, refresh: "now" });
  const ready = {
    state: "ready",
    capabilities: { models: true },
    permissionModes: [{ mode: "accept-edits" }, { mode: "auto" }],
  };
  expect(await listed(peer)).toMatchObject(ready);
  await stop(server);
  await begin();
  expect(await listed(await connect())).toMatchObject(ready);
}, 60000);

test("an open conversation can select a newly available model", async () => {
  const { peer, agent } = await added(true, { STAND_IN_FIRST_MODEL: "later" });
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "hello")).toBe("done");
  const fresh = await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(fresh.models.some((m) => m.id === "two")).toBe(true);
  await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: null });
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("two low");
  await peer.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("one low");
}, 60000);

test("process-only authentication leaves the program signed out", async () => {
  const { peer, agent } = await added(false, { STAND_IN_LOGIN: "required" });
  await expect(
    peer.client.call("agents.acp", { action: "signIn", id: agent, method: "silent" }),
  ).rejects.toThrow(/sign in/i);
  expect(
    (await peer.client.call("agents.list", {})).agents.find((a) => a.id === agent)?.state,
  ).toBe("signed-out");
}, 60000);

test("a conversation that cannot reopen keeps its model when a new model is unavailable", async () => {
  const { peer, agent } = await added(false, { STAND_IN_FIRST_MODEL: "legacy" });
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "hello")).toBe("done");
  const fresh = await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(fresh.models[0]?.id).toBe("extra");
  await expect(
    peer.client.call("sessions.setModel", { session, model: "extra", thinkingLevel: null }),
  ).rejects.toThrow();
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("one low");
}, 60000);

test("a failed inspection does not announce cached models as new", async () => {
  const { peer, agent } = await added(true, { STAND_IN_FIRST_MODEL: "broken" });
  const cached = await peer.client.call("agents.models", { agent });
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "hello")).toBe("done");
  const from = peer.events.length;
  await expect(peer.client.call("agents.models", { agent, refresh: "now" })).rejects.toThrow();
  expect(await peer.client.call("agents.models", { agent })).toEqual(cached);
  expect(peer.events.slice(from).some((e) => e.name === "agents.modelsChanged")).toBe(false);
}, 60000);

test("an environment credential works without interactive sign-in", async () => {
  const { peer, agent } = await added(true, { STAND_IN_LOGIN: "environment" });
  const listed = async () =>
    (await peer.client.call("agents.list", {})).agents.find((a) => a.id === agent);
  expect(await listed()).toMatchObject({ state: "signed-out", acp: { auth: [] } });
  await peer.client.call("agents.setSecret", {
    agent,
    name: "STAND_IN_KEY",
    value: "invented-key",
  });
  await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(await listed()).toMatchObject({ state: "ready" });
}, 60000);

test("a program without a selector saves no model defaults", async () => {
  const { peer, agent } = await added(false);
  const session = await startSession(peer, agent, undefined, "accept-edits");
  expect(await turn(peer, session, "hello")).toBe("done");
  expect(existsSync(join(dataDir, "model-defaults", encodeURIComponent(session) + ".json"))).toBe(
    false,
  );
}, 60000);

test.each(["refresh", "restart"])(
  "a retired model gives way to the loaded default after %s",
  async (action) => {
    const { peer, agent, server } = await added(true, { STAND_IN_FIRST_MODEL: "retire" });
    const session = await startSession(peer, agent, undefined, "accept-edits");
    expect(await turn(peer, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(peer, session)))).toBe("one low");
    let client = peer;
    if (action === "restart") {
      await stop(server);
      await begin();
      client = await connect();
    } else {
      const fresh = await peer.client.call("agents.models", { agent, refresh: "now" });
      expect(fresh.models[0]?.id).toBe("replacement");
    }
    expect(await turn(client, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(client, session)))).toBe("replacement low");
  },
  60000,
);

test("a retired model chosen explicitly is still refused after restart", async () => {
  const { peer, agent, server } = await added(true, { STAND_IN_FIRST_MODEL: "retire" });
  const session = await startSession(peer, agent, undefined, "accept-edits");
  await peer.client.call("sessions.setModel", { session, model: "one", thinkingLevel: null });
  expect(await turn(peer, session, "models")).toBe("done");
  await stop(server);
  await begin();
  expect(await turn(await connect(), session, "models")).toBe("error");
}, 60000);

test("an explicit model is refused when the selector disappears", async () => {
  const { peer, agent } = await added(true);
  const session = await startSession(peer, agent, undefined, "accept-edits");
  await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: null });
  expect(await turn(peer, session, "models")).toBe("done");
  await peer.client.call("agents.setSecret", {
    agent,
    name: "STAND_IN_FIRST_MODEL",
    value: "empty",
  });
  await peer.client.call("agents.models", { agent, refresh: "now" });
  expect(await turn(peer, session, "models")).toBe("error");
  expect(known(await timeline(peer, session)).at(-1)).toMatchObject({
    error: acpTexts.modelRefused("Pebble"),
  });
  await peer.client.call("sessions.setModel", { session, model: null, thinkingLevel: null });
  expect(await turn(peer, session, "hello")).toBe("done");
}, 60000);

test.each([false, true])(
  "a retired thinking level is replaced only for defaults (explicit: %s)",
  async (explicit) => {
    const { peer, agent } = await added(true, { STAND_IN_FIRST_MODEL: "level" });
    const session = await startSession(peer, agent, undefined, "accept-edits");
    if (explicit)
      await peer.client.call("sessions.setModel", { session, model: "one", thinkingLevel: "low" });
    expect(await turn(peer, session, "models")).toBe("done");
    await peer.client.call("agents.models", { agent, refresh: "now" });
    expect(await turn(peer, session, "models")).toBe(explicit ? "error" : "done");
    if (!explicit) expect(lastAgentText(known(await timeline(peer, session)))).toBe("one medium");
  },
  60000,
);

test("other selectable models report their thinking levels", async () => {
  const { peer, agent } = await added(true);
  const session = await startSession(peer, agent, undefined, "accept-edits");
  await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: "high" });
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("two high");
}, 60000);

test.each([true, false])(
  "unreadable definitions do not block startup or disappear on save (damaged: %s)",
  async (damaged) => {
    const { server, agent } = await added(false);
    await stop(server);
    const path = join(dataDir, "custom-acp.json");
    const raw = damaged
      ? "[broken"
      : JSON.stringify([...JSON.parse(readFileSync(path, "utf8")), { future: true }]);
    writeFileSync(path, raw);
    const again = await begin();
    const peer = await connect();
    const { agents } = await peer.client.call("agents.list", {});
    expect(agents.some((a) => a.id !== agent)).toBe(true);
    expect(agents.some((a) => a.id === agent)).toBe(!damaged);
    expect(again.stderr()).toContain("custom-acp.json");
    const { command, args } = acpStandIn({ capabilities: [] });
    await peer.client.call("agents.acp", {
      action: "add",
      name: "Second",
      command,
      args: [...args],
      env: {},
    });
    expect(
      readdirSync(dataDir).some(
        (name) =>
          name.startsWith("custom-acp.json.") && readFileSync(join(dataDir, name), "utf8") === raw,
      ),
    ).toBe(true);
  },
  60000,
);

async function listedCommand(scenario = "") {
  const { peer, agent } = await added(
    true,
    scenario === "broken"
      ? { STAND_IN_FIRST_MODEL: "broken" }
      : scenario === "signed-out"
        ? { STAND_IN_LOGIN: "required" }
        : {},
  );
  if (scenario === "signed-out") {
    await peer.client.call("agents.setSecret", { agent, name: "STAND_IN_LOGIN", value: "stored" });
    await peer.client.call("agents.models", { agent, refresh: "now" });
  }
  const project = await addProject(peer);
  await peer.client.call("projects.setVariables", {
    project,
    env: [{ name: "XDG_DATA_HOME", value: folder }],
  });
  const sessionId = "stand-in-session-17";
  mkdirSync(join(home, ".acp-stand-in"), { recursive: true });
  writeFileSync(join(home, ".acp-stand-in", sessionId), "1");
  writeFileSync(
    join(folder, "listed-session"),
    JSON.stringify({ sessionId, cwd: folder, title: "Harbour" }),
  );
  const { conversations } = await peer.client.call("sessions.cli", {});
  const row = conversations.find((item) => item.agent === agent);
  expect(row).toMatchObject({ name: "Pebble", title: "Harbour" });
  return { peer, agent, id: row!.id };
}

test("custom command line conversations disappear when the command is removed", async () => {
  const { peer, agent, id } = await listedCommand();
  await peer.client.call("agents.acp", { action: "remove", id: agent });
  await expect(peer.client.call("sessions.continueCli", { id, confirmed: true })).rejects.toThrow(
    /no longer available/,
  );
  expect(existsSync(join(home, "loaded-session"))).toBe(false);
}, 60000);

test("custom command line conversations can be listed and loaded", async () => {
  const { peer, id } = await listedCommand();
  const { session } = await peer.client.call("sessions.continueCli", {
    id,
    confirmed: true,
  });
  expect(await entityData(peer, "session", session)).toMatchObject({
    model: "one",
    thinkingLevel: "low",
  });
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("Earlier reply 1");
  writeFileSync(join(home, ".acp-stand-in", "resume-two"), "");
  expect(await turn(peer, session, "history")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe(historyText(1));
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("one low");
}, 60000);

test.each(["update-only", "resume-update", "retired-model", "broken"])(
  "restores the model on load with %s",
  async (scenario) => {
    const { peer, id } = await listedCommand(scenario);
    const dir = join(home, ".acp-stand-in");
    const retired = scenario === "retired-model" || scenario === "broken";
    writeFileSync(join(dir, retired ? "retired-model" : "update-only"), "");
    if (scenario === "broken") writeFileSync(join(dir, "ready"), "");
    if (scenario === "resume-update") writeFileSync(join(dir, scenario), "");
    const before = readdirSync(dir);
    const { session } = await peer.client.call("sessions.continueCli", { id, confirmed: true });
    expect(readdirSync(dir)).toEqual(before);
    if (!retired) writeFileSync(join(dir, "resume-two"), "");
    expect(await turn(peer, session, "models")).toBe("done");
    const items = known(await timeline(peer, session));
    expect(items.filter((item) => item.kind === "notice")).toHaveLength(retired ? 1 : 0);
    expect(lastAgentText(items)).toBe(retired ? "gone low" : "one low");
  },
  60000,
);

test.each([true, false])(
  "keeps the replacement chosen before sending: %s",
  async (explicit) => {
    const { peer, id } = await listedCommand();
    writeFileSync(join(home, ".acp-stand-in", explicit ? "retired-model" : "retired-thinking"), "");
    const { session } = await peer.client.call("sessions.continueCli", { id, confirmed: true });
    if (explicit)
      await peer.client.call("sessions.setModel", { session, model: "two", thinkingLevel: "high" });
    else
      expect(await entityData(peer, "session", session)).toMatchObject({
        model: "two",
        thinkingLevel: null,
      });
    expect(await turn(peer, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(peer, session)))).toBe(
      explicit ? "two high" : "two low",
    );
  },
  60000,
);

test("stopping a refused restoration keeps the inherited model for the next message", async () => {
  const { peer, id } = await listedCommand();
  const { session } = await peer.client.call("sessions.continueCli", { id, confirmed: true });
  const dir = join(home, ".acp-stand-in");
  writeFileSync(join(dir, "resume-two"), "");
  writeFileSync(join(dir, "missing-selector"), "");
  chooseStartScript("held-open");
  await peer.client.call("sessions.send", { session, text: "models" });
  await vi.waitFor(() => expect(sentMethods(session)).toContain("session/load"), {
    timeout: 10000,
  });
  const stopping = peer.client.call("sessions.stop", { session });
  await timeline(peer, session);
  releaseStartScript();
  await stopping;
  expect(await entityData(peer, "session", session)).toMatchObject({
    model: "one",
    thinkingLevel: "low",
    state: "stopped",
  });
  rmSync(join(dir, "missing-selector"));
  expect(await turn(peer, session, "models")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("one low");
}, 60000);

test.each(["ready", "signed-out"])(
  "a refused import keeps the running choice and gives one notice when added %s",
  async (scenario) => {
    const { peer, id } = await listedCommand(scenario);
    const { session } = await peer.client.call("sessions.continueCli", { id, confirmed: true });
    for (const file of ["resume-two", "missing-selector"])
      writeFileSync(join(home, ".acp-stand-in", file), "");
    expect(await turn(peer, session, "models")).toBe("done");
    expect(lastAgentText(known(await timeline(peer, session)))).toBe("two low");
    expect(
      known(await timeline(peer, session)).filter((item) => item.kind === "notice"),
    ).toHaveLength(1);
  },
  60000,
);

test("a custom Node script open in a terminal warns on listing and opening", async () => {
  const { peer, agent, id } = await listedCommand();
  const { command, args } = acpStandIn();
  const terminal = spawn(command, args.slice(1), { cwd: folder, env: { HOME: home } });
  const closed = once(terminal, "close");
  try {
    const { conversations } = await peer.client.call("sessions.cli", {});
    expect(conversations.find((row) => row.agent === agent)?.active).toBe(true);
    expect((await refusal(peer.client.call("sessions.continueCli", { id }))).code).toBe("conflict");
    expect(existsSync(join(home, "loaded-session"))).toBe(false);
  } finally {
    terminal.stdin.end();
    await closed;
  }
}, 60000);

test("a locked ACP conversation stays available to retry", async () => {
  const { peer, id } = await listedCommand();
  const lock = join(home, "held-session");
  writeFileSync(lock, "held");
  const take = () => peer.client.call("sessions.continueCli", { id, confirmed: true });
  expect((await refusal(take())).code).toBe("conflict");
  writeFileSync(lock, "");
  expect((await take()).session).toBeTruthy();
}, 60000);

test.each(["session", "prompt"])(
  "a lock on the first message after import allows retry without signing in (%s)",
  async (stage) => {
    const { peer, id } = await listedCommand();
    const { session } = await peer.client.call("sessions.continueCli", { id, confirmed: true });
    const lock = join(home, "held-" + stage);
    writeFileSync(lock, "held");
    expect(await turn(peer, session, "history")).toBe("error");
    const end = (await timeline(peer, session)).at(-1);
    expect(end).toMatchObject({
      kind: "turn-end",
      why: "Another program has this conversation open. Close it there and try again.",
    });
    expect(end).not.toHaveProperty("signedOut");
    writeFileSync(lock, "");
    expect(await turn(peer, session, "history")).toBe("done");
    expect(lastAgentText(known(await timeline(peer, session)))).toBe(historyText(1));
  },
  60000,
);

function binaryFixture() {
  mkdirSync(dataDir, { mode: 0o700 });
  const db = memoryDatabase();
  const closes: Array<() => Promise<void>> = [];
  const close = async () => {
    for (const fn of closes.splice(0)) await fn();
  };
  function serve() {
    const directory = new Directory();
    const handlers = setupHandlers({
      db,
      home,
      dataDir,
      directory,
      environment: async () => ({ HOME: home, PATH: "/bin:/usr/bin" }),
      onStop: (fn) => closes.push(fn),
    });
    return (features = ["custom-acp", "acp-downloads"]) => {
      const peer = setupConnection({ handlers, directory });
      peer.hello(features);
      closes.unshift(async () => peer.connection.stop(false));
      let seq = 0;
      const call = (method: string, params: object) => {
        peer.request(++seq, method, params);
        return peer.reply(seq);
      };
      return { peer, directory, call, change: (params: object) => call("agents.acp", params) };
    };
  }
  const address = "https://example.org/pebble";
  const script = Buffer.from(`#!${process.execPath}
require("node:fs").writeFileSync(process.env.HOME+"/args",JSON.stringify(process.argv.slice(2)));
require("node:readline").createInterface({input:process.stdin}).on("line", line=>{
 const {id,method}=JSON.parse(line);
 if(id===undefined)return;
 let result={};
 if(method==="initialize")result={protocolVersion:1,agentCapabilities:{},authMethods:[]};
 if(method==="session/new")result={sessionId:"one"};
 if(method==="session/prompt"){
   console.log(JSON.stringify({jsonrpc:"2.0",method:"session/update",params:{sessionId:"one",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"Done"}}}}));
   result={stopReason:"end_turn"};
 }
 console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});
`);
  const args = ["--acp"];
  const file = { archive: address + ".tar.gz", cmd: "./bin/pebble", args, sha256: "" };
  let version = "1.0.0";
  let payload = tgzOf([{ name: "bin/pebble", content: script }]);
  const checksum = () => createHash("sha256").update(payload).digest("hex");
  file.sha256 = checksum();
  const requests: string[] = [];
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (typeof url !== "string") throw new Error("Expected a registry or download address");
    requests.push(url);
    if (url.endsWith("/registry.json"))
      return Response.json({
        version: "1.0.0",
        agents: [
          {
            name: "Pebble",
            id: "pebble",
            version,
            distribution: { binary: { [process.platform + "-" + process.arch]: file } },
          },
        ],
      });
    if (url !== file.archive) throw new Error("Unexpected request");
    return new Response(new Uint8Array(payload));
  });
  onTestFinished(async () => {
    request.mockRestore();
    await close();
    db.close();
  });
  const download = (update?: string) => ({
    action: "download",
    key: "pebble",
    version,
    update,
    requestId: randomUUID(),
  });
  return {
    serve,
    close,
    download,
    request,
    requests,
    file,
    script,
    update: (bytes: Buffer) => {
      version = "2.0.0";
      payload = bytes;
      file.sha256 = checksum();
      file.archive = address + ".zip";
    },
  };
}

test("a downloaded registry program completes a turn and switches commands across restart", async () => {
  const fixture = binaryFixture();
  const clients = fixture.serve();
  const { change, call, directory, peer } = clients();
  const legacy = clients(["custom-acp"]);
  expect((await legacy.change({ action: "registry" })).result).toMatchObject({ entries: [] });
  expect((await legacy.change(fixture.download())).error).toBeDefined();
  expect((await change({ action: "registry" })).result).toMatchObject({
    entries: [{ command: "./bin/pebble", missing: false }],
  });
  expect(fixture.requests.every((url) => url.endsWith("registry.json"))).toBe(true);
  const installation = fixture.download();
  const reply = await change(installation);

  expect(reply.error).toBeUndefined();
  const id = String(reply.result?.id);
  expect(peer.sent).toContainEqual(
    expect.objectContaining({
      name: "agents.setupOutput",
      data: { run: installation.requestId, text: "Checking…" },
    }),
  );
  await change({ action: "cancelDownload", requestId: installation.requestId });
  const list = await call("agents.list", {});
  expect(list.result).toMatchObject({
    agents: [
      {
        id,
        state: "ready",
        acp: { registry: { key: "pebble", version: "1.0.0", overridden: false } },
      },
    ],
  });
  expect(JSON.stringify((await legacy.call("agents.list", {})).result)).not.toContain("registry");
  const start = await call("sessions.start", { agent: id, project: "no-folder", mode: "auto" });
  expect(start.error).toBeUndefined();
  const session = sessionsStartResultSchema.parse(start.result).session.id;
  expect((await call("sessions.send", { session, text: "default" })).error).toBeUndefined();
  await vi.waitFor(() => expect(directory.get("session", session)?.data.state).toBe("done"), {
    timeout: 10000,
  });
  const command = join(home, "local");
  writeFileSync(command, fixture.script, { mode: 0o700 });
  const program = { command, args: ["two words", '"literal"'] };
  expect((await change({ action: "setProgram", id, program })).result).toEqual({ id });
  expect(JSON.parse(readFileSync(join(home, "args"), "utf8"))).toEqual(program.args);
  await fixture.close();
  const again = fixture.serve()();
  expect((await again.call("agents.list", {})).result).toMatchObject({
    agents: [{ id, acp: { registry: { overridden: true }, program } }],
  });
  fixture.update(testZip([["bin/pebble", fixture.script]]));
  expect((await again.change({ action: "registry" })).result).toMatchObject({ entries: [] });
  expect((await again.change(fixture.download(id))).error?.message).toContain("Switch back");
  expect((await again.change({ action: "setProgram", id, program: null })).result).toEqual({ id });
  expect((await again.call("agents.list", {})).result).toEqual(list.result);
  await again.change({ action: "registry" });
  expect((await again.change(fixture.download(id))).result).toEqual({ id });
  expect((await again.call("agents.list", {})).result).toMatchObject({
    agents: [{ id, state: "ready", version: "2.0.0" }],
  });
  expect(readdirSync(join(dataDir, "acp-programs"))).toHaveLength(2);
}, 60000);

function installedFixture() {
  const f = binaryFixture();
  const id = "acppebble";
  const dir = join(dataDir, "acp-programs", randomUUID());
  mkdirSync(dir, { recursive: true });
  const command = join(dir, "pebble");
  writeFileSync(command, f.script, { mode: 0o700 });
  writeFileSync(
    join(dataDir, "custom-acp.json"),
    JSON.stringify([
      { id, key: "pebble", name: "Pebble", version: "1.0.0", command, args: f.file.args },
    ]),
  );
  return { ...f, id, command };
}

test("a changed or unsafe download and a failed check leave the working program intact", async () => {
  const f = installedFixture();
  const { id } = f;
  const { change, call } = f.serve()();
  const saved = readFileSync(join(dataDir, "custom-acp.json"), "utf8");
  const marker = join(home, "started");
  f.update(testZip([["bin/pebble", Buffer.from('#!/bin/sh\ntouch "' + marker + '"\n')]]));
  await change({ action: "registry" });
  f.file.sha256 = "0".repeat(64);
  writeFileSync(
    join(dataDir, "acp-registry.json"),
    readFileSync(join(dataDir, "acp-registry.json"), "utf8").replace(/[a-f0-9]{64}/, f.file.sha256),
  );
  expect((await change(f.download(id))).error?.message).toContain("list again");
  await change({ action: "registry" });
  expect((await change(f.download(id))).error?.message).toContain("verification failed");
  expect(existsSync(marker)).toBe(false);
  f.update(
    testZip([
      ["../unsafe", Buffer.from("bad")],
      ["bin/pebble", f.script],
    ]),
  );
  await change({ action: "registry" });
  expect((await change(f.download(id))).error?.message).toContain("unsafe");
  f.update(testZip([["bin/pebble", Buffer.from("#!/bin/sh\nexit 1\n")]]));
  await change({ action: "registry" });
  expect((await change(f.download(id))).error?.message).toContain("Could not start");
  expect(readFileSync(join(dataDir, "custom-acp.json"), "utf8")).toBe(saved);
  expect(readdirSync(join(dataDir, "acp-programs"))).toHaveLength(1);
  expect((await call("agents.list", {})).result).toMatchObject({
    agents: [{ id, state: "ready", version: "1.0.0" }],
  });
}, 30000);

test("an unresponsive local command cannot replace a downloaded program", async () => {
  const f = installedFixture();
  const { change, call } = f.serve()();
  const marker = join(home, "waiting");
  const command = join(home, "silent");
  writeFileSync(command, '#!/bin/sh\ntouch "' + marker + '"\nexec sleep 60\n', { mode: 0o700 });
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const deadline = new AbortController();
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 30_000 ? deadline.signal : timeout(ms)));
  try {
    const pending = change({ action: "setProgram", id: f.id, program: { command, args: [] } });
    await vi.waitFor(() => expect(existsSync(marker)).toBe(true), { timeout: 5000 });
    deadline.abort();
    expect((await pending).error?.message).toContain("too long");
    expect((await call("agents.list", {})).result).toMatchObject({
      agents: [
        { id: f.id, acp: { registry: { overridden: false }, program: { command: f.command } } },
      ],
    });
  } finally {
    deadline.abort();
    timer.mockRestore();
  }
}, 10000);

test("a download refuses a stale target, an insecure redirect, links and missing targets", async () => {
  const f = binaryFixture();
  const { change } = f.serve()();
  await change({ action: "registry" });
  expect((await change(f.download("acpgone"))).error?.message).toContain("removed");
  f.request.mockResolvedValueOnce(
    new Response(null, { status: 302, headers: { location: "http://example.org/file" } }),
  );
  expect((await change(f.download())).error?.message).toContain("HTTPS");
  f.update(tgzOf([{ name: "bin/pebble", type: "link" }]));
  f.file.archive = "https://example.org/pebble.tgz";
  await change({ action: "registry" });
  expect((await change(f.download())).error?.message).toContain("link");
  f.update(testZip([["other", f.script]]));
  await change({ action: "registry" });
  expect((await change(f.download())).error?.message).toContain("expected program");
  expect(readdirSync(join(dataDir, "acp-programs"))).toEqual([]);
  expect(existsSync(join(dataDir, "custom-acp.json"))).toBe(false);
});

test("only the initiating connection can cancel a pending download and restart clears abandoned files", async () => {
  const f = binaryFixture();
  const programs = join(dataDir, "acp-programs");
  mkdirSync(join(programs, ".pending-" + randomUUID()), { recursive: true });
  const clients = f.serve();
  const { change } = clients();
  const other = clients();
  await change({ action: "registry" });
  const attempt = f.download();
  const cancel = { action: "cancelDownload", requestId: attempt.requestId };
  let started = false;
  f.request.mockImplementationOnce(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([1]));
            started = true;
          },
        }),
      ),
  );
  const deadline = vi.spyOn(AbortSignal, "timeout");
  onTestFinished(() => deadline.mockRestore());
  const pending = change(attempt);
  await vi.waitFor(() => expect(started).toBe(true));
  await other.change(cancel);
  await change({ ...cancel, requestId: randomUUID() });
  expect((await change(f.download())).error?.message).toContain("in progress");
  await change(cancel);
  expect((await pending).error?.message).toContain("cancelled");
  expect(deadline).toHaveBeenCalledWith(570_000);
  expect(readdirSync(programs)).toEqual([]);
  expect(existsSync(join(dataDir, "custom-acp.json"))).toBe(false);
});

test("inspection offers independent selects, filtered commands and sign-in without a prompt", async () => {
  mkdirSync(dataDir);
  const peer = setupConnection({
    handlers: setupHandlers({ home, dataDir, environment: async () => ({ HOME: home }) }),
  });
  peer.hello(["acp-offers", "custom-acp"]);
  peer.request(1, "agents.acp", offersAgent(home));
  const added = await peer.reply(1);
  expect(added.error).toBeUndefined();
  const agent = added.result?.id;
  peer.request(2, "agents.acpOffers", { agent });
  const listed = await peer.reply(2);
  expect(listed.result).toMatchObject({
    known: true,
    commands: [
      { name: "draw", hint: "color" },
      { name: "dye", skill: true },
    ],
    options: [
      { id: "profile" },
      { id: "ink" },
      { id: "mode", choices: [{ value: "write" }, { value: "plan", group: "Group" }] },
    ],
    auth: [
      { kind: "agent" },
      { kind: "terminal" },
      { kind: "environment", variables: ["INK_TOKEN"] },
    ],
  });
  expect(existsSync(join(home, "offers.cjs.prompt"))).toBe(false);
  peer.request(3, "agents.list", {});
  expect((await peer.reply(3)).result?.agents).toContainEqual(
    expect.objectContaining({ id: agent, signInUnknown: true }),
  );
  peer.request(4, "agents.acpOffers", { agent, cwd: home });
  expect((await peer.reply(4)).error).toBeDefined();
});

test("profile, ink and planning apply before a prompt, survive reopening and reject stale choices", async () => {
  const server = await begin();
  const peer = await connect();
  const agent = (await peer.client.call("agents.acp", offersAgent(home))).id!;
  const project = await addProject(peer);
  const acpOptions = [
    { id: "profile", value: "poet" },
    { id: "ink", value: "green" },
    { id: "mode", value: "plan" },
  ];
  await expect(
    peer.client.call("sessions.start", {
      project,
      agent,
      acpOptions: [{ id: "ink", value: "old" }],
    }),
  ).rejects.toThrow(/ink/);
  const session = (await peer.client.call("sessions.start", { agent, project, acpOptions })).session
    .id;
  expect(await turn(peer, session, "describe")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("poet green plan");
  expect(await peer.client.call("agents.acpOffers", { agent, target: { session } })).toMatchObject({
    commands: [],
    known: true,
  });
  await stop(server);
  await begin();
  const next = await connect();
  await next.client.call("sessions.setModel", {
    session,
    model: null,
    thinkingLevel: null,
    acpOptions: [{ id: "ink", value: "blue" }],
  });
  expect(await turn(next, session, "again")).toBe("done");
  expect(lastAgentText(known(await timeline(next, session)))).toBe("poet blue plan");
}, 60000);

test("checking a saved agent for folder moves leaves discovery intact", async () => {
  mkdirSync(dataDir);
  const command = process.execPath;
  const program = vi.spyOn(listing, "isolatedAcp").mockImplementation(async (...args) => {
    const [, , , , , validate, work] = args;
    if (typeof work === "function") throw new Error("Expected inspection");
    const init = {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, auth: { status: {} } },
      authMethods: [{ id: "device", name: "Device" }],
    };
    const ask = async (method: string) =>
      method === "auth/status"
        ? { state: "unknown" }
        : {
            sessionId: "ink",
            configOptions: [
              { id: "profile", type: "select", currentValue: "one", options: [{ value: "one" }] },
            ],
          };
    return work.initialized(init, ask, home, validate(init));
  });
  const id = "acpink";
  writeFileSync(
    join(dataDir, "custom-acp.json"),
    JSON.stringify([{ id, name: "Ink", command, args: [] }]),
  );
  const db = memoryDatabase();
  const adapters: AgentAdapter[] = [];
  const custom = new CustomAcp(db, dataDir, adapters, vi.fn(), vi.fn());
  const run = { env: { HOME: home }, clean: new TextCleaner(), signal: AbortSignal.timeout(10000) };
  try {
    const check = adapters[0]!.canResumeInAnotherFolder;
    if (typeof check !== "function") throw new Error("Expected a resume check");
    expect(await check(run)).toBe(true);
    const found = await custom.offers(id, run, "defaults");
    expect(found.auth[0]?.name).toBe("Device");
    expect(found.options[0]?.id).toBe("profile");
    expect(await adapters[0]!.check(run)).toMatchObject({ signInUnknown: true });
  } finally {
    program.mockRestore();
    custom.close();
    db.close();
  }
});

test("planning alongside auto keeps compatible choices through a model switch and restart", async () => {
  const server = await begin();
  const peer = await connect();
  writeFileSync(join(home, "offers.cjs.models"), "");
  const agent = (await peer.client.call("agents.acp", offersAgent(home))).id!;
  const project = await addProject(peer);
  const {
    session: { id: session },
  } = await peer.client.call("sessions.start", {
    project,
    agent,
    model: "a",
    mode: "auto",
    acpOptions: [
      { id: "ink", value: "green" },
      { id: "mode", value: "plan" },
    ],
  });
  expect(await turn(peer, session, "describe")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("reporter green plan a");
  await peer.client.call("sessions.setModel", { session, model: "b", thinkingLevel: null });
  expect(await turn(peer, session, "describe")).toBe("done");
  expect(lastAgentText(known(await timeline(peer, session)))).toBe("reporter plan b");
  await stop(server);
  await begin();
  const next = await connect();
  expect(await turn(next, session, "again")).toBe("done");
  expect(lastAgentText(known(await timeline(next, session)))).toBe("reporter plan b");
});

test("a fresh profile choice recovers from a retired option without accepting stale input", async () => {
  const server = await begin();
  const peer = await connect();
  const agent = (await peer.client.call("agents.acp", offersAgent(home))).id!;
  const project = await addProject(peer);
  const acpOptions = [{ id: "ink", value: "green" }];
  const {
    session: { id: session },
  } = await peer.client.call("sessions.start", { project, agent, acpOptions });
  expect(await turn(peer, session, "describe")).toBe("done");
  await stop(server);
  writeFileSync(join(home, "offers.cjs.retired"), "");
  await begin();
  const next = await connect();
  expect(await turn(next, session, "describe")).toBe("error");
  const change = { session, model: null, thinkingLevel: null };
  await expect(next.client.call("sessions.setModel", { ...change, acpOptions })).rejects.toThrow(
    /ink/,
  );
  await next.client.call("sessions.setModel", {
    ...change,
    acpOptions: [{ id: "profile", value: "poet" }],
  });
  expect(await turn(next, session, "again")).toBe("done");
  expect(lastAgentText(known(await timeline(next, session)))).toBe("poet write");
});

test("a session keeps compatible choices until the last option disappears", async () => {
  mkdirSync(dataDir);
  const agent = "acpink";
  const models = ["a", "b"].map((id) => ({
    id,
    name: id,
    default: id === "a",
    description: null,
    thinkingLevels: [],
    defaultThinkingLevel: null,
  }));
  writeFileSync(
    join(dataDir, "custom-acp.json"),
    JSON.stringify([{ id: agent, name: "Ink", command: process.execPath, args: [], models }]),
  );
  const db = memoryDatabase();
  const peer = setupConnection({
    handlers: setupHandlers({ db, home, dataDir, environment: async () => ({ HOME: home }) }),
  });
  const available = vi.spyOn(CustomAcp.prototype, "offers");
  const show = (...ids: string[]) =>
    available.mockResolvedValue({
      auth: [],
      commands: [],
      known: true,
      options: ids.map((id) => ({
        id,
        name: id,
        currentValue: "one",
        choices: [
          { value: "one", name: "One" },
          { value: "two", name: "Two" },
        ],
      })),
    });
  const stored = () => db.prepare("SELECT choices FROM session_acp_choices").get()?.choices;
  try {
    peer.hello(["acp-offers", "custom-acp"]);
    peer.request(1, "projects.add", { path: folder });
    const added = await peer.reply(1);
    if (!added.result) throw new Error(added.error?.message);
    const project = (added.result.project as { id: string }).id;
    peer.request(2, "projects.setTrust", { project, trust: "trusted" });
    expect((await peer.reply(2)).error).toBeUndefined();
    show("ink", "profile");
    const profile = { id: "profile", value: "two" };
    const ink = { id: "ink", value: "two" };
    peer.request(3, "sessions.start", { agent, project, model: "a", acpOptions: [ink, profile] });
    const started = await peer.reply(3);
    if (!started.result) throw new Error(started.error?.message);
    const session = (started.result.session as { id: string }).id;
    const change = { session, model: "b", thinkingLevel: null };
    show("profile");
    peer.request(4, "sessions.setModel", change);
    expect((await peer.reply(4)).error).toBeUndefined();
    expect(stored()).toBe(JSON.stringify([profile]));
    show("mode");
    peer.request(5, "sessions.setModel", { ...change, acpOptions: [ink] });
    expect((await peer.reply(5)).error?.message).toContain("ink");
    expect(stored()).toBe(JSON.stringify([profile]));
    const mode = { id: "mode", value: "one" };
    peer.request(6, "sessions.setModel", { ...change, acpOptions: [mode] });
    expect((await peer.reply(6)).error).toBeUndefined();
    expect(stored()).toBe(JSON.stringify([mode]));
    show();
    peer.request(7, "sessions.setModel", { ...change, acpOptions: [] });
    expect((await peer.reply(7)).error).toBeUndefined();
    expect(stored()).toBe("[]");
  } finally {
    available.mockRestore();
    db.close();
  }
});
