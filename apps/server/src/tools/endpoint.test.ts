import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { setup } from "./test-session-tools.ts";
import { watchTool } from "./watch-tool.ts";
import type { Conversation } from "./session-tools.ts";
import type { ForgeTools } from "./forge-tools.ts";
import { FakeTools } from "../fake-tool-scripts.ts";
import { defineTool, encodedBytes, listed, type ToolSessions } from "./catalogue.ts";
import { catalogueOf, searchOnlyDescription } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { testOnlyTools, lookupResult } from "./test-catalogue.ts";
import { needsTurnText, tooLargeText } from "./calls.ts";
import { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { temporaryFolder } from "../test-support.ts";
import { Directory } from "../directory.ts";
import { memoryDatabase } from "../test-connection.ts";
import { McpList } from "../mcp/list.ts";
import { GivenSecrets } from "../given-secrets.ts";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vite-plus/test";
import { z } from "zod";
import { ExitError } from "../exit.ts";
import { TestClock } from "../test-sessions.ts";
import { bodyMs, maxBodyBytes, readBody, ToolsEndpoint } from "./endpoint.ts";
import { Refusals, refusalLogMs } from "./refusals.ts";

const chunkBytes = 16 * 1024;

function countingBody(total: number) {
  const pulled = { bytes: 0 };
  const stream = new Readable({
    highWaterMark: chunkBytes,
    read() {
      if (pulled.bytes >= total) return void this.push(null);
      const size = Math.min(chunkBytes, total - pulled.bytes);
      pulled.bytes += size;
      this.push(Buffer.alloc(size, 0x61));
    },
  });
  return { stream, pulled };
}

describe("reading a request's body", () => {
  test("keeps a body of up to 256 KiB", async () => {
    const { stream } = countingBody(maxBodyBytes);
    const read = await readBody(stream, maxBodyBytes, bodyMs, new TestClock());
    expect(read.kind).toBe("read");
    expect(read.kind === "read" && read.bytes.length).toBe(maxBodyBytes);
  });

  test("stops reading a body of 300 KiB once 256 KiB is passed, so it never holds 300 KiB", async () => {
    const { stream, pulled } = countingBody(300 * 1024);
    const read = await readBody(stream, maxBodyBytes, bodyMs, new TestClock());
    expect(read).toEqual({ kind: "too-large" });
    for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
    // Node's Readable reads up to one highWaterMark ahead of what is consumed.
    expect(pulled.bytes).toBeLessThanOrEqual(maxBodyBytes + 2 * chunkBytes);
    expect(pulled.bytes).toBeLessThan(300 * 1024);
  });

  test("destroys a stream whose body does not arrive within 10 seconds", async () => {
    const clock = new TestClock();
    const stream = new Readable({ read() {} });
    const reading = readBody(stream, maxBodyBytes, bodyMs, clock);
    clock.advance(bodyMs - 1);
    expect(stream.destroyed).toBe(false);
    clock.advance(1);
    expect(await reading).toEqual({ kind: "timed-out" });
    expect(stream.destroyed).toBe(true);
  });
});

describe("refused requests", () => {
  test("are logged at most once a minute, with how many and why", () => {
    const clock = new TestClock();
    const logs: string[] = [];
    const refusals = new Refusals({ clock, log: (line) => logs.push(line) });
    refusals.count("origin");
    refusals.count("token");
    refusals.count("token");
    clock.advance(refusalLogMs - 1);
    expect(logs).toEqual([]);
    clock.advance(1);
    expect(logs).toEqual([
      "The tools endpoint refused 3 requests in the last minute: 1 for an Origin header, 2 for a token that is not live",
    ]);
    refusals.count("host");
    clock.advance(refusalLogMs);
    expect(logs).toHaveLength(2);
    clock.advance(refusalLogMs);
    expect(logs).toHaveLength(2);
  });
});

describe("the listener", () => {
  test("neither MCP path redirects a client, including unauthorised and unsupported requests", async () => {
    const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
    const root = await temporaryFolder();
    const clock = new TestClock();
    const service = endpoint.serve({
      catalogue: catalogueOf(firstTools()),
      clock,
      sessions: () => {
        throw new Error();
      },
      conversation: () => {
        throw new Error();
      },
      forge: () => {
        throw new Error();
      },
    });
    try {
      const list = new McpList({
        db: memoryDatabase(),
        directory: new Directory(),
        dataDir: root.path,
        uid: process.getuid!(),
      });
      list.add({
        name: "notes",
        enabled: true,
        transport: {
          kind: "command",
          command: "node",
          args: [fileURLToPath(new URL("../mcp/stdio-notes.ts", import.meta.url))],
          env: {},
          secretEnv: [],
        },
      });
      service.relay!({
        clock,
        list,
        log: () => {},
        notice: () => {},
        folder: async () => ({ path: root.path }),
        trusted: () => true,
        processesFor: () => ({ add: () => {}, remove: () => {} }),
      });
      const context = {
        agent: "fake",
        project: "project",
        env: { HOME: root.path, PATH: dirname(process.execPath) },
        secrets: new GivenSecrets(),
      };
      const { tools } = service.grant("redirect", context);
      tools.confirmServers!(["notes"]);
      const relay = tools.servers[0]!.url;
      expect(relay.startsWith(tools.url + "/s/")).toBe(true);
      const pending = service.grant("pending", context, true).tools;
      expect(pending.servers).toEqual([]);
      const attempt = () => fetch(relay, { headers: { Authorization: "Bearer " + pending.token } });
      expect((await attempt()).status).toBe(403);
      expect(pending.activate?.()).toBe(true);
      expect((await attempt()).status).toBe(404);
      for (const url of [
        tools.url,
        relay,
        tools.url + "?query=1",
        tools.url + "/s/dummy",
        tools.url + "/missing",
      ]) {
        let session: string | null = null;
        for (const method of ["POST", "GET", "DELETE", "PUT", "OPTIONS", "HEAD"])
          for (const auth of [true, false]) {
            const response: Response = await fetch(url, {
              method,
              redirect: "manual",
              headers: {
                ...(auth && { Authorization: `Bearer ${tools.token}` }),
                ...(session && { "Mcp-Session-Id": session }),
                "Content-Type": "application/json",
                Accept: "application/json, text/event-stream",
              },
              body:
                method === "POST"
                  ? JSON.stringify({
                      jsonrpc: "2.0",
                      method: "initialize",
                      id: 1,
                      params: {
                        protocolVersion: "2025-03-26",
                        capabilities: {},
                        clientInfo: { name: "check", version: "1" },
                      },
                    })
                  : undefined,
            });
            expect(response.status < 300 || response.status >= 400).toBe(true);
            expect(response.headers.has("location")).toBe(false);
            if (auth && method === "POST") session = response.headers.get("mcp-session-id");
            if (
              auth &&
              (url === tools.url || url === relay) &&
              ["POST", "GET", "DELETE"].includes(method)
            ) {
              expect(session).toBeTruthy();
              expect(response.ok).toBe(true);
            }
            if (method === "POST") {
              const body = await response.text();
              if (auth && url === relay) {
                expect(body).toContain('"name":"notes"');
                const ready = await fetch(url, {
                  method: "POST",
                  redirect: "manual",
                  headers: {
                    Authorization: `Bearer ${tools.token}`,
                    "Mcp-Session-Id": session!,
                    "Content-Type": "application/json",
                    Accept: "application/json, text/event-stream",
                  },
                  body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
                });
                expect(ready.status).toBe(202);
                expect(ready.headers.has("location")).toBe(false);
              }
            } else await response.body?.cancel();
          }
      }
    } finally {
      await endpoint.stop();
      await root.remove();
    }
  });
  test("the live listener uses 16 KiB headers and a 60 second keep-alive", async () => {
    const listen = vi.spyOn(Server.prototype, "listen");
    const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
    try {
      expect(listen.mock.contexts[0]).toMatchObject({
        maxHeaderSize: 16384,
        keepAliveTimeout: 60000,
        headersTimeout: 10000,
        maxConnections: 256,
      });
    } finally {
      listen.mockRestore();
      await endpoint.stop();
    }
  });

  test("that cannot be opened ends the start with code 1 and one line", async () => {
    const opening = ToolsEndpoint.open({ log: () => {}, version: "0.0.1", host: "192.0.2.1" });
    await expect(opening).rejects.toBeInstanceOf(ExitError);
    await expect(opening).rejects.toMatchObject({
      exitCode: 1,
      message: expect.stringMatching(
        /^Cannot open the tools endpoint on 192\.0\.2\.1: .*EADDRNOTAVAIL/,
      ),
    });
  });
});

test("a client that lists once sees exactly the offered tools on every connection with the same call guards", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
  const setHold = vi.fn();
  const offered = [...firstTools().filter((entry) => entry.core), ...testOnlyTools, watchTool];
  const catalogue = catalogueOf(offered);
  const sessions = {
    turnRunning: vi.fn(() => false),
    setHold,
    addNotice: vi.fn(),
    askForApproval: vi.fn(async () => ({ request: "request", choice: "deny", allows: false })),
    askForSecret: vi.fn(),
    findPage: vi.fn(),
    readPage: vi.fn(),
    showPage: vi.fn(),
    offerBuild: vi.fn(),
    showProof: vi.fn(),
  };
  const change = vi.fn();
  const server = endpoint.serve({
    catalogue,
    clock: new TestClock(),
    sessions: () => sessions,
    conversation: () => ({ scrub: (_, text) => text }) as Conversation,
    forge: () =>
      ({
        watches: {
          target: () => ({ repository: "owner/project", number: 1, title: "Title", version: 1 }),
          change,
        },
      }) as unknown as ForgeTools,
  });
  const { tools, revoke } = server.grant("once");
  tools.listToolsOnce!();
  const once = new FakeTools(tools);
  const dynamic = new FakeTools(server.grant("dynamic").tools);
  const second = new FakeTools(tools);
  const client = await once.client();
  try {
    const first = await client.listTools();
    expect(first.tools.map((t) => t.name)).toEqual([
      "find_tools",
      "show_message",
      "keep_working",
      "show_page",
      "check_page",
      "show_proof",
      "test_lookup",
      "test_wait",
      "test_turn_wait",
      "test_large",
      "pull_request_watch",
    ]);
    expect(first.tools[0]?.description).toContain("already listed");
    expect(tools.preAllowed).not.toContain("test_turn_wait");
    expect(tools.preAllowed).toContain("test_lookup");
    const search = { name: "find_tools", arguments: { query: "test_lookup" } };
    expect(await dynamic.names()).toEqual([
      "find_tools",
      "show_message",
      "keep_working",
      "show_page",
      "check_page",
      "show_proof",
    ]);
    const notification = vi.fn();
    client.setNotificationHandler(ToolListChangedNotificationSchema, notification);
    const changed = dynamic.listChanged();
    expect(await client.callTool(search)).toEqual(await (await dynamic.client()).callTool(search));
    await changed;
    expect(notification).not.toHaveBeenCalled();
    expect(await dynamic.names()).toContain("test_lookup");
    expect(await client.listTools()).toEqual(first);
    expect(await (await second.client()).listTools()).toEqual(first);
    await expect(client.callTool({ name: "ask_for_secret" })).rejects.toThrow("Unknown tool");
    expect(await once.call("test_lookup", {})).toMatchObject({ text: lookupResult });
    expect(await once.call("test_lookup", { key: 42 })).toMatchObject({
      isError: true,
      text: expect.stringContaining("key"),
    });
    expect(await once.call("test_turn_wait", {})).toMatchObject({
      isError: true,
      text: needsTurnText,
    });
    sessions.turnRunning.mockReturnValue(true);
    expect(await once.call("pull_request_watch", { on: true })).toMatchObject({
      isError: true,
      text: expect.stringContaining("denied"),
    });
    expect(sessions.askForApproval).toHaveBeenCalledWith(
      "once",
      expect.objectContaining({ kind: "approval" }),
      expect.any(AbortSignal),
    );
    expect(change).not.toHaveBeenCalled();
    expect(await once.call("test_large", {})).toMatchObject({ isError: true, text: tooLargeText });
    await once.call("keep_working", { minutes: 1, reason: "check" });
    expect(setHold).toHaveBeenCalledWith("once", expect.objectContaining({ reason: "check" }));
    await once.call("keep_working", { minutes: 0, reason: "check" });
    expect(setHold).toHaveBeenLastCalledWith("once", undefined);
    revoke();
    await expect(client.callTool({ name: "test_lookup" })).rejects.toThrow();
    expect(await dynamic.call("test_lookup", {})).toMatchObject({ text: lookupResult });
  } finally {
    await Promise.all([once, second, dynamic].map(async (tools) => (await tools.client()).close()));
    await endpoint.stop();
  }
});

