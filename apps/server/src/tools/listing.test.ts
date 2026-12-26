import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { FakeTools } from "../fake-tool-scripts.ts";
import { tooManyRunningText, waitText } from "./calls.ts";
import { ToolsEndpoint } from "./endpoint.ts";
import { firstTools } from "./first-tools.ts";
import { catalogueOf } from "./find-tools.ts";
import { testOnlyTools, lookupResult } from "./test-catalogue.ts";
import { project, setup } from "./test-session-tools.ts";
import { callsPerMinute, maxRunningCalls } from "./tokens.ts";

async function fixture() {
  const h = setup();
  const clock = new TestClock();
  const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {}, clock });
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
  const server = endpoint.serve({ ...h.optionsForTools, catalogue });
  const connect = async (session: string, once = true, agentDesktops = false) => {
    const grant = server.grant(session, undefined, false, agentDesktops);
    if (once) grant.tools.listToolsOnce!();
    const tools = new FakeTools(grant.tools);
    const client = await tools.client();
    onTestFinished(() => client.close());
    return { revoke: grant.revoke, tools, client, access: grant.tools };
  };
  return { h, clock, server, connect };
}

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

test("the first connection fixes the listing choice even after it closes", async () => {
  const { connect, h } = await fixture();
  const { client, access, tools } = await connect(h.caller, false);
  const core = await tools.names();
  expect(core).toEqual([
    "find_tools",
    "show_message",
    "keep_working",
    "show_page",
    "check_page",
    "show_proof",
  ]);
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
