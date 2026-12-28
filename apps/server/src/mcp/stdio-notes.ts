import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { flushCompileCache } from "node:module";

// Node saves its compile cache only when a program ends by itself, and most of these are killed.
flushCompileCache();

const send = (fields: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...fields }) + "\n");
const tool = {
  name: "Notes.lookup-1",
  description: "<b>untrusted</b>",
  inputSchema: { type: "object" },
  extension: { display: true },
};
if (process.argv.includes("stuck")) {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 60000);
}
let pendingAsk: string | number | undefined;
let ready = false;
const uri = "ui://notes/view";
let initializing: { id: unknown; version: unknown } | undefined;
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as {
    id?: string | number;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
  };
  const { id, method, params } = message;
  if (method === "initialize" && process.env.PING) {
    initializing = { id, version: params?.protocolVersion };
    send({ id: "startup", method: "ping" });
    continue;
  }
  if (initializing && (id !== "startup" || JSON.stringify(message.result) !== "{}"))
    process.exit(2);
  if (method === "initialize" || initializing) {
    if (process.env.INIT_ERROR) {
      send({ id, error: { code: -32001, message: process.env.INIT_ERROR } });
      continue;
    }
    if (process.env.KEY && !process.stderr.write(process.env.KEY.repeat(8192)))
      await once(process.stderr, "drain");
    send({
      id: initializing?.id ?? id,
      result: {
        protocolVersion: initializing?.version ?? params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "notes", version: "1" },
        extra: "unchanged",
      },
    });
    initializing = undefined;
  } else if (method === "notifications/initialized") ready = true;
  else if (!ready) process.exit(2);
  else if (method === "tools/list") {
    const description = process.env.DESCRIPTION ?? tool.description;
    const meta = process.env.APP ? { _meta: { ui: { resourceUri: uri } } } : {};
    send({ id, result: { tools: [{ ...tool, description, ...meta }] } });
  } else if (method === "resources/read") {
    send({
      id,
      result: { contents: [{ uri, text: "<p>Note</p>", mimeType: "text/html;profile=mcp-app" }] },
    });
  } else if (method === "tools/call")
    send({ id, result: { content: [{ type: "text", text: "one note" }], received: message } });
  else if (method === "inspect")
    send({
      id,
      result: {
        folder: process.cwd(),
        pid: process.pid,
        keys: Object.keys(process.env),
        literal: process.argv[2] === "$KEY; echo literal",
        overlay: process.env.MODE === "configured-mode",
        digest: createHash("sha256")
          .update(process.env.KEY ?? "")
          .digest("hex"),
      },
    });
  else if (method === "size") {
    const empty = JSON.stringify({ jsonrpc: "2.0", id, result: { text: "" } });
    const bytes =
      Number(params?.size) - Buffer.byteLength("event: message\ndata: " + empty + "\n\n");
    send({ id, result: { text: "a".repeat(bytes) } });
  } else if (method === "setting")
    send({ id, result: { content: [{ type: "text", text: process.env.PRIVATE }] } });
  else if (method === "argument")
    send({ id, result: { content: [{ type: "text", text: process.argv[2] }] } });
  else if (method === "session") send({ id, result: { text: "session-private" } });
  else if (method === "echo") send({ id, result: { received: message } });
  else if (method === "ask") {
    send({ method: "notifications/info", params: { n: 2 } });
    pendingAsk = id;
  } else if (method === "notifications/continue" && pendingAsk !== undefined) {
    send({ id: pendingAsk, method: "roots/list", params: { extra: true } });
    pendingAsk = undefined;
  } else if (!method && typeof id === "string" && id.length > 260000)
    send({ id: 16, result: { bytes: Buffer.byteLength(line) } });
  else if (!method) send({ id, result: { received: message } });
  else if (method === "notifications/custom")
    send({ method: "notifications/echo", params: { received: message } });
  else if (method === "wait")
    send({ method: "notifications/progress", params: { progressToken: id, progress: 1 } });
  else if (method === "many") {
    for (let n = 0; n < 16; n++) send({ id: n, method: "ping" });
    send({ id: params?.length ? "a".repeat(Number(params.length)) : 16, method: "ping" });
  } else if (method === "repeat") {
    send({ id: "again", method: "ping" });
    send({ id: "again", method: "ping" });
    send({ id, result: {} });
  } else if (method === "numeric") send({ id, result: { value: Number(process.env.KEY) } });
  else if (method === "split" || method === "session-split") {
    const value = method === "split" ? process.env.KEY! : "session-private";
    const half = Math.floor(value.length / 2);
    for (const part of [value.slice(0, half), value.slice(half)])
      send({
        method: "notifications/progress",
        params: { progressToken: id, progress: 1, message: part },
      });
    send({ id, result: {} });
  } else if (method === "reflect") {
    const escaped = Array.from(
      process.env.KEY!,
      (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
    ).join("");
    process.stdout.write(
      '{"jsonrpc":"2.0","id":' + JSON.stringify(id) + ',"result":{"' + escaped + '":1}}\n',
    );
  } else if (method === "overflow") process.stdout.write("x".repeat(4 * 1024 * 1024 + 1));
  else if (method === "bad") process.stdout.write(Buffer.from([255, 10]));
  else if (method === "descendant") {
    spawn(process.execPath, [import.meta.filename, "stuck"], {
      stdio: ["ignore", "inherit", "inherit"],
    });
    process.exit(0);
  } else if (method === "error")
    send({ id, error: { code: -32001, message: "fixed", data: { extra: true } } });
  else if (method !== "notifications/cancelled") send({ id, result: {} });
}
