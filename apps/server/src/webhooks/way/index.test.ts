import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  maxWebhookBodyBytes,
  maxWebhookHeaderBytes,
  webhookMethods,
  webhookTimeoutMs,
} from "@whaleshark/protocol";
import { type TestContext, test as base, expect, vi } from "vite-plus/test";
import { memoryDatabase } from "../../test-connection.ts";
import { Store } from "../store.ts";
import { systemSessionClock } from "../../timeline.ts";
import { hookBodyTimeoutMs, maxHookUploadBytes } from "../../guests/program/wire.ts";
import { plainLauncher } from "../../guests/test-launcher.ts";
import { rawGuest, closed, TestGuest } from "../../guests/test-guest.ts";
import { Device } from "../../guests/way/device.ts";
import {
  playHooks,
  playedSource,
  playedWay,
  wayName,
  wayAt,
  type PlayedWay,
} from "../../guests/way/test-way.ts";
import { WebhookWay, type Delivery, type WebhookWayOptions } from "./index.ts";

const test = base.concurrent;
const hook = "abcdefghijklmnopqrstuv";
const path = `/hook/${hook}`;
function setup({ onTestFinished }: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "hook-way-"));
  const log: string[] = [];
  const got: Delivery[] = [];
  const reply = { status: 202 };
  const launcher = plainLauncher();
  const tailscale = playedWay(() => undefined, Date.now);
  const db = memoryDatabase();
  const options: WebhookWayOptions = {
    store: new Store(db),
    home: folder,
    dataDir: folder,
    log: (line) => log.push(line),
    clock: systemSessionClock,
    localPort: 0,
    launcher,
    device: new Device(),
    outside: { launcher: tailscale, source: playedSource() },
    changed: () => {},
    waiting: () => true,
    isHub: () => true,
    receive: async (delivery) => {
      got.push(delivery);
      if (!reply.status) throw new Error("private");
      return reply;
    },
  };
  let way = new WebhookWay(options);
  onTestFinished(() => {
    way.stop();
    db.close();
    rmSync(folder, { recursive: true, force: true });
  });
  async function local() {
    const state = await way.start();
    expect(state.closed, log.join("\n")).toBeUndefined();
    return new TestGuest(Number(new URL(way.origin as string).port));
  }
  function recreate() {
    way = new WebhookWay(options);
    return way;
  }
  return { folder, log, got, reply, launcher, tailscale, options, way, local, recreate };
}

test("only the hub with the switch and a waiting webhook listens", async (context) => {
  const { launcher, tailscale, options, way, local } = setup(context);
  expect(way.state.on).toBe(false);
  options.isHub = () => false;
  expect(await way.start()).toMatchObject({ on: false, closed: expect.stringContaining("hub") });
  options.isHub = () => true;
  options.waiting = () => false;
  way.choose("anyone");
  expect(await way.start()).toMatchObject({ on: false, outside: { is: "ready" } });
  expect(launcher.pids).toEqual([]);
  expect(tailscale.ways).toEqual([]);
  options.waiting = () => true;
  way.choose("here");
  await way.start();
  const client = await local();
  expect(launcher.pids).toHaveLength(1);
  options.waiting = () => false;
  await way.start();
  expect(way.origin).toBeUndefined();
  await expect(client.post(path, "")).rejects.toThrow();
  options.waiting = () => true;
  await local();
  way.stop();
  expect(way.state.on).toBe(false);
  expect(way.origin).toBeUndefined();
});

test("the only route takes raw bytes and the two senders' headers", async (context) => {
  const { log, got, local } = setup(context);
  const client = await local();
  for (const [method, url] of [
    ["GET", path],
    ["GET", "/"],
    ["POST", "/open"],
    ["POST", path + "?x"],
    ["POST", "/hook/short"],
  ] as const) {
    const response = await client.send(method, url);
    expect(response.statusCode).toBe(404);
    response.resume();
  }
  expect(got).toEqual([]);
  const body = Buffer.from([0, 255, 1, 13, 10, 32]);
  const headers = {
    "X-Hub-Signature-256": "private",
    "X-GitHub-Delivery": "id",
    "X-GitHub-Event": "push",
    "X-Webhook-Timestamp": "1",
    "X-Webhook-Signature": "private",
    "X-Webhook-Id": "other",
    "X-Webhook-Event": "event",
  };
  const start = Date.now();
  const result = await fetch(client.origin + path, {
    method: "POST",
    body,
    headers: { ...headers, Cookie: "private" },
  });
  expect(result.status).toBe(202);
  expect(got).toEqual([
    {
      hook,
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      at: expect.any(Number),
      body,
    },
  ]);
  expect(got[0]?.at).toBeGreaterThanOrEqual(start);
  expect(log.join("")).not.toContain("private");
});