test("a full listing fits at the byte limit and one more tool refuses only a list-once grant", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
  const entry = testOnlyTools[0]!;
  const entries = Array.from({ length: 256 }, (_, i) => ({
    ...entry,
    name: "tool_" + i,
    description: "🐋".repeat(100),
  }));
  const find = catalogueOf(entries).listing("find_tools")!;
  const full = () => ({
    tools: [{ ...find, description: searchOnlyDescription }, ...entries.map(listed)],
  });
  const room = maxBodyBytes - encodedBytes(full());
  for (const tool of entries) tool.description += "x".repeat(Math.floor(room / entries.length));
  entries[0]!.description += "x".repeat(room % entries.length);
  expect(encodedBytes(full())).toBe(maxBodyBytes);
  const { optionsForTools } = setup();
  const serve = () =>
    endpoint.serve({
      ...optionsForTools,
      catalogue: catalogueOf(entries),
    });
  try {
    const exact = serve().grant("exact");
    expect(() => exact.tools.listToolsOnce!()).not.toThrow();
    const exactClient = await new FakeTools(exact.tools).client();
    try {
      expect(await exactClient.listTools()).toEqual(full());
    } finally {
      await exactClient.close();
      exact.revoke();
    }
    entries.push(entry);
    const server = serve();
    const dynamic = new FakeTools(server.grant("dynamic").tools);
    const client = await dynamic.client();
    const over = server.grant("over");
    expect(() => over.tools.listToolsOnce!()).toThrow(/full tool list.*262144/);
    expect(endpoint.containsToken(over.tools.token)).toBe(false);
    try {
      expect(await dynamic.names()).toEqual(["find_tools"]);
      expect(await dynamic.call("find_tools", { query: "tool_0" })).toMatchObject({
        isError: false,
      });
      expect(await dynamic.names()).toContain("tool_0");
      expect(await dynamic.call("tool_0")).toMatchObject({ text: lookupResult });
    } finally {
      await client.close();
    }
  } finally {
    await endpoint.stop();
  }
});

test("a picture has the type that its tool gives, and is a JPEG when the tool gives none", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log: () => {} });
  const picturing = (name: string, pictureType?: "image/webp") =>
    defineTool({
      name,
      title: "Picture",
      description: "Gives a picture.",
      area: "tests",
      input: z.strictObject({}),
      core: true,
      askFirst: false,
      needsTurn: false,
      run: () => ({ text: "Here", picture: "AAAA", ...(pictureType && { pictureType }) }),
    });
  const server = endpoint.serve({
    catalogue: catalogueOf([picturing("plain"), picturing("typed", "image/webp")]),
    clock: new TestClock(),
    sessions: () => ({}) as ToolSessions,
  });
  const client = await new FakeTools(server.grant("one").tools).client();
  try {
    for (const [name, mimeType] of [
      ["plain", "image/jpeg"],
      ["typed", "image/webp"],
    ] as const)
      expect((await client.callTool({ name })).content).toEqual([
        { type: "text", text: "Here" },
        { type: "image", data: "AAAA", mimeType },
      ]);
  } finally {
    await client.close();
    await endpoint.stop();
  }
});
