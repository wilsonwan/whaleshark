import { Writable } from "node:stream";
import { expect, test, vi } from "vite-plus/test";
import { GivenSecrets } from "../given-secrets.ts";
import { parseExactly } from "../hub/exact-json.ts";
import { McpSession } from "../hub/mcp-session.ts";
import { TestClock } from "../test-sessions.ts";
import { maxPayload, RelayBudget } from "../tools/relay-buffers.ts";
import { RelayLink } from "../tools/relay-link.ts";
import { McpApps } from "./apps.ts";

function relay(apps: McpApps) {
  return new RelayLink({
    clock: new TestClock(),
    budget: new RelayBudget(),
    name: "notes",
    secrets: new GivenSecrets(),
    ended: () => {},
    refused: () => {},
    apps,
  });
}

test("an app expires if its relay closes before or during its first load", async () => {
  const apps = new McpApps();
  const link = relay(apps);
  const tools = [{ name: "show", _meta: { ui: { resourceUri: "ui://notes/show" } } }];
  apps.list(link, { tools }, true);
  const capture = () => {
    const result = { content: [] };
    apps.capture(link, JSON.stringify({ params: { name: "show" } }))!(result);
    const app = apps.match("s", [link], "show", {}, result);
    expect(app).toBeTruthy();
    return { session: "s", app: app! };
  };
  const unopened = capture();
  const loading = apps.request(capture());
  link.close();
  expect.soft(await apps.request(unopened)).toEqual({ gone: true });
  expect.soft(await loading).toEqual({ gone: true });
});

