import type { DatabaseSync } from "node:sqlite";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { FakeTools } from "../fake-tool-scripts.ts";
import { tooManyRunningText, waitText } from "./calls.ts";
import { ToolsEndpoint, type LoadedToolNames } from "./endpoint.ts";
import { firstTools } from "./first-tools.ts";
import { catalogueOf } from "./find-tools.ts";
import { LoadedTools } from "./loaded-tools.ts";
import { testOnlyTools, lookupResult } from "./test-catalogue.ts";
import { project, setup } from "./test-session-tools.ts";
import { callsPerMinute, maxRunningCalls } from "./tokens.ts";

async function fixture(db?: DatabaseSync, loaded?: LoadedToolNames) {
  const h = setup({ db, features: ["agent-browser-access"] });
  const clock = new TestClock();
  const logs: string[] = [];
  const endpoint = await ToolsEndpoint.open({
    version: "1",
    log: (line) => logs.push(line),
    clock,
  });
  onTestFinished(() => endpoint.stop());
  const catalogue = catalogueOf([
    ...firstTools(),
    ...testOnlyTools,
    {
      ...testOnlyTools[0]!,
      name: "test_outside",
      run: ({ load }) => {
        load(["missing_tool"]);
        return { text: "ignored" };
      },
    },
  ]);
  const server = endpoint.serve({ ...h.optionsForTools, catalogue, ...(loaded && { loaded }) });
  const connect = async (session: string, once = true, agentDesktops = false) => {
    const grant = server.grant(session, undefined, false, agentDesktops);
    if (once) grant.tools.listToolsOnce!();
    const tools = new FakeTools(grant.tools);
    const client = await tools.client();
    onTestFinished(() => client.close());
    return { revoke: grant.revoke, tools, client, access: grant.tools };
  };
  return { h, clock, logs, server, connect };
}

const coreNames = [
  "find_tools",
  "show_message",
  "keep_working",
  "show_page",
  "check_page",
  "show_proof",
];
const load = (tools: FakeTools, query: string) => tools.call("find_tools", { query });

test.skipIf(process.platform !== "linux" || !["arm64", "x64"].includes(process.arch))(
  "agents with fixed and refreshable listings can both find desktop tools",
  async () => {
    const { connect, h } = await fixture();
    for (const once of [true, false]) {
      const old = await connect(h.start(), once);
      expect(old.access.preAllowed).not.toContain("desktop_look");
      expect(old.access.asksPerson).not.toContain("desktop_open");
      await old.tools.call("find_tools", { query: "desktop" });
      expect((await old.tools.names()).filter((name) => name.startsWith("desktop_"))).toEqual([]);
      expect(await old.tools.call("desktop_look", {})).toMatchObject({
        kind: "failed",
        text: expect.stringContaining("Unknown tool: desktop_look"),
      });
      const { tools, access } = await connect(h.start(), once, true);
      expect((await tools.names()).includes("desktop_look")).toBe(once);
      if (!once) await tools.call("find_tools", { query: "desktop" });
      expect(await tools.names()).toEqual(
        expect.arrayContaining(["desktop_look", "desktop_open", "desktop_type"]),
      );
      expect(access.preAllowed).toContain("desktop_look");
      expect(access.asksPerson).toContain("desktop_open");
    }
  },
);

test.skipIf(process.platform !== "linux" || !["arm64", "x64"].includes(process.arch))(
  "a loaded desktop tool is listed only while the session may use desktops",
  async () => {
    const { connect, h } = await fixture();
    const session = h.start();
    const desktopNames = async (agentDesktops: boolean) =>
      (await (await connect(session, false, agentDesktops)).tools.names()).filter((name) =>
        name.startsWith("desktop_"),
      );
    await load((await connect(session, false, true)).tools, "desktop");
    expect(await desktopNames(false)).toEqual([]);
    expect(await desktopNames(true)).toContain("desktop_look");
  },
);

test("the first connection fixes the listing choice even after it closes", async () => {
  const { connect, h } = await fixture();
  const { client, access, tools } = await connect(h.caller, false);
  const core = await tools.names();
  expect(core).toEqual(coreNames);
  expect(() => access.listToolsOnce!()).toThrow(/already/i);
  expect(await tools.names()).toEqual(core);
  await client.close();
  expect(() => access.listToolsOnce!()).toThrow(/already/i);
});

test("only clients that refresh advertise list changes and load each known tool once", async () => {
  const { connect, h } = await fixture();
  for (const once of [true, false]) {
    const { client, tools } = await connect(h.caller, once);
    expect(client.getServerCapabilities()?.tools?.listChanged).toBe(!once);
    const notice = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, notice);
    const before = await tools.names();
    for (let i = 0; i < 2; i++) {
      expect(await tools.call("find_tools", { query: "test_lookup" })).toMatchObject({
        isError: false,
      });
    }
    const after = await tools.names();
    expect(after.filter((name) => name === "test_lookup")).toHaveLength(1);
    if (once) expect(after).toEqual(before);
    expect(notice).toHaveBeenCalledTimes(once ? 0 : 1);
    expect(await tools.call("test_outside")).toMatchObject({ isError: false });
    expect(await tools.names()).toEqual(after);
    expect(notice).toHaveBeenCalledTimes(once ? 0 : 1);
  }
});

