import type { Session } from "electron";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { connect, createServer, isIP, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { websiteAddress } from "@whaleshark/protocol";

const listeners = new Set<number>();
export const websitePort = (port: number) => listeners.has(port);

const resolveAll = (host: string) => lookup(host, { all: true });

export async function publicDestination(host: string, resolve = resolveAll) {
  const addresses = isIP(host) ? [{ address: host }] : await resolve(host);
  const own = new Set(
    Object.values(networkInterfaces()).flatMap(
      (entries) => entries?.map((entry) => entry.address) ?? [],
    ),
  );
  for (const { address } of addresses) {
    const family = isIP(address);
    if (
      !family ||
      own.has(address) ||
      !websiteAddress(`https://${family === 6 ? "[" + address + "]" : address}/`)
    )
      return;
  }
  return (addresses.find(({ address }) => isIP(address) === 4) ?? addresses[0])?.address;
}

// Chromium passes the hostname to a SOCKS5 proxy. Dial the checked IP directly so a second
// resolution cannot move the connection onto a local network.
function accept(
  socket: Socket,
  live: () => boolean,
  problem: (host: string, port: number, reason: "blocked" | "refused") => void,
) {
  let greeting = true;
  let bytes = Buffer.alloc(0);
  socket.setTimeout(30000, () => socket.destroy());
  socket.on("error", () => socket.destroy());
  socket.on("data", receive);
  function receive(chunk: Buffer) {
    bytes = Buffer.concat([bytes, chunk]);
    if (!live() || bytes.length > 520 || bytes[0] !== 5) return void socket.destroy();
    if (greeting) {
      if (bytes.length < 2 || bytes.length < 2 + bytes[1]!) return;
      if (!bytes.subarray(2, 2 + bytes[1]!).includes(0)) return void socket.destroy();
      bytes = bytes.subarray(2 + bytes[1]!);
      greeting = false;
      socket.write(Buffer.from([5, 0]));
    }
    if (bytes.length < 5) return;
    const type = bytes[3];
    const end = type === 1 ? 8 : type === 4 ? 20 : type === 3 ? 5 + bytes[4]! : 0;
    if (bytes[0] !== 5 || bytes[1] !== 1 || bytes[2] !== 0 || !end || bytes.length > end + 2)
      return void socket.destroy();
    if (bytes.length < end + 2) return;
    const raw =
      type === 1
        ? bytes.subarray(4, end).join(".")
        : type === 4
          ? Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(4 + i * 2).toString(16)).join(
              ":",
            )
          : bytes.toString("utf8", 5, end);
    const host = isIP(raw) === 6 ? URL.parse("https://[" + raw + "]/")?.hostname.slice(1, -1) : raw;
    const port = bytes.readUInt16BE(end);
    socket.pause();
    socket.off("data", receive);
    if (
      !port ||
      !host ||
      (!isIP(host) && (!/^[a-z0-9_.-]+$/i.test(host) || !websiteAddress("https://" + host)))
    )
      return void socket.destroy();
    void publicDestination(host)
      .then((address) => {
        if (!address) problem(host, port, "blocked");
        if (!address || socket.destroyed || !live()) return void socket.destroy();
        const upstream = connect({ host: address, port });
        socket.once("close", () => upstream.destroy());
        upstream.once("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "ECONNREFUSED") problem(host, port, "refused");
          socket.destroy();
        });
        upstream.once("close", () => socket.destroy());
        upstream.once("connect", () => {
          if (!live() || socket.destroyed) return void upstream.destroy();
          socket.setTimeout(0);
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          socket.pipe(upstream).pipe(socket);
        });
      })
      .catch(() => socket.destroy());
  }
}

export async function websiteNetwork(
  partition: Session,
  live: () => boolean,
  problem: (host: string, port: number, reason: "blocked" | "refused") => void,
) {
  if (partition.getPreloadScripts().length) throw Error("Browser unavailable");
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    accept(socket, live, problem);
  });
  server.maxConnections = 256;
  function close() {
    const bound = server.address();
    if (bound && typeof bound !== "string") listeners.delete(bound.port);
    server.close();
    for (const socket of sockets) socket.destroy();
  }
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const bound = server.address();
    if (!bound || typeof bound === "string") throw Error("Browser unavailable");
    listeners.add(bound.port);
    const proxy = "127.0.0.1:" + bound.port;
    await partition.setProxy({
      mode: "fixed_servers",
      proxyRules: "socks5://" + proxy,
      proxyBypassRules: "<-loopback>",
    });
    await partition.forceReloadProxyConfig();
    for (const address of ["https://example.test/", "http://127.0.0.1/", "ws://[::1]/"]) {
      if ((await partition.resolveProxy(address)) !== "SOCKS5 " + proxy)
        throw Error("Browser unavailable");
    }
    return close;
  } catch (error) {
    close();
    throw error;
  }
}