test("an exact body fits, bigger bodies arrive in bounded pieces and long headers stop inside", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  const body = "a".repeat(maxWebhookBodyBytes);
  expect((await client.post(path, body)).status).toBe(202);
  expect(got[0]?.body.length).toBe(maxWebhookBodyBytes);
  for (const headers of [{}, { "Transfer-Encoding": "chunked" }]) {
    const other = new TestGuest(client.port);
    expect((await other.post(path, body + "!", headers)).status).toBe(413);
    const [first, last] = got.splice(1);
    expect(first?.body.length).toBe(maxWebhookBodyBytes);
    expect(first?.overflow?.more).toBe(true);
    expect(last?.overflow?.stream).toBe(first?.overflow?.stream);
    expect(last?.overflow?.more).toBe(false);
    expect(last?.body.toString()).toBe("!");
  }
  expect(
    (await client.post(path, "", { "X-Long": "a".repeat(maxWebhookHeaderBytes) })).status,
  ).toBe(413);
  expect(got).toHaveLength(1);
});

async function beginBody(port: number, length: number) {
  const peer = await rawGuest(port);
  peer.socket.write(
    `POST ${path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${length}\r\n\r\n`,
  );
  return peer;
}

test("a declared body over 25 MiB is refused before any body bytes arrive", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  expect(maxHookUploadBytes).toBe(25 * 1024 * 1024);
  const peer = await beginBody(client.port, maxHookUploadBytes + 1);
  await closed(peer.socket);
  expect(peer.heard()).toContain("413");
  expect(got).toEqual([]);
});

test("one oversized check waits for each answer while ordinary deliveries continue", async (context) => {
  const { got, options, local, recreate } = setup(context);
  let answer!: () => void;
  const receive = options.receive;
  options.receive = async (delivery) => {
    const result = receive(delivery);
    if (delivery.overflow?.more)
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
    return result;
  };
  recreate();
  const client = await local();
  const uploading = client.post(path, "x".repeat(2 * maxWebhookBodyBytes + 1));
  await vi.waitFor(() => expect(got).toHaveLength(1), { timeout: 3000 });
  const other = await beginBody(client.port, maxWebhookBodyBytes + 1);
  await closed(other.socket);
  expect(other.heard()).toContain("413");
  const chunked = new TestGuest(client.port);
  expect(
    (
      await chunked.post(path, "x".repeat(maxWebhookBodyBytes + 1), {
        "Transfer-Encoding": "chunked",
      })
    ).status,
  ).toBe(413);
  expect((await client.post(path, "{}")).status).toBe(202);
  expect(got.map((d) => d.body.length)).toEqual([maxWebhookBodyBytes, 2]);
  answer();
  await vi.waitFor(() => expect(got).toHaveLength(3), { timeout: 3000 });
  expect(got[2]?.overflow?.more).toBe(true);
  answer();
  expect((await uploading).status).toBe(413);
  expect(got[3]?.overflow?.more).toBe(false);
}, 10000);

test("disconnecting releases the oversized slot and cancels the server stream", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  const peer = await beginBody(client.port, maxHookUploadBytes);
  peer.socket.write(Buffer.alloc(maxWebhookBodyBytes + 1));
  await vi.waitFor(() => expect(got).toHaveLength(1), { timeout: 3000 });
  const stream = got[0]?.overflow?.stream;
  expect(stream?.aborted).toBe(false);
  peer.socket.destroy();
  await vi.waitFor(() => expect(stream?.aborted).toBe(true));
  expect((await client.post(path, "x".repeat(maxWebhookBodyBytes + 1))).status).toBe(413);
  expect(got.at(-1)?.overflow?.more).toBe(false);
});

test("an unfinished body loses the connection and the check after thirty seconds", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  const at = performance.now();
  const peer = await beginBody(client.port, maxHookUploadBytes);
  peer.socket.write(Buffer.alloc(maxWebhookBodyBytes + 1));
  await closed(peer.socket);
  const elapsed = performance.now() - at;
  expect(hookBodyTimeoutMs).toBe(30000);
  expect(elapsed).toBeGreaterThanOrEqual(hookBodyTimeoutMs - 100);
  expect(elapsed).toBeLessThan(hookBodyTimeoutMs + 2000);
  expect(got[0]?.overflow?.stream.aborted).toBe(true);
}, 36000);

