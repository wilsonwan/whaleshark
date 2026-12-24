import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { guestNoticesFeature, type Result } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { readEvents } from "../record/test-reading.ts";
import {
  connect,
  dataDir,
  entityData,
  refusal,
  start,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForSession,
} from "../test-session-server.ts";
import type { ProtocolClient } from "../test-support.ts";
import { TestGuest } from "./test-guest.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();

const guests: TestGuest[] = [];
afterEach(() => {
  for (const guest of guests.splice(0)) guest.close();
});

let stamps = 0;
async function chooseHub(client: ProtocolClient, value: string | null): Promise<void> {
  const stamp = { at: Date.now(), count: ++stamps, by: "test" };
  const { refused } = await client.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value, stamp }],
  });
  expect(refused).toEqual([]);
}

async function becomeHub(client: ProtocolClient): Promise<void> {
  const { entities } = await client.client.call("directory.subscribe", {});
  const machine = entities.find((entity) => entity.kind === "machine");
  await chooseHub(client, machine?.data.serverId ?? null);
  await client.client.call("guests.switch", { on: true });
}

function browser({ address }: Result<"guests.make">) {
  const { port, hash } = new URL(address);
  const [id = "", secret = ""] = hash.slice(1).split(".");
  const guest = new TestGuest(Number(port));
  guests.push(guest);
  return { guest, id, secret };
}

test("a person makes a link, a guest watches the agent live, and the stop ends it", async () => {
  const server = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  const refused = await refusal(
    client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  expect(refused.code).toBe("not_allowed");
  await becomeHub(client);
  const { features } = client.client.hello ?? {};
  expect(features).toContain(guestNoticesFeature);
  await client.client.call("notifications.subscribe", {});
  await client.client.call("guests.subscribe", {});
  const made = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  const { guest, id, secret } = browser(made);
  expect((await guest.post("/open", { id, secret })).status).toBe(200);
  const page = await guest.watch(id);
  const running = turn(client, session, "Fly the kite");
  await page.has("Fly the kite");
  expect(await running).toBe("done");
  await page.has("Edited");
  await page.has("Ran a command");
  const told = JSON.stringify(page.lines);
  expect(told).not.toMatch(/pnpm test|passed|example\.com|lookup_issue|state.*open|"thinking"/);

  await waitForSession(client, session, ({ shared }) => shared?.watching === 1, "a guest");
  await client.waitForEvent(
    (event) =>
      event.name === "notifications.sent" &&
      event.data.notification.title === "A guest link was made for Kim",
  );
  await client.client.call("guests.stop", { link: id });
  await page.until(() => page.over);
  expect(page.lines.at(-1)).toEqual({ kind: "ended" });
  await waitForSession(client, session, ({ shared }) => !shared, "no link");
  const cookie = guest.cookie.split("=")[1] ?? "";
  await stop(server);

  const secrets = [secret, cookie];
  for (const file of readdirSync(dataDir, { encoding: "utf8", recursive: true })) {
    const path = join(dataDir, file);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const bytes = readFileSync(path);
    for (const value of secrets)
      expect({ file, held: bytes.includes(value) }).toEqual({ file, held: false });
  }
  for (const value of [...secrets, "Kim"]) expect(server.stderr()).not.toContain(value);
  const events = readEvents(join(dataDir, "record")).filter(
    ({ attributes }) => attributes["whaleshark.guests.change"] !== undefined,
  );
  expect(events.map(({ attributes }) => attributes["whaleshark.guests.change"])).toEqual(
    expect.arrayContaining(["on", "made", "opened", "ended"]),
  );
  const record = JSON.stringify(readEvents(join(dataDir, "record")));
  for (const value of [...secrets, id, "Kim", "Fly the kite"]) expect(record).not.toContain(value);
});

const runtime = `/run/user/${userInfo().uid}`;

test.skipIf(!existsSync(join(runtime, "bus")))(
  "under the service manager a guest watches too, and the unit is gone after the last link",
  async () => {
    await start("guests-service", { XDG_RUNTIME_DIR: runtime });
    const client = await connect();
    const session = await startSession(client);
    await becomeHub(client);
    const made = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
    const { guest, id, secret } = browser(made);
    expect((await guest.post("/open", { id, secret })).status).toBe(200);
    const page = await guest.watch(id);
    expect(await turn(client, session, "Fly the kite")).toBe("done");
    await page.has("Fly the kite");
    await client.client.call("guests.stop", { link: id });
    await page.until(() => page.over);
    await expect
      .poll(
        () =>
          guest.send("GET", "/").then(
            () => "served",
            () => "gone",
          ),
        { timeout: 10_000 },
      )
      .toBe("gone");
  },
);

test("a restart keeps the address, the guest and the stop", async () => {
  const first = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const kept = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  const gone = await client.client.call("guests.make", { session, name: "Lee", scope: "all" });
  const { guest, id, secret } = browser(kept);
  await guest.post("/open", { id, secret });
  await client.client.call("guests.stop", { link: gone.link.id });
  await stop(first);
  await start("guests");
  const again = await connect();
  const { links } = await again.client.call("guests.subscribe", {});
  expect(links.map(({ name, until }) => [name, until])).toEqual([["Kim", kept.link.until]]);
  await expect
    .poll(async () => (await guest.watch(id).catch(() => undefined))?.status, { timeout: 15_000 })
    .toBe(200);
  const late = browser(gone);
  expect((await late.guest.post("/open", { id: late.id, secret: late.secret })).status).toBe(404);
});

test("another hub, or none, ends every link", async () => {
  await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const { guest, id, secret } = browser(
    await client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  await guest.post("/open", { id, secret });
  const page = await guest.watch(id);
  await chooseHub(client, null);
  await page.until(() => page.over);
  expect(await client.client.call("guests.subscribe", {})).toMatchObject({ on: false, links: [] });
  expect((await entityData(client, "session", session)).shared).toBeUndefined();
  expect((await refusal(client.client.call("guests.switch", { on: true }))).code).toBe(
    "not_allowed",
  );
});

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
  const socket = connect(port, "127.0.0.1");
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

/** How long a small question of the person takes, in milliseconds, sorted. */
async function answersOf(client: ProtocolClient, ms: number): Promise<number[]> {
  const times: number[] = [];
  for (const end = performance.now() + ms; performance.now() < end;) {
    const asked = performance.now();
    await client.client.call("ping");
    times.push(performance.now() - asked);
    await sleep(5);
  }
  return times.sort((a, b) => a - b);
}
const at = (times: number[], share: number) => times[Math.floor((times.length - 1) * share)] ?? 0;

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

test("the database keeps no secret of a link that ended", async () => {
  const server = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const { link } = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  await client.client.call("guests.stop", { link: link.id });
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(db.prepare("SELECT count(*) AS n FROM guest_links").get()?.n).toBe(0);
  } finally {
    db.close();
  }
});
