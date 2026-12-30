import { appendFileSync, read, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";

async function* requests() {
  const buffer = Buffer.alloc(8192);
  const decoder = new TextDecoder();
  let pending = "";
  const input = promisify(read);
  for (;;) {
    const { bytesRead } = await input(0, buffer, 0, buffer.length, null);
    if (!bytesRead) return;
    const lines = (pending + decoder.decode(buffer.subarray(0, bytesRead), { stream: true })).split(
      "\n",
    );
    pending = lines.pop()!;
    yield* lines;
  }
}

const history = process.env.HISTORY!;
const nextCursor = "child-" + process.pid;
const mode = () => readFileSync(history + ".mode", "utf8");
const record = (event: string) => appendFileSync(history, event + " " + process.pid + "\n");
const send = (message: Record<string, unknown>) =>
  writeFileSync(1, JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const tool = (name: string) => ({
  name,
  description: mode() === "reflect" ? process.env.KEY : "Read a file",
  inputSchema: {
    type: "object",
    properties: { file: { type: "string" } },
    required: ["file"],
  },
  annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri: "ui://files/view" } },
});

record("start");
process.on("exit", () => record("exit"));
process.on("SIGTERM", () => process.exit(0));
let ready = false;
let held: string | number | undefined;
let listing: string | number | undefined;
for await (const line of requests()) {
  const { id, method, params, result } = JSON.parse(line) as {
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
    result?: { roots: { uri: string }[] };
  };
  const behavior = mode();
  if (method === "initialize") {
    record("initialize");
    if (behavior === "stall") continue;
    if (behavior === "exit") process.exit(1);
    if (behavior === "fail") {
      send({ id, error: { code: -32000, message: "Not ready" } });
      continue;
    }
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "files", version: "1" },
        instructions: "Choose a file.",
        _meta: { process: process.pid },
      },
    });
  } else if (method === "notifications/initialized") {
    ready = true;
    record("ready");
    if (behavior === "announce") send({ method: "notifications/tools/list_changed" });
  } else if (!ready) {
    process.exit(2);
  } else if (id === "roots" && result) {
    const read = { ...tool("read"), description: result.roots[0]!.uri };
    send({ id: listing, result: { tools: [read], nextCursor } });
    listing = undefined;
  } else if (method === "tools/list") {
    if (params?.cursor === undefined) {
      record("first");
      if (behavior === "pause-list" || behavior === "roots") {
        listing = id;
        if (behavior === "roots") send({ id: "roots", method: "roots/list" });
        continue;
      }
      const name = behavior === "changed" ? "recent" : "read";
      send({ id, result: { tools: [tool(name)], nextCursor } });
    } else if (params.cursor === nextCursor) {
      record("second");
      if (behavior === "pause-second") {
        listing = id;
        continue;
      }
      if (behavior === "broken") send({ id, error: { code: -32000, message: "Unavailable" } });
      else if (behavior === "cycle") send({ id, result: { tools: [], nextCursor } });
      else send({ id, result: { tools: [tool("search")] } });
    } else process.exit(3);
  } else if (method === "size") {
    send({ id, result: { text: "x".repeat(Number(params?.length)) } });
  } else if (method === "tools/call") {
    record("call");
    if (behavior === "drop") process.exit(1);
    if (behavior === "hold") {
      held = id;
      send({ method: "notifications/progress", params: { progressToken: id, progress: 1 } });
      continue;
    }
    if (behavior === "changed") send({ method: "notifications/tools/list_changed" });
    if (listing !== undefined) {
      send({ id: listing, result: { tools: [tool("read")] } });
      listing = undefined;
    }
    send({ id, result: { content: [{ type: "text", text: "Found" }], pid: process.pid } });
  } else if (method === "notifications/release" && held !== undefined) {
    send({ id: held, result: { content: [{ type: "text", text: "Released" }] } });
    held = undefined;
  } else if (method === "resources/read") {
    record("read");
    send({
      id,
      result: {
        contents: [{ uri: params?.uri, text: "View", mimeType: "text/html;profile=mcp-app" }],
      },
    });
  } else if (id !== undefined) {
    send({ id, result: { folder: process.cwd(), mode: process.env.MODE, pid: process.pid } });
  }
}
