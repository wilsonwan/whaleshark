import { piExtension } from "../apps/server/src/pi-grant.ts";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vite-plus/test";
import {
  agentPids,
  connect,
  dataDir,
  entityData,
  refusal,
  home,
  known,
  socketPath,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForOpenRequests,
  waitForState,
  waitUntilGone,
  addProject,
  root,
} from "../apps/server/src/test-session-server.ts";
import { connectProtocolClient, type ServerProcess } from "../apps/server/src/test-support.ts";

vi.setConfig({ testTimeout: 60_000 });

const steers = () => {
  const path = join(home, "steers");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};
const storedSessions = () => {
  const path = join(home, "pi-sessions");
  return existsSync(path) ? readdirSync(path) : [];
};
const newSessions = (earlier: string[]) => {
  const added = storedSessions().filter((name) => !earlier.includes(name));
  expect(added).toHaveLength(1);
  return added;
};
const waitForSteers = (expected: string) =>
  vi.waitFor(() => expect(steers()).toBe(expected), { timeout: 10000 });

describe("on a fresh Pi server each", () => {
  useSessionServers();

  async function open() {
    const server = await start("pi");
    const client = await connect();
    const project = await addProject(client);
    const session = await startSession(client, "pi", project);
    return { server, client, project, session };
  }

  test("a signed-out Pi is reported without disclosing sign-in output or changing its settings", async () => {
    const dir = join(home, ".pi/agent");
    mkdirSync(dir, { recursive: true });
    const settings = join(dir, "settings.json");
    const original = '{"defaultProvider":"example"}';
    writeFileSync(settings, original);
    const server = await start("pi-signed-out");
    const client = await connect();
    const reply = await client.client.call("agents.list", {});
    expect(reply.agents).toMatchObject([
      {
        id: "pi",
        name: "Pi",
        state: "signed-out",
        tools: true,
        capabilities: {
          models: true,
          steer: true,
          compact: true,
          contextUsage: true,
          limits: false,
          limitStop: false,
          spendReset: false,
          subagents: false,
          stopSubagent: false,
          relayedServers: true,
          commands: true,
          images: true,
          files: true,
        },
        permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
      },
    ]);
    expect(JSON.stringify([reply, client.events, server.stderr()])).not.toContain(
      "synthetic-private-auth-output",
    );
    await stop(server);
    for (const file of readdirSync(dataDir, { recursive: true, withFileTypes: true })) {
      if (file.isFile())
        expect(
          readFileSync(join(file.parentPath, file.name)).includes("synthetic-private-auth-output"),
        ).toBe(false);
    }
    expect(readFileSync(settings, "utf8")).toBe(original);
    const trace = JSON.parse(readFileSync(join(home, "pi-listings"), "utf8")) as {
      folder: string;
      pid: number;
    };
    expect(trace).toMatchObject({
      mode: 0o700,
      args: ["--mode", "rpc", "--no-session", "--no-approve", "--no-mcp", "--no-context-files"],
    });
    expect(existsSync(trace.folder)).toBe(false);
    await waitUntilGone(trace.pid);
    expect(readdirSync(home, { recursive: true })).toEqual([
      ".pi",
      "pi-listings",
      ".pi/agent",
      ".pi/agent/settings.json",
    ]);
  });

  test("listing leaves no session, shares a cache, and restores the chosen model and its defaults", async () => {
    const { client, project } = await open();
    const list = () => client.client.call("agents.models", { agent: "pi" });
    const { models } = await list();
    expect(
      models.map((m) => [m.id, m.default, m.thinkingLevels.length, m.defaultThinkingLevel]),
    ).toEqual([
      ["example/vision", true, 5, "medium"],
      ["other/reason/v2", false, 5, "medium"],
      ["example/plain", false, 1, "off"],
    ]);
    expect((await list()).models).toEqual(models);
    expect(readdirSync(home)).toEqual(["pi-listings"]);
    const listings = readFileSync(join(home, "pi-listings"), "utf8").trim().split("\n");
    expect(listings).toHaveLength(2);
    const listing = JSON.parse(listings[0]!) as { folder: string; pid: number };
    expect(listing).toMatchObject({
      mode: 0o700,
      args: ["--mode", "rpc", "--no-session", "--no-approve", "--no-mcp", "--no-context-files"],
    });
    expect(existsSync(listing.folder)).toBe(false);
    await waitUntilGone(listing.pid);
    const choice = { model: "other/reason/v2", thinkingLevel: "high" };
    const session = (
      await client.client.call("sessions.start", { project, agent: "pi", ...choice })
    ).session.id;
    const last = async () => known(await timeline(client, session)).at(-1);
    expect(await turn(client, session, "models")).toBe("done");
    expect(await last()).toMatchObject({
      model: "Reason",
      text: `other/reason/v2 high ["--mode","rpc","--approve","--model","other/reason/v2","--thinking","high","--extension","${piExtension}"]`,
    });
    expect(await turn(client, session, "refuse-model")).toBe("done");
    const change = (model: string | null, thinkingLevel: string | null) =>
      client.client.call("sessions.setModel", { session, model, thinkingLevel });
    expect(await refusal(change("example/plain", "off"))).toMatchObject({
      code: "model_unavailable",
      message: expect.stringContaining("Model refused"),
    });
    expect(await entityData(client, "session", session)).toMatchObject(choice);
    expect(await turn(client, session, "models")).toBe("done");
    await change("other/reason/v2", null);
    expect(await turn(client, session, "models")).toBe("done");
    expect(await last()).toMatchObject({ text: expect.stringContaining("other/reason/v2 medium") });
    await change(null, null);
    expect(await turn(client, session, "models")).toBe("done");
    expect(await last()).toMatchObject({
      model: "Vision",
      text: expect.stringContaining("example/vision medium"),
    });
  });
});