test("initially listed tools refuse unrelated subagents and higher permission targets", async () => {
  const { connect, h } = await fixture();
  const { tools } = await connect(h.caller);
  expect(await tools.names()).toEqual(expect.arrayContaining(["subagent_read", "session_update"]));
  const unrelated = h.sessions.start({ project, agent: "test", mode: "accept-edits" }).session.id;
  const higher = h.start();
  expect(await tools.call("subagent_read", { session: unrelated })).toMatchObject({
    isError: true,
    text: expect.stringMatching(/^not_allowed: .*own subagents/),
  });
  expect(await tools.call("session_update", { session: higher, title: "Next" })).toMatchObject({
    isError: true,
    text: expect.stringMatching(/^not_allowed: .*higher permission mode/),
  });
  expect(h.data(higher).title).not.toBe("Next");
  expect(await tools.call("session_update", { session: unrelated, title: "Next" })).toMatchObject({
    isError: false,
  });
});

test("a replacement grant revokes the previous list-once connection", async () => {
  const { connect, h } = await fixture();
  const old = await connect(h.caller);
  await old.tools.names();
  const current = await connect(h.caller);
  await expect(old.tools.names()).rejects.toThrow(/token is missing or not live/);
  expect(await current.tools.names()).toContain("test_lookup");
});

test.each(["body", "initialization"])(
  "revoking a grant during %s prevents a new MCP session",
  async (phase) => {
    const { h, clock, server } = await fixture();
    const { tools, revoke } = server.grant(h.caller);
    tools.listToolsOnce!();
    if (phase === "body") {
      const clear = clock.clearTimeout.bind(clock);
      vi.spyOn(clock, "clearTimeout").mockImplementationOnce((handle) => {
        clear(handle);
        revoke();
      });
    } else {
      const transport = StreamableHTTPServerTransport.prototype;
      const spy = vi.spyOn(transport, "handleRequest").mockImplementationOnce(function (
        this: StreamableHTTPServerTransport,
        ...args
      ) {
        revoke();
        spy.mockRestore();
        return this.handleRequest(...args);
      });
      onTestFinished(() => spy.mockRestore());
    }
    const response = await fetch(tools.url, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + tools.token,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      }),
    });
    await response.body?.cancel();
    expect(response.status).toBe(phase === "body" ? 401 : 404);
    expect(response.headers.has("mcp-session-id")).toBe(false);
  },
);

test("list-once connections share a grant's call rate and concurrency limits", async () => {
  const { connect, h } = await fixture();
  const { tools, access, revoke } = await connect(h.caller);
  const other = new FakeTools(access);
  const client = await other.client();
  onTestFinished(() => client.close());
  expect(await tools.names()).toContain("test_wait");
  const started = vi.spyOn(h.sessions, "addNotice").mockImplementation(() => {});
  const waiting = Array.from({ length: maxRunningCalls }, () => tools.call("test_wait"));
  await vi.waitFor(() => expect(started).toHaveBeenCalledTimes(maxRunningCalls));
  expect(await other.call("test_lookup")).toMatchObject({
    isError: true,
    text: tooManyRunningText,
  });
  revoke();
  await Promise.all(waiting);
  const next = await connect(h.caller);
  const sibling = new FakeTools(next.access);
  const peer = await sibling.client();
  onTestFinished(() => peer.close());
  for (let i = 0; i < callsPerMinute; i++)
    expect(await next.tools.call("test_lookup")).toMatchObject({ text: lookupResult });
  expect(await sibling.call("test_lookup")).toMatchObject({ isError: true, text: waitText(1) });
});

test("a later connection of a session lists what it loaded from the start", async () => {
  const { connect, h } = await fixture();
  const session = h.start();
  const first = await connect(session, false);
  await load(first.tools, "lookup");
  const beside = new FakeTools(first.access);
  const peer = await beside.client();
  onTestFinished(() => peer.close());
  expect(await beside.names()).toEqual([...coreNames, "test_lookup"]);
  first.revoke();

  const { client, tools } = await connect(session, false);
  const notice = vi.fn();
  client.setNotificationHandler(ToolListChangedNotificationSchema, notice);
  expect(await tools.names()).toEqual([...coreNames, "test_lookup"]);
  expect(await tools.call("test_lookup")).toMatchObject({ isError: false, text: lookupResult });
  await load(tools, "lookup");
  expect(notice).not.toHaveBeenCalled();
});

