import { methods } from "@whaleshark/protocol";
import { createServer, type Socket } from "node:net";

const path = "/mcp/callback";
const message = "You can close this tab and return to Whaleshark.";
const maxBytes = 8192;

type Expected = { host: string; state: string; issuer: string; issuerExpected: boolean };
type Return = { state: string; code?: string; issuerMissing?: true };

function parse(request: string, expected: Expected): Return | undefined {
  const [line, ...headers] = request.slice(0, -4).split("\r\n");
  const target = /^GET ([!-~]+) HTTP\/1\.[01]$/.exec(line!)?.[1];
  if (!target?.startsWith(path + "?") || target.includes("#")) return;
  let host = false;
  let length = false;
  for (const header of headers) {
    const field = /^([!#$%&'*+.^_`|~A-Za-z0-9-]+):([\t -~]*)$/.exec(header);
    if (!field) return;
    const name = field[1]!.toLowerCase();
    const value = field[2]!.trim();
    if (name === "host") {
      if (host || value !== expected.host) return;
      host = true;
    }
    if (name === "transfer-encoding" || name === "expect") return;
    if (name === "content-length") {
      if (length || value !== "0") return;
      length = true;
    }
  }
  if (!host) return;
  const query = target.slice(path.length);
  try {
    decodeURIComponent(query);
  } catch {
    return;
  }
  const params = new URLSearchParams(query);
  if (new Set(params.keys()).size !== params.size) return;
  const state = params.get("state");
  if (state !== expected.state || (params.has("iss") && params.get("iss") !== expected.issuer))
    return;
  const code = params.get("code");
  const error = params.get("error");
  const valid =
    error === null
      ? !!code && methods["mcp.signInFinish"].params.shape.code.safeParse(code).success
      : code === null && /^[ -~]{1,100}$/.test(error);
  if (!valid) return;
  if (expected.issuerExpected && !params.has("iss")) return { state, issuerMissing: true };
  return code === null ? { state } : { state, code };
}

function respond(socket: Socket, accepted: boolean) {
  const body = accepted ? message : "";
  socket.end(
    [
      accepted ? "HTTP/1.1 200 OK" : "HTTP/1.1 404 Not Found",
      "Content-Type: text/plain; charset=utf-8",
      "Cache-Control: no-store",
      "Referrer-Policy: no-referrer",
      "Connection: close",
      "Content-Length: " + body.length,
      "",
      body,
    ].join("\r\n"),
  );
  socket.destroySoon();
}

interface Receiver {
  redirect: string;
  wait(state: string, issuer: string, issuerExpected: boolean): Promise<Return | undefined>;
}

export function listen(signal: AbortSignal): Promise<Receiver> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<Socket>();
    let expected: Expected | undefined;
    let complete: ((value?: Return) => void) | undefined;
    let closed = false;
    function close(value?: Return) {
      if (closed) return;
      closed = true;
      expected = undefined;
      signal.removeEventListener("abort", abort);
      server.close();
      for (const socket of sockets) socket.destroy();
      complete?.(value);
      complete = undefined;
      reject(new Error());
    }
    const abort = () => close();
    const server = createServer((socket) => {
      if (closed || sockets.size >= 4) return socket.destroy();
      sockets.add(socket);
      const timer = setTimeout(() => socket.destroy(), 10_000);
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        clearTimeout(timer);
        sockets.delete(socket);
      });
      let request = "";
      socket.on("data", (chunk: Buffer) => {
        const oversized = request.length + chunk.length > maxBytes;
        if (!oversized) request += chunk.toString("latin1");
        const end = request.indexOf("\r\n\r\n");
        if (!oversized && end < 0 && request.length < maxBytes) return;
        socket.pause();
        const value =
          !oversized && end >= 0 && end + 4 === request.length && expected
            ? parse(request, expected)
            : undefined;
        request = "";
        respond(socket, !!value);
        if (value) {
          sockets.delete(socket);
          close(value);
        }
      });
    });
    server.on("error", abort);
    signal.addEventListener("abort", abort, { once: true });
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      if (closed) return server.close();
      const address = server.address();
      if (!address || typeof address === "string") return abort();
      const host = "127.0.0.1:" + address.port;
      resolve({
        redirect: "http://" + host + path,
        wait: (state, issuer, issuerExpected) =>
          new Promise((done) => {
            if (closed) return done(undefined);
            expected = { host, state, issuer, issuerExpected };
            complete = done;
          }),
      });
    });
  });
}