test("a managed app uses only its own listed tools and keeps its first view", async () => {
  const apps = new McpApps();
  const link = relay(apps);
  const uri = "ui://notes/show";
  const tool = { inputSchema: { type: "object" } };
  const result = {
    content: [{ type: "text", text: "Blue" }],
    structuredContent: { colour: "blue" },
  };
  const calls: string[] = [];
  const added: string[] = [];
  let readOnly = true;
  let changeDuringList = false;
  let answerText: string | undefined;
  let mimeType = "text/html";
  let html = "<p>Blue</p>";
  const pipe = new Writable({
    write(chunk: Buffer, _encoding, done) {
      const { id, method, params } = JSON.parse(chunk.toString());
      if (id !== undefined) {
        const answer =
          method === "initialize"
            ? {
                protocolVersion: params.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "notes", version: "1" },
              }
            : method === "tools/list"
              ? {
                  tools: [
                    ...added.map((name) => ({
                      ...tool,
                      name,
                      annotations: { readOnlyHint: name === "recent" },
                    })),
                    { ...tool, name: "show", _meta: { ui: { resourceUri: uri } } },
                    {
                      ...tool,
                      name: "read",
                      annotations: { readOnlyHint: readOnly },
                      _meta: { ui: { visibility: ["app"] } },
                    },
                    { ...tool, name: "ordinary", _meta: { ui: "legacy" } },
                    {
                      name: "save",
                      inputSchema: parseExactly(
                        '{"type":"object","properties":{"n":{"maximum":9007199254740993}}}',
                      ),
                    },
                    { ...tool, name: "private", _meta: { ui: { visibility: ["model"] } } },
                  ],
                }
              : method === "resources/read"
                ? {
                    contents: [
                      {
                        uri: params.uri,
                        mimeType,
                        text: html,
                      },
                    ],
                  }
                : answerText === undefined
                  ? result
                  : { content: [{ type: "text", text: answerText }] };
        if (method === "tools/list" && changeDuringList) {
          changeDuringList = false;
          readOnly = false;
          link.read(
            Buffer.from(
              JSON.stringify({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }) + "\n",
            ),
          );
        }
        if (method === "tools/call") calls.push(params.name);
        queueMicrotask(() =>
          link.read(Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, result: answer }) + "\n")),
        );
      }
      done();
    },
  });
  try {
    link.attach(pipe, []);
    const session = new McpSession(link);
    const signal = AbortSignal.timeout(3000);
    const list = await session.tools(signal, 10000);
    expect.soft(JSON.stringify(list)).toContain('"ordinary"');
    expect.soft(JSON.stringify(list)).toContain("9007199254740993");
    expect(JSON.stringify(list)).not.toContain('"read"');
    await session.call("show", { id: 1 }, signal, async () => {});
    await session.call("show", { id: 1 }, signal, async () => {});
    expect(apps.match("s", [link], "show", { id: 1 }, result)).toBeUndefined();
    await session.call("show", { id: 1 }, signal, async () => {});
    expect(apps.match("s", [link], "show", { id: 1 }, result)).toBeUndefined();
    expect(apps.match("s", [link], "show", { id: 1 }, result)).toBeUndefined();
    await session.call("show", { id: 1 }, signal, async () => {});
    const app = apps.match("s", [link], "show", { id: 1 }, result)!;
    expect(app).toBeTruthy();
    const params = { session: "s", app };
    expect.soft(await new McpApps().request(params)).toEqual({ gone: true });
    expect(await apps.request({ ...params, session: "other" })).toEqual({});
    expect(await apps.request(params)).toEqual({});
    mimeType = "text/html;profile=mcp-app";
    html = "a".repeat(512 * 1024 + 1);
    expect(await apps.request(params)).toEqual({});
    html = "<p>Blue</p>";
    expect(await apps.request(params)).toMatchObject({
      html: "<p>Blue</p>",
      input: { id: 1 },
      result,
    });
    const call = (name: string, approval?: string) =>
      apps.request({ ...params, call: { name, arguments: {}, approval } });
    const ask = async (name: string) => {
      const { confirm } = await call(name);
      expect(confirm).toBeTruthy();
      return confirm!;
    };
    expect(await call("read")).toEqual({ result });
    const approval = await ask("save");
    expect(
      await apps.request({
        ...params,
        call: { name: "save", arguments: { id: 2 }, approval: await ask("save") },
      }),
    ).toEqual({});
    const timeout = vi.spyOn(AbortSignal, "timeout");
    expect(await call("save", approval)).toEqual({ result });
    expect(await call("save", approval)).toEqual({});
    expect(timeout).not.toHaveBeenCalledWith(10000);
    timeout.mockRestore();
    expect(await call("private")).toEqual({});
    expect(await call("elsewhere.read")).toEqual({});
    expect(calls).toEqual(["show", "show", "show", "show", "read", "save"]);
    const input = { id: 2 };
    await session.call("show", input, signal, async () => {});
    link.read(Buffer.from('{"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n'));
    await session.call("show", input, signal, async () => {});
    expect.soft(apps.match("s", [link], "show", input, result)).toBeUndefined();
    expect.soft(apps.match("s", [link], "show", input, result)).toBeUndefined();
    added.push("recent");
    expect.soft(await call("recent")).toEqual({ result });
    added.push("export");
    await ask("export");
    changeDuringList = true;
    const stale = await session.tools(signal, 10000);
    expect.soft(JSON.stringify(stale)).not.toContain('"read"');
    await ask("read");
    expect.soft(calls.filter((name) => name === "read")).toHaveLength(1);
    const document = { text: "d".repeat(80 * 1024) };
    await session.call("show", document, signal, async () => {});
    const documentApp = apps.match("s", [link], "show", document, result)!;
    expect(documentApp).toBeTruthy();
    expect((await apps.request({ session: "s", app: documentApp })).input).toEqual(document);
    answerText = "a".repeat(600 * 1024);
    await session.call("show", {}, signal, async () => {});
    const large = apps.match(
      "s",
      [link],
      "show",
      {},
      { content: [{ type: "text", text: answerText }] },
    );
    expect(large).toBeTruthy();
    expect((await apps.request({ session: "s", app: large! })).result?.content).toEqual([
      { type: "text", text: answerText },
    ]);
    const saved = await call("save", await ask("save"));
    expect(saved.result?.content).toEqual([{ type: "text", text: answerText }]);
    answerText = "a".repeat(maxPayload);
    expect(await call("save", await ask("save"))).toMatchObject({
      result: {
        isError: true,
        content: [{ type: "text", text: expect.stringContaining("too large") }],
      },
    });
    link.close();
    expect(await apps.request(params)).toMatchObject({ html: "<p>Blue</p>" });
    expect(await call("read")).toEqual({});
  } finally {
    link.close();
    pipe.destroy();
  }
});
