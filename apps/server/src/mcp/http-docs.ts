import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";

export const version = "2025-11-25";
export const initialized = {
  protocolVersion: version,
  capabilities: { tools: {} },
  serverInfo: { name: "docs", version: "1" },
  extension: { extra: true },
};
export const listing = {
  tools: [
    {
      name: "show_message",
      description: "<b>untrusted 🐋</b>",
      inputSchema: { type: "object" },
      extra: true,
    },
  ],
};

export interface Received {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body?: { id?: number | string; method?: string };
}

function isRequest(value: unknown): value is NonNullable<Received["body"]> {
  return (
    !!value &&
    typeof value === "object" &&
    (!("id" in value) || typeof value.id === "string" || typeof value.id === "number") &&
    (!("method" in value) || typeof value.method === "string")
  );
}
export function reply(res: ServerResponse, id: unknown, result: unknown) {
  res
    .writeHead(200, { "Content-Type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
}
export function serveDocs({ body, method }: Received, res: ServerResponse): void {
  if (method !== "POST") return void res.writeHead(405).end();
  if (body?.id === undefined || body.method === undefined) return void res.writeHead(202).end();
  reply(
    res,
    body.id,
    body.method === "initialize"
      ? initialized
      : body.method === "tools/list"
        ? listing
        : { received: body },
  );
}

export async function httpDocs() {
  const received: Received[] = [];
  const docs = {
    received,
    handle: serveDocs,
    url: "",
    close: async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
  const server = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      const body: unknown = text ? JSON.parse(text) : undefined;
      if (body !== undefined && !isRequest(body)) throw new Error("Invalid request body");
      const call: Received = {
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body,
      };
      received.push(call);
      docs.handle(call, res);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  docs.url = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/docs?q=1#skip";
  return docs;
}
