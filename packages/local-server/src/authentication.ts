import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Socket } from "node:net";
import { errorCode, failure } from "./system.ts";

function proof(role: "client" | "server", token: string, client: Buffer, server: Buffer) {
  return createHmac("sha256", Buffer.from(token, "hex"))
    .update(role)
    .update(client)
    .update(server)
    .digest();
}

export function exchange(
  socket: Socket,
  role: "client" | "server",
  token: string | undefined,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    let connected = role === "server";
    const client = role === "client" && token ? randomBytes(32) : undefined;
    let expected: Buffer | undefined;
    const timer = Number.isFinite(timeoutMs)
      ? setTimeout(() => fail("ETIMEDOUT"), timeoutMs)
      : undefined;
    function clear() {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      socket
        .off("error", error)
        .off("close", closed)
        .off("end", closed)
        .off("connect", start)
        .off("readable", receive);
    }
    function fail(code: string) {
      clear();
      socket.destroy();
      reject(failure(code));
    }
    function cancel() {
      fail("ECANCELED");
    }
    function closed() {
      fail(connected ? "EACCES" : "ECONNREFUSED");
    }
    function error(reason: Error) {
      fail(connected ? "EACCES" : errorCode(reason));
    }
    function ready() {
      clear();
      resolve(socket);
    }
    function receive() {
      if (!token) return;
      if (client) {
        const reply = socket.read(64) as Buffer | null;
        if (!reply) return;
        const server = reply.subarray(0, 32);
        if (
          reply.length !== 64 ||
          !timingSafeEqual(reply.subarray(32), proof("server", token, client, server))
        )
          return fail("EACCES");
        socket.write(proof("client", token, client, server));
        return ready();
      }
      if (!expected) {
        const nonce = socket.read(32) as Buffer | null;
        if (!nonce) return;
        if (nonce.length !== 32) return fail("EACCES");
        const server = randomBytes(32);
        expected = proof("client", token, nonce, server);
        socket.write(Buffer.concat([server, proof("server", token, nonce, server)]));
      }
      const answer = socket.read(32) as Buffer | null;
      if (!answer) return;
      if (answer.length !== 32 || !timingSafeEqual(answer, expected)) return fail("EACCES");
      ready();
    }
    function start() {
      connected = true;
      if (!token) return ready();
      socket.on("readable", receive);
      if (client) socket.write(client);
    }
    socket.once("error", error).once("close", closed).once("end", closed);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    if (connected) start();
    else socket.once("connect", start);
  });
}