test("loaded tools outlive the server, in the order in which they came", async () => {
  const old = await fixture();
  const [session, another] = [old.h.start(), old.h.start()];
  const before = await old.connect(session, false);
  await load(before.tools, "outside");
  await load(before.tools, "lookup");

  const { connect } = await fixture(old.h.db);
  expect(await (await connect(session, false)).tools.names()).toEqual([
    ...coreNames,
    "test_outside",
    "test_lookup",
  ]);
  expect(await (await connect(another, false)).tools.names()).toEqual(coreNames);
});

test("two connections of a session add to what it loaded and take nothing away", async () => {
  const { connect, h } = await fixture();
  const session = h.start();
  const { tools, access } = await connect(session, false);
  const beside = new FakeTools(access);
  const peer = await beside.client();
  onTestFinished(() => peer.close());
  await load(tools, "outside");
  await load(beside, "lookup");
  expect(await beside.names()).toEqual([...coreNames, "test_lookup"]);
  expect(await (await connect(session, false)).tools.names()).toEqual([
    ...coreNames,
    "test_outside",
    "test_lookup",
  ]);
});

test("a loaded tool that the catalogue does not have is kept and not listed", async () => {
  const { connect, h } = await fixture();
  const session = h.start();
  const names = new LoadedTools(h.db);
  names.add(session, ["renamed_tool", "test_lookup"]);
  expect(await (await connect(session, false)).tools.names()).toEqual([
    ...coreNames,
    "test_lookup",
  ]);
  expect(names.of(session)).toEqual(["renamed_tool", "test_lookup"]);
});

test("an agent that lists once leaves nothing behind", async () => {
  const { connect, h } = await fixture();
  const session = h.start();
  await load((await connect(session)).tools, "lookup");
  expect(new LoadedTools(h.db).of(session)).toEqual([]);
  expect(await (await connect(session, false)).tools.names()).toEqual(coreNames);
});

test("tools load for the connection when what a session loaded cannot be read or written", async () => {
  const fail = () => {
    throw new Error("disk I/O error at /private/path");
  };
  const { connect, h, logs } = await fixture(undefined, { of: fail, add: fail });
  const { tools } = await connect(h.start(), false);
  expect(await tools.names()).toEqual(coreNames);
  expect(await load(tools, "lookup")).toMatchObject({ isError: false });
  expect(await tools.names()).toEqual([...coreNames, "test_lookup"]);
  expect(logs.filter((line) => line.includes("loaded"))).toEqual([
    "Cannot read which tools a session loaded before",
    "Cannot keep which tools a session loaded",
  ]);
  expect(logs.join("\n")).not.toContain("disk");
});

test("Agent browser access is fixed for a grant, including saved tools, discovery and recording", async () => {
  const { connect, h } = await fixture();
  const session = h.caller;
  const other = h.sessions.start({ project: "other", agent: "test" }).session.id;
  const names = ["browser_open", "browser_read", "browser_act", "browser_screenshot"];
  const write = async (
    method: "settings.update" | "projects.setChoices",
    value: boolean | null,
  ) => {
    const id = h.peer.sent.length;
    h.peer.request(id, method, {
      ...(method === "projects.setChoices" && { project }),
      agentBrowserAccess: value,
    });
    expect(await h.peer.reply(id)).toMatchObject({ result: {} });
  };
  const first = await connect(session, false);
  await load(first.tools, "browser");
  expect(await first.tools.names()).toEqual(expect.arrayContaining(names));
  await write("projects.setChoices", false);
  expect(await first.tools.names()).toEqual(expect.arrayContaining(names));
  for (const once of [false, true]) {
    const { tools, client, access } = await connect(session, once);
    const found = await load(tools, "browser");
    for (const name of names) {
      expect(await tools.names()).not.toContain(name);
      expect(access.asksPerson).not.toContain(name);
      expect(JSON.stringify(found)).not.toContain(name);
      expect(await tools.call(name, {})).toMatchObject({
        isError: true,
        text: expect.stringMatching(
          /^not_allowed: Agent browser access.*folder.*settings.*next starts.*HTTP/,
        ),
      });
    }
    await load(tools, "record_start");
    const start = (await client.listTools()).tools.find((t) => t.name === "record_start")!;
    expect(start.inputSchema.properties).toHaveProperty("device");
    expect(JSON.stringify(start)).not.toContain("browser");
    expect(await tools.call("record_start", { browser: true })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/^not_allowed/),
    });
    expect(await tools.call("record_start", {})).toMatchObject({
      text: expect.stringContaining("turn"),
    });
  }
  expect(await (await connect(other)).tools.names()).toEqual(expect.arrayContaining(names));
  await write("settings.update", false);
  expect(await (await connect(other)).tools.call("browser_open")).toMatchObject({
    text: expect.stringContaining("off for this computer"),
  });
  await write("projects.setChoices", true);
  expect(await (await connect(session)).tools.names()).toEqual(expect.arrayContaining(names));
  await write("projects.setChoices", null);
  expect(await (await connect(session)).tools.names()).not.toContain("browser_open");
  await write("settings.update", true);
  expect(await (await connect(session)).tools.names()).toEqual(expect.arrayContaining(names));
});
