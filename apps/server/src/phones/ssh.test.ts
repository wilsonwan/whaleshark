import { createServer, type Server } from "node:net";
import { afterEach, expect, test } from "vite-plus/test";
import { bareHost, greeting, keyCheck, rootListeners, systemSsh } from "./ssh.ts";

const servers: Server[] = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

async function listen(...said: string[]): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => {});
    for (const text of said) socket.write(text);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as { port: number }).port;
}

const { signal } = new AbortController();

test("reads the sockets that root listens on", () => {
  const table = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid
   0: 00000000:0016 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1
   1: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 2
   2: 0501A8C0:08AE 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 3
   3: 0501A8C0:0016 0601A8C0:D431 01 00000000:00000000 00:00000000 00000000     0        0 4
   4: 00000000000000000000000000000000:0016 00000000000000000000000000000000:0000 0A 0:0 0:0 0 0 0 5
   5: 000000FD000000000000000002000000:0017 00000000000000000000000000000000:0000 0A 0:0 0:0 0 0 0 6
`;
  expect(rootListeners(table)).toEqual([
    { host: "127.0.0.1", port: 22 },
    { host: "192.168.1.5", port: 2222 },
    { host: "127.0.0.1", port: 22 },
    { host: "fd00:0000:0000:0000:0000:0000:0000:0002", port: 23 },
  ]);
});

test("tells an SSH server from everything else that answers", async () => {
  const at = async (...said: string[]) =>
    greeting({ host: "127.0.0.1", port: await listen(...said) }, signal);
  expect(await at("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3\r\n")).toBe("OpenSSH_9.6p1 Ubuntu-3");
  expect(await at("HTTP/1.1 400 Bad Request\r\n\r\n")).toBeUndefined();
  expect(await at("SSH-2.0-" + "x".repeat(2000))).toBeUndefined();
  expect(await at()).toBeUndefined();
  const port = await listen("Not allowed at this time\r\n");
  expect(await systemSsh.find(port, signal)).toBe("blocked");
});

test.each([
  ["debug1: Server accepts key: /x ED25519 SHA256:abc\n", "accepted"],
  ["debug1: Authentications that can continue: publickey,password\n", "refused"],
  ["debug1: Authentications that can continue: password,keyboard-interactive\n", "no-keys"],
  ["ssh: connect to host 127.0.0.1 port 22: Connection refused\n", "unknown"],
  ["debug1: kex_exchange_identification: banner line 0: Not allowed at this time\n", "blocked"],
])("reads from ssh -v whether a key is taken: %s", (output, expected) => {
  expect(keyCheck(output)).toBe(expected);
});

test("gives the end of a key in the time that the SSH server's version reads", async () => {
  const server = { host: "127.0.0.1", port: 22 };
  const time = Date.UTC(2030, 0, 2, 3, 4, 5);
  const local = new Date(time);
  const two = (value: number) => String(value).padStart(2, "0");
  for (const software of ["OpenSSH_9.1", "OpenSSH_9.8p1", "OpenSSH_10.0"])
    expect(await systemSsh.expiry({ ...server, software }, time)).toBe("20300102030405Z");
  if (process.env.TZ !== undefined) return;
  for (const software of ["OpenSSH_8.2p1", "OpenSSH_9.0"])
    expect(await systemSsh.expiry({ ...server, software }, time)).toBe(
      `${local.getFullYear()}${two(local.getMonth() + 1)}${two(local.getDate())}${two(local.getHours())}${two(local.getMinutes())}05`,
    );
});

test("takes the brackets off an IPv6 address and leaves other hosts", () => {
  expect(bareHost("[fd00::1]")).toBe("fd00::1");
  expect(bareHost("fd00::1")).toBe("fd00::1");
  expect(bareHost("studio")).toBe("studio");
  expect(bareHost("[studio]")).toBe("[studio]");
});
