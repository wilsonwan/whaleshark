import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { expect, test, vi } from "vite-plus/test";
import { connect, start, startSession, turn, useSessionServers } from "../test-session-server.ts";
import { answersOf, at } from "./test-guest.ts";
import { becomeHub, browser, closeBrowsersAfterEach } from "./test-guest-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();
closeBrowsersAfterEach();

/** Opens connections, asks and sends without a pause, until it is ended. */
const flood = `
const { connect } = require("node:net");
const { workerData } = require("node:worker_threads");
const { port, id } = workerData;
const body = JSON.stringify({ id, secret: "x".repeat(43) });
const ask = "POST /open HTTP/1.1\\r\\nHost: 127.0.0.1:" + port + "\\r\\nOrigin: http://127.0.0.1:" + port +
  "\\r\\nContent-Type: application/json\\r\\nContent-Length: " + body.length + "\\r\\n\\r\\n" + body;
const junk = Buffer.alloc(256 * 1024, "a");
let n = 0;
function one() {
  const localAddress = "127.2." + (n >> 6 & 255) + "." + (n >> 3 & 7);
  const socket = connect({ port, host: "127.0.0.1", localAddress });
  const kind = n++ % 3;
  socket.on("connect", () => {
    if (kind === 0) socket.write(ask.repeat(20));
    if (kind === 1) socket.write(junk);
  });
  socket.on("error", () => {});
  socket.on("close", () => setImmediate(one));
  socket.resume();
}
for (let i = 0; i < 200; i++) one();
`;

test("a flood of guests does not slow the server for the person", async () => {
  const server = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const { guest, id, secret } = browser(
    await client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  await guest.post("/open", { id, secret });
  const page = await guest.watch(id);
  const calm = await answersOf(client, 1500);
  const worker = new Worker(flood, { eval: true, workerData: { port: guest.port, id } });
  try {
    await sleep(500);
    const flooded = await answersOf(client, 5000);
    const shown = (times: number[]) =>
      `${at(times, 0.5).toFixed(1)} / ${at(times, 0.95).toFixed(1)}`;
    const said = `ms for half / 95% of the answers: ${shown(calm)} calm, ${shown(flooded)} flooded`;
    process.stdout.write(`${said}\n`);
    expect(at(flooded, 0.95), said).toBeLessThan(50);
    expect(await turn(client, session, "Fly the kite")).toBe("done");
    await page.has("Fly the kite");
  } finally {
    await worker.terminate();
  }
  expect(server.stderr()).not.toContain("guest program ended");
});