describe("on one Pi server", () => {
  useSessionServers("all");
  let server: ServerProcess;
  let projects = 0;
  beforeAll(async () => {
    server = await start("pi");
  });

  async function openShared() {
    const client = await connect();
    const path = join(root, "project-" + ++projects);
    mkdirSync(path);
    const { id } = (await client.client.call("projects.add", { path })).project;
    await client.client.call("projects.setTrust", { project: id, trust: "trusted" });
    return { client, project: id, path, session: await startSession(client, "pi", id) };
  }

  test("trust changes restart Pi with its own store and the same session", async () => {
    const earlier = storedSessions();
    const { client, session, project, path } = await openShared();
    async function environment() {
      expect(await turn(client, session, "env")).toBe("done");
      const item = known(await timeline(client, session)).at(-1);
      if (item?.kind !== "agent") throw Error("Missing environment");
      return JSON.parse(item.text) as { args: string[]; folder: string; names: string[] };
    }
    expect(await environment()).toMatchObject({
      folder: path,
      args: ["--mode", "rpc", "--approve", "--extension", piExtension],
      names: expect.arrayContaining(["HOME"]),
    });
    const [reference] = newSessions(earlier);
    mkdirSync(join(path, ".pi"));
    writeFileSync(join(path, ".pi/settings.json"), '{"sessionDir":"here"}');
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect((await environment()).args).toEqual([
      "--mode",
      "rpc",
      "--no-approve",
      "--no-context-files",
      "--session-dir",
      join(home, ".pi/agent/sessions"),
      "--session",
      reference,
      "--extension",
      piExtension,
    ]);
    expect(agentPids(server, session)).toHaveLength(2);
  });

  test("a missing Pi session is forgotten and the next turn starts a new conversation", async () => {
    const earlier = storedSessions();
    const { client, session } = await openShared();
    const logged = server.stderr().length;
    expect(await turn(client, session, "exit")).toBe("done");
    const pid = agentPids(server, session).at(-1)!;
    await server.waitForLog(new RegExp(`process ${pid} .* ended with exit code 0`));
    const [stored] = newSessions(earlier);
    rmSync(join(home, "pi-sessions", stored!));
    expect(await turn(client, session, "history")).toBe("error");
    expect(server.stderr().slice(logged)).toContain("Cleared the agent's reference");
    expect(await turn(client, session, "history")).toBe("done");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({ text: "0" });
  });

  test.each(["written", "empty", "dismissed"])(
    "a reconnected client can answer all four Pi questions (%s)",
    async (mode) => {
      const { client, session } = await openShared();
      const bytes: Buffer[] = [];
      const observe = (chunk: Buffer) => bytes.push(chunk);
      client.socket.prependListener("data", observe);
      await client.client.call("timeline.subscribe", { session });
      await client.client.call("sessions.send", { session, text: "ask four questions" });
      const requests = await waitForOpenRequests(client, session, 4);
      expect(requests.map((item) => item.details)).toMatchObject([
        { questions: [{ text: "Colour", options: [{ label: "Blue" }, { label: "Green" }] }] },
        {
          questions: [
            {
              text: "Continue?\nCheck the colour.",
              piDialog: { method: "confirm", titleLength: 9 },
            },
          ],
        },
        {
          questions: [
            {
              text: "Name",
              written: true,
              piDialog: { method: "input", placeholder: "Your name", titleLength: 4 },
            },
          ],
        },
        {
          questions: [
            {
              text: "Notes\nA first draft",
              written: true,
              piDialog: { method: "editor", titleLength: 5 },
            },
          ],
        },
      ]);
      client.close();
      const next = await connectProtocolClient(socketPath);
      next.socket.prependListener("data", observe);
      try {
        expect(await entityData(next, "session", session)).toMatchObject({
          state: "needs-you",
          piStatus: ["Awaiting feedback"],
        });
        const snapshot = await next.client.call("timeline.subscribe", { session });
        expect(snapshot.items.slice(1)).toEqual(requests);
        const answers = [
          { chosen: ["Green"], written: null },
          { chosen: [mode === "written" ? "Yes" : "No"], written: null },
          mode === "empty"
            ? { chosen: ["Send empty answer"], written: null }
            : { chosen: [], written: "Alex" },
          { chosen: [], written: "A second\ndraft" },
        ];
        for (const [i, item] of [...requests.entries()].reverse())
          await next.client.call("sessions.answer", {
            session,
            request: item.id,
            answer: {
              kind: "question",
              answers: mode === "dismissed" && i === 2 ? null : [answers[i]!],
            },
          });
        await waitForState(next, session, "done");
        const items = known(await timeline(next, session));
        expect(items.slice(1, 5).map((item) => item.kind === "request" && item.outcome)).toEqual([
          "answered",
          "answered",
          mode === "dismissed" ? "dismissed" : "answered",
          "answered",
        ]);
        expect(items.at(-1)).toMatchObject({
          text:
            "select Green\nconfirm " +
            String(mode === "written") +
            "\ninput " +
            (mode === "empty" ? "" : mode === "dismissed" ? "cancelled" : "Alex") +
            "\neditor A second\ndraft",
        });
        const wire = Buffer.concat(bytes).toString();
        expect(wire).toContain('"outcome":"open"');
        expect(wire).toContain('"outcome":"answered"');
        expect(wire).not.toContain("personOnly");
      } finally {
        next.close();
      }
    },
  );

  test("each identical steer reaches a separate tool step while a trust change clears commands", async () => {
    const { client, session, project } = await openShared();
    const before = steers();
    const commands = () => client.client.call("sessions.commands", { session });
    expect(await turn(client, session, "commands hello")).toBe("done");
    expect(await commands()).toEqual({
      known: true,
      commands: [
        { name: "example", description: null, hint: null },
        { name: "quick", description: "Quick reply", hint: null },
        { name: "skill:demo", description: null, hint: null, skill: true },
      ],
    });
    expect(await turn(client, session, "/example  as typed")).toBe("done");
    expect(known(await timeline(client, session)).at(-1)).toMatchObject({
      text: "/example  as typed",
    });
    const from = client.events.length;
    await client.client.call("sessions.send", { session, text: "steer" });
    for (let i = 0; i < 2; i++)
      await client.client.call("sessions.send", { session, text: "same", delivery: "steer" });
    await waitForSteers(before + "s");
    await client.client.call("projects.setTrust", { project, trust: "untrusted" });
    expect(await commands()).toEqual({ known: false, commands: [] });
    const step = () => process.kill(agentPids(server, session)[0]!, "SIGUSR2");
    step();
    await waitForSteers(before + "ss");
    step();
    await vi.waitFor(
      async () =>
        expect((await client.client.call("sessions.queue", { session })).entries).toEqual([]),
      { timeout: 10000 },
    );
    step();
    await waitForState(client, session, "done", from);
    const items = known(await timeline(client, session)).slice(4);
    expect(items.map((i) => (i.kind === "user" ? i.text : i.kind))).toEqual([
      "steer",
      "tool",
      "same",
      "tool",
      "same",
      "tool",
      "tool",
      "agent",
    ]);
    expect(await commands()).toEqual({ known: false, commands: [] });
    expect(await turn(client, session, "/quick hi")).toBe("done");
    expect((await commands()).commands.map((c) => c.name)).toEqual(["quick", "skill:demo"]);
  });

  test("a stop returns the untaken steer once without running it", async () => {
    const { client, session } = await openShared();
    const before = steers();
    await client.client.call("sessions.send", { session, text: "steer" });
    await client.client.call("sessions.send", { session, text: "pending", delivery: "steer" });
    await waitForSteers(before + "s");
    await client.client.call("sessions.stop", { session });
    await waitForSteers(before + "sc");
    expect((await client.client.call("sessions.queue", { session })).entries).toMatchObject([
      { kind: "follow-up", text: "pending" },
    ]);
    expect(known(await timeline(client, session)).filter((i) => i.kind === "user")).toMatchObject([
      { text: "steer" },
    ]);
    expect((await entityData(client, "session", session)).state).not.toBe("working");
  });
});
