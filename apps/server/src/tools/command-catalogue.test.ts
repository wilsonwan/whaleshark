import { expect, test } from "vite-plus/test";
import type { Command } from "../mcp/command.ts";
import { CommandCatalogues, negotiation, ToolDiscovery } from "./command-catalogue.ts";
import { LinkBuffers, maxMessages, maxPayload, RelayBudget } from "./relay-buffers.ts";

const command: Command = {
  kind: "command",
  command: "watch",
  args: ["private-argument"],
  env: {},
  secretEnv: ["TOKEN"],
};
const env = { TOKEN: "private-value" };
const request = (id: string) =>
  JSON.stringify({ id, method: "initialize", params: { capabilities: {} } });
const reply = JSON.stringify({
  id: "old-request",
  result: {
    protocolVersion: "2025-11-25",
    serverInfo: { name: "watch", version: "1" },
    instructions: "Read a file.",
    capabilities: { tools: {} },
    _meta: { session: "old-session" },
  },
});

test("compatible discovery has one generation and excludes credentials, child state and request ids", () => {
  const cache = new CommandCatalogues();
  const first = cache.key("id", command, "/a", env, "agent", request("old-request"));
  const second = cache.key("id", command, "/a", env, "agent", request("new-request"));
  const initialize = negotiation(reply);
  const limit = "12345678901234567890.123";
  const schema = '{"type":"object","properties":{"count":{"maximum":' + limit + "}}}";
  const page = '[{"name":"read","inputSchema":' + schema + "}]";
  const buffers = new LinkBuffers(new RelayBudget(), () => {
    throw new Error("Unexpected buffer overflow");
  });
  const discovery = new ToolDiscovery();
  expect(
    discovery.append('{"result":{"tools":' + page + ',"nextCursor":"old-cursor"}}', buffers),
  ).toBe(true);
  expect(discovery.append('{"result":{"tools":[]}}', buffers)).toBe(true);
  discovery.release();
  const saved = cache.save(first, 0, initialize, discovery.pages);
  expect(saved?.pages).toEqual([page, "[]"]);
  expect(cache.save(second, 1, initialize, discovery.pages)).toBe(saved);
  expect(cache.get(second)).toBe(saved);
  expect(JSON.stringify([first, second, saved])).not.toMatch(/private-|old-|new-request/);
  const changed = cache.key("id", { ...command, args: [] }, "/a", env, "agent", request("first"));
  expect(cache.get(changed)).toBeUndefined();
  expect(cache.save(first, 3, initialize, discovery.pages)).toBeUndefined();
  cache.clear();
  expect(cache.save(changed, 4, initialize, discovery.pages)).toBeUndefined();
});

test("environment order does not affect catalogue reuse, but a changed value does", () => {
  const cache = new CommandCatalogues();
  const key = (variables: Command["env"], language = "C") =>
    cache.key(
      "id",
      { ...command, env: variables },
      "/a",
      { ...variables, ...env, LANG: language },
      "agent",
      request("first"),
    );
  const first = { ZONE: "west", MODE: "watch" };
  const reordered = { MODE: "watch", ZONE: "west" };
  const saved = cache.save(key(first), 0, negotiation(reply), ["[]"]);
  expect(saved).toBeDefined();
  expect(cache.get(key(reordered))).toBe(saved);
  expect(cache.get(key(reordered, "C.UTF-8"))).toBeUndefined();
  expect(cache.get(key({ ...first, MODE: "once" }))).toBeUndefined();
  expect(cache.get(key(first))).toBeUndefined();
});

test("the catalogue evicts older contexts by entry count and by total bytes", () => {
  const cache = new CommandCatalogues();
  const key = (i: number) => cache.key("id", command, "/" + i, env, "agent", request("a"));
  const initialize = negotiation(reply);
  for (let i = 0; i < 129; i++) cache.save(key(i), 0, initialize, ["[]"]);
  expect(cache.get(key(0))).toBeUndefined();
  expect(cache.get(key(1))).toBeDefined();
  const large = '["' + "x".repeat(maxPayload - 1024) + '"]';
  for (let i = 0; i < 5; i++) cache.save(key(i), 1, initialize, [large]);
  expect(cache.get(key(0))).toBeUndefined();
  expect(cache.get(key(1))).toBeDefined();
  expect(cache.get(key(4))).toBeDefined();
  expect(cache.save(key(5), 1, initialize, [large, large])).toBeUndefined();
  expect(cache.save(key(6), 1, initialize, [])).toBeUndefined();
  cache.invalidate("id");
  expect(cache.has("id")).toBe(false);
});

test("page limits and duplicate names stop discovery and release the relay budget", () => {
  const budget = new RelayBudget(maxPayload);
  const buffers = new LinkBuffers(budget, () => {
    throw new Error("Unexpected buffer overflow");
  });
  const one = '{"result":{"tools":[{"name":"same"}]}}';
  const tools = new ToolDiscovery();
  expect(tools.append(one, buffers)).toBe(true);
  expect(tools.append(one, buffers)).toBe(false);
  tools.release();
  const pages = new ToolDiscovery();
  for (let i = 0; i < maxMessages; i++)
    expect(
      pages.append(JSON.stringify({ result: { tools: [], nextCursor: String(i) } }), buffers),
    ).toBe(true);
  expect(pages.append(one, buffers)).toBe(false);
  expect(budget.take(maxPayload)).toBe(false);
  pages.release();
  expect(budget.take(maxPayload)).toBe(true);
});
