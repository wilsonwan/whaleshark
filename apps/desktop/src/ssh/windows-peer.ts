import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { Duplex } from "node:stream";
import ssh2 from "ssh2";

function hostKey() {
  for (;;) {
    const pair = ssh2.utils.generateKeyPairSync("ed25519");
    if (!(ssh2.utils.parseKey(pair.private) instanceof Error)) return pair;
  }
}

const counters = process.env.TEST_FORWARD_COUNTS;
const forward = counters ? await import("./windows-forward-peer.ts") : undefined;
const pair = hostKey();
writeFileSync(process.env.TEST_KNOWN_HOSTS!, "127.0.0.1 " + pair.public + "\n");
const server = new ssh2.Server({ hostKeys: [pair.private] }, (client) => {
  client.on("error", () => process.exit(1));
  client.on("authentication", (auth) => {
    if (
      auth.method === "password" &&
      auth.username === "tester" &&
      createHash("sha256").update(auth.password).digest("hex") === process.env.TEST_DIGEST
    ) {
      if (counters) appendFileSync(counters, "A");
      auth.accept();
    } else auth.reject(["password"]);
  });
  client.on("tcpip", (_accept, reject) => {
    if (counters) appendFileSync(counters, "F");
    reject();
  });
  client.on("request", (_accept, reject, name) => {
    if (counters && name === "tcpip-forward") appendFileSync(counters, "F");
    reject?.();
  });
  client.on("session", (accept) => {
    accept().on("exec", (acceptExec, _reject, info) => {
      if (counters && forward) {
        if (createHash("sha256").update(info.command).digest("hex") !== process.env.TEST_ATTACH)
          return _reject();
        appendFileSync(counters, "E");
        const ports = process.env.TEST_PORTS!.split(",").map(Number);
        forward.attach(acceptExec(), ports, () => process.exit(0));
        return;
      }
      const channel = acceptExec();
      channel.write(info.command + "\n");
      channel.on("data", (chunk: Buffer) => channel.write(chunk));
      channel.on("end", () => {
        channel.exit(0);
        channel.end();
      });
    });
  });
});
const transport = new Duplex({
  read() {
    process.stdin.resume();
  },
  write(bytes: Buffer, _encoding, done) {
    process.stdout.write(bytes, done);
  },
});
process.stdin.on("data", (chunk) => {
  if (!transport.push(chunk)) process.stdin.pause();
});
process.stdin.on("end", () => transport.push(null));
server.injectSocket(transport as Socket);