test("a refusal has the same empty answer for any id and a failure stays private", async (context) => {
  const { log, reply, local } = setup(context);
  const client = await local();
  for (reply.status of [401, 413, 429, 503, 0, 200]) {
    const response = await client.post(path, "private");
    expect(response.status).toBe(reply.status === 0 || reply.status === 200 ? 503 : reply.status);
    expect(response.body).toBe("");
  }
  reply.status = 401;
  expect(await client.post("/hook/" + hook.toUpperCase(), "")).toMatchObject({
    status: 401,
    body: "",
  });
  expect(log.join("")).not.toContain("private");
});

test("four full deliveries from one address fit within the request deadline", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  const bodies = ["a", "b", "c", "d"].map((letter) => letter.repeat(maxWebhookBodyBytes));
  const replies = await Promise.all(bodies.map((body) => client.post(path, body)));
  expect(replies.map((reply) => reply.status)).toEqual([202, 202, 202, 202]);
  expect(got.map(({ body }) => body.toString()).sort()).toEqual(bodies);
}, 15000);

test("four connections from one address stay open until the fifth replaces the first", async (context) => {
  const { local } = setup(context);
  const client = await local();
  const open = () => rawGuest(client.port, client.address);
  const first = await open();
  const four = [first, await open(), await open(), await open()];
  for (const { socket } of four)
    socket.write(
      `POST ${path} HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\nContent-Length: 1\r\n\r\n`,
    );
  await vi.waitFor(() => expect(four.every((c) => c.heard().includes("100 Continue"))).toBe(true));
  expect((await new TestGuest(client.port).post(path, "")).status).toBe(202);
  expect(four.every((c) => !c.socket.destroyed)).toBe(true);
  await open();
  await closed(first.socket);
  expect(four.slice(1).every((c) => !c.socket.destroyed)).toBe(true);
});

test("choosing a network before the first webhook defers sign-in until it is needed", async (context) => {
  const { tailscale, options, way } = setup(context);
  tailscale.network.isSignedIn = false;
  options.waiting = () => false;
  way.choose("network");
  await way.start();
  await way.start();
  expect(tailscale.ways).toHaveLength(0);
  options.waiting = () => true;
  await way.start();
  await vi.waitFor(() =>
    expect(way.state.outside).toMatchObject({
      is: "step",
      link: "https://login.tailscale.com/a/example",
    }),
  );
});

test("a partial request ends ten seconds after arrival", async (context) => {
  const { got, local } = setup(context);
  const client = await local();
  const slow = await rawGuest(client.port);
  const at = performance.now();
  slow.socket.write("POST ");
  await closed(slow.socket);
  const elapsed = performance.now() - at;
  expect(elapsed).toBeGreaterThanOrEqual(webhookTimeoutMs - 100);
  expect(elapsed).toBeLessThan(webhookTimeoutMs + 1500);
  expect(got).toEqual([]);
}, 16000);

test("the confirmed port proves itself before accepting an outside POST", async (context) => {
  const { got, tailscale, way } = setup(context);
  playHooks(tailscale);
  way.choose("network");
  await vi.waitFor(() => expect(way.state.outside?.confirm).toBe(wayName));
  const program = tailscale.ways[0] as PlayedWay;
  expect(program.orderOf("open")).toEqual([]);
  expect(() => way.choose("network", "another.kite.ts.net")).toThrow();
  way.choose("network", wayName);
  expect(way.origin).toBeUndefined();
  await way.start();
  await vi.waitFor(() => expect(way.origin).toBe(wayAt(8443)));
  expect(webhookMethods["webhooks.status"].result.parse(way.state)).toEqual(way.state);
  expect(got).toEqual([]);
  for (const [connection, address] of [
    [2, "203.0.113.1"],
    [3, "100.64.0.3"],
  ] as const) {
    program.say({ kind: "connection", connection, hooks: true, address, own: false });
    program.bytes(
      connection,
      Buffer.from(`POST ${path} HTTP/1.1\r\nHost: ${wayName}:8443\r\nContent-Length: 1\r\n\r\nx`),
    );
  }
  await vi.waitFor(() => expect(program.textOf(3)).toContain("202 Accepted"));
  expect(program.textOf(2)).toBe("");
  expect(got).toHaveLength(1);
  program.runs({ name: "new.kite.ts.net" });
  await vi.waitFor(() => expect(way.state.outside?.confirm).toBe("new.kite.ts.net"));
  expect(way.origin).toBeUndefined();
  way.choose("here");
  await way.start();
  expect(program.killed).toBe(true);
});

test("repeated wrong signatures block that address before another call to receive", async (context) => {
  const { got, reply, local } = setup(context);
  const client = await local();
  reply.status = 401;
  for (let i = 0; i < 10; i++) {
    const results = await Promise.all([
      client.post(path, ""),
      client.post(path, ""),
      client.post(path, ""),
    ]);
    expect(results.map((r) => r.status)).toEqual([401, 401, 401]);
  }
  reply.status = 202;
  expect((await client.post(path, "")).status).toBe(429);
  expect(got).toHaveLength(30);
  expect((await new TestGuest(client.port).post(path, "")).status).toBe(202);
}, 15000);

test("a restored public choice must still prove the device", async (context) => {
  const { tailscale, options, recreate } = setup(context);
  tailscale.network.proof = { ...tailscale.network.proof, read: "worked" };
  options.store.change({ to: "anyone", name: wayName });
  const way = recreate();
  await way.start();
  await vi.waitFor(() => expect(way.state.outside?.is).toBe("stopped"));
  expect(tailscale.ways[0]?.kinds()).toEqual(["prove"]);
  expect(way.origin).toBeUndefined();
});

test("a guest and a webhook can join and leave one running device separately", async (context) => {
  const { folder, tailscale, options, way } = setup(context);
  playHooks(tailscale);
  const heard: string[] = [];
  const join = () =>
    options.device.join(
      false,
      {
        clock: options.clock,
        outside: folder,
        up: () => guest.send({ kind: "resume" }),
        heard: (news) => heard.push(news.kind),
        failed: (why) => heard.push(why),
      },
      () => tailscale.start("program", folder),
    );
  let guest = join();
  try {
    await vi.waitFor(() => expect(heard).toEqual(["state"]));
    way.choose("anyone");
    await way.start();
    await vi.waitFor(() => expect(way.state.outside?.confirm).toBe(wayName));
    way.choose("anyone", wayName);
    await vi.waitFor(() => expect(way.origin).toBe(wayAt(8443)));
    const program = tailscale.ways[0] as PlayedWay;
    expect(tailscale.ways).toHaveLength(1);
    expect(program.orderOf("open")).toMatchObject([{ hooks: true, to: "anyone" }]);
    expect(heard).toEqual(["state"]);
    guest.end();
    expect(program.killed).toBe(false);
    expect(program.orderOf("shut")).toEqual([{ kind: "shut" }]);
    expect(way.origin).toBe(wayAt(8443));
    guest = join();
    await vi.waitFor(() => expect(heard).toEqual(["state", "state"]));
    way.stop();
    expect(program.orderOf("shut").at(-1)).toEqual({ kind: "shut", hooks: true });
    expect(program.killed).toBe(false);
  } finally {
    guest.end();
  }
  expect(tailscale.ways[0]?.killed).toBe(true);
});

test("both switches share one download and only the last cancellation ends it", async (context) => {
  const { options } = setup(context);
  const first = new AbortController();
  const second = new AbortController();
  const requests: AbortSignal[] = [];
  const get = (signal: AbortSignal) => {
    requests.push(signal);
    return new Promise<string>((resolve) =>
      signal.addEventListener("abort", () => resolve("ended")),
    );
  };
  const guest = options.device.fetch(first.signal, get);
  const receiver = options.device.fetch(second.signal, get);
  expect(requests).toHaveLength(1);
  first.abort();
  expect(requests[0]?.aborted).toBe(false);
  second.abort();
  expect(requests[0]?.aborted).toBe(true);
  expect(await Promise.all([guest, receiver])).toEqual(["ended", "ended"]);
});

test("an unready hub turns away an in-flight request before receive", async (context) => {
  const { got, options, way, local } = setup(context);
  const client = await local();
  options.isHub = () => false;
  expect((await client.post(path, "body")).status).toBe(503);
  expect(got).toEqual([]);
  await way.start();
  await expect(client.post(path, "body")).rejects.toThrow();
});

test("a device offering the guest port for webhooks never receives a visit", async (context) => {
  const { tailscale, options, recreate } = setup(context);
  tailscale.network.play = (order, program) => {
    if (order.kind !== "open") return false;
    program.say({
      kind: "opened",
      hooks: true,
      n: order.n,
      to: order.to,
      name: wayName,
      port: 443,
    });
    return true;
  };
  options.store.change({ to: "network", name: wayName });
  const way = recreate();
  await way.start();
  await vi.waitFor(() => expect(tailscale.ways[0]?.killed).toBe(true));
  expect(tailscale.ways[0]?.orderOf("visit")).toEqual([]);
  expect(way.origin).toBeUndefined();
});
