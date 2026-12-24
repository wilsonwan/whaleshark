import { once } from "node:events";
import { existsSync, readFileSync, statSync } from "node:fs";
import { connect, type Socket } from "node:net";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { systemSessionClock } from "../timeline.ts";
import { ofStrangers } from "./bounds.ts";
import { readProgram } from "./files.ts";
import { Host, type GuestAnswer } from "./host.ts";
import { refusalMs } from "./program/web.ts";
import {
  connectionsOfLink,
  connectionsOfOne,
  connectionsOfWide,
  connectionWindow,
  controlFrame,
  dataFrame,
  Frames,
  keptConnections,
  maxAnswerBytes,
  maxConnections,
  maxStreams,
  maxSuggestionLength,
  maxSuggestionsAnHour,
  tries,
  type CopyItem,
  type Answer,
  type LinkOrder,
  type Order,
  type Proof,
} from "./program/wire.ts";
import { closed, hashed, idOf, rawGuest, secretOf, TestGuest } from "./test-guest.ts";
import { plainLauncher } from "./test-launcher.ts";

let host: Host;
let answers: GuestAnswer[];
let guests: TestGuest[];
let proofs: Proof[];
let launcher: ReturnType<typeof plainLauncher>;
/** What the server says to a browser that wants to be the first. */
let first: boolean;

async function serve(change: (name: string, text: string) => string = (_name, text) => text) {
  answers = [];
  proofs = [];
  first = true;
  guests = [];
  launcher = plainLauncher(
    () => new Map([...readProgram()].map(([name, text]) => [name, change(name, text)])),
  );
  host = new Host({
    launcher,
    clock: systemSessionClock,
    log: () => {},
    home: homedir(),
    port: () => 0,
    listening: () => {},
    up: () => {},
    answered(answer) {
      answers.push(answer);
      if (answer.kind === "opened") host.send({ kind: "opened", link: answer.link, ok: first });
      if (answer.kind === "suggestion")
        host.send({ kind: "suggested", link: answer.link, answer: "taken" });
    },
    changed: () => {},
    proved: (proof) => proofs.push(proof),
  });
  expect(await host.ready()).toBeUndefined();
}

afterEach(() => {
  for (const guest of guests ?? []) guest.close();
  host?.end();
});

function browser(): TestGuest {
  const guest = new TestGuest(host.port as number);
  guests.push(guest);
  return guest;
}

const line = (n: number, text: string, more: Partial<CopyItem> = {}): CopyItem => ({
  n,
  rev: n,
  kind: "answer",
  text,
  state: "done",
  ...more,
});

function share(items: CopyItem[] = [line(1, "Hello")], more: Partial<LinkOrder> = {}) {
  const id = idOf();
  const secret = secretOf();
  host.send({
    kind: "link",
    link: {
      id,
      secret: hashed(secret),
      key: null,
      origin: `http://127.0.0.1:${host.port}`,
      until: Date.now() + 60_000,
      title: "Fly the kite",
      suggest: false,
      copy: "one",
      away: false,
      ...more,
    },
  });
  host.send({ kind: "items", link: id, items, first: 1 });
  return { id, secret };
}

async function opened(link: { id: string; secret: string }): Promise<TestGuest> {
  const guest = browser();
  const { status } = await guest.post("/open", link);
  expect(status).toBe(200);
  return guest;
}

function watchOf(guest: TestGuest, id: string): string {
  const body = JSON.stringify({ id, key: guest.key });
  return (
    `POST /watch HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\nOrigin: ${guest.origin}\r\n` +
    `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n\r\n${body}`
  );
}

async function timeBeforeWrongTriesCountAnew() {
  const untilNextMinute = 60_000 - (Date.now() % 60_000);
  if (untilNextMinute < 5000) await sleep(untilNextMinute + 50);
}

const keyHashes = () => answers.flatMap((answer) => (answer.kind === "opened" ? [answer.key] : []));

describe("the real program", () => {
  beforeEach(() => serve());

  test("is refused all it must not do, and holds no file, process or variable", async () => {
    expect(proofs).toHaveLength(2);
    const [before, after] = proofs as [Proof, Proof];
    for (const name of tries) if (name !== "own") expect(before[name]).toBe("ERR_ACCESS_DENIED");
    expect(before.own).toBe("worked");
    for (const name of tries) expect(after[name]).not.toBe("worked");
    const [pid] = launcher.pids;
    const limits = readFileSync(`/proc/${pid}/limits`, "utf8");
    for (const name of ["Max open files", "Max processes", "Max file size"])
      expect(limits).toMatch(new RegExp(`${name}\\s+0\\s+0`));
    expect(readFileSync(`/proc/${pid}/environ`, "utf8")).toBe("");
    const command = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    expect(readFileSync(`/proc/${pid}/status`, "utf8")).toMatch(/^Seccomp:\s+2$/m);
    expect(command).toContain("--permission");
    expect(command.filter((word) => word.startsWith("--allow"))).toHaveLength(1);
  });

  test("leaves nothing of itself once it ended", async () => {
    const [pid] = launcher.pids;
    const command = readFileSync(`/proc/${pid}/cmdline`, "utf8");
    const folder = /--allow-fs-read=([^\0]+)\/program/.exec(command)?.[1] ?? "";
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    host.end();
    while (existsSync(folder)) await sleep(10);
    expect(existsSync(`/proc/${pid}/exe`)).toBe(false);
  });

  test("shows the page with every header that keeps it closed", async () => {
    const response = await browser().send("GET", "/");
    expect(response.statusCode).toBe(200);
    const { headers } = response;
    const policy = String(headers["content-security-policy"]).split("; ");
    for (const rule of [
      "default-src 'none'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "require-trusted-types-for 'script'",
    ])
      expect(policy).toContain(rule);
    expect(String(policy)).not.toMatch(/unsafe|\*|data:|blob:/);
    expect(headers).toMatchObject({
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
    });
    response.resume();
    const page = readProgram().get("index.html") ?? "";
    expect(page).not.toMatch(/<script(?![^>]*src=)|<style|\son\w+=|style=/);
  });

  test("answers a few fixed paths and gives every other the same 404", async () => {
    const guest = browser();
    for (const path of ["/", "/page.css", "/page.mjs", "/markdown.mjs"])
      expect((await guest.send("GET", path)).statusCode).toBe(200);
    const seen = new Set<string>();
    for (const [method, path] of [
      ["GET", "/main.mjs"],
      ["GET", "/wire.mjs"],
      ["GET", "/../../etc/passwd"],
      ["GET", "/%2e%2e/main.mjs"],
      ["GET", "//page.mjs"],
      ["GET", "/?a"],
      ["GET", "/watch"],
      ["GET", "/__proto__"],
      ["POST", "/__proto__"],
      ["POST", "/constructor"],
      ["POST", "/"],
      ["DELETE", "/"],
      ["OPTIONS", "/watch"],
    ] as const) {
      const response = await guest.send(method, path, {
        headers: { Origin: guest.origin, "Content-Type": "application/json" },
      });
      expect({ method, path, status: response.statusCode }).toEqual({ method, path, status: 404 });
      delete response.headers.date;
      seen.add(JSON.stringify(response.headers));
      response.resume();
    }
    expect(seen.size).toBe(1);
  });

  test("lets one browser in, live, and knows it again by its key alone", async () => {
    const link = share();
    const guest = browser();
    const reply = await guest.post("/open", link);
    expect(reply.status).toBe(200);
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect(reply.body).toBe('{"say":"open"}');
    expect(keyHashes()).toEqual([hashed(guest.key)]);

    const page = await guest.watch(link.id);
    await page.has("Hello");
    expect(page.lines[0]).toMatchObject({ kind: "start", title: "Fly the kite", fresh: true });
    host.send({ kind: "items", link: link.id, items: [line(2, "Live")], first: 1 });
    await page.has("Live");
    host.send({ kind: "title", link: link.id, title: "Land the kite" });
    await page.until(() => page.lines.some(({ kind }) => kind === "title"));
  });

  test("tells a second browser that the link was opened, and shows it nothing", async () => {
    const link = share();
    await opened(link);
    const second = browser();
    const reply = await second.post("/open", link);
    expect([reply.status, reply.body]).toEqual([409, '{"say":"opened"}']);
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect((await second.watch(link.id)).status).toBe(404);
  });

  test("lets only one of two browsers in that open the link at once", async () => {
    const link = share();
    const replies = await Promise.all(
      Array.from({ length: 8 }, () => browser().post("/open", link)),
    );
    expect(replies.map(({ status }) => status).sort((a, b) => a - b)).toEqual([
      200,
      ...Array(7).fill(409),
    ]);
    expect(keyHashes()).toHaveLength(1);
  });

  test("lets nobody in when the server says that another browser was first", async () => {
    first = false;
    const reply = await browser().post("/open", share());
    expect(reply.status).toBe(409);
    expect(reply.headers["set-cookie"]).toBeUndefined();
  });

  test("ends the open page at once when the link is stopped, and a stolen key is worth nothing", async () => {
    const link = share();
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    await page.has("Hello");
    const start = performance.now();
    host.stop(link.id);
    await page.until(() => page.over);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(page.lines.at(-1)).toEqual({ kind: "ended" });
    const thief = browser();
    thief.key = guest.key;
    expect((await thief.watch(link.id)).status).toBe(404);
    expect((await thief.post("/older", { id: link.id, before: 9 })).status).toBe(404);
    expect((await thief.post("/open", link)).status).toBe(404);
  });

  test("ends a link by itself once its time is over", async () => {
    const link = share([line(1, "Hello")], { until: Date.now() + 300 });
    const guest = await opened(link);
    await sleep(350);
    expect((await guest.watch(link.id)).status).toBe(404);
    expect((await browser().post("/open", link)).status).toBe(404);
  });

  test("a key opens its own link and no other", async () => {
    const mine = share([line(1, "Mine")]);
    const other = share([line(1, "Other")]);
    const guest = await opened(mine);
    await opened(other);
    expect((await guest.watch(other.id)).status).toBe(404);
    expect((await guest.post("/older", { id: other.id, before: 9 })).status).toBe(404);
  });

  test("says the same of a wrong, a stopped and an unknown link", async () => {
    const link = share();
    const stopped = share();
    host.stop(stopped.id);
    const replies = [];
    for (const body of [
      { id: link.id, secret: secretOf() },
      { id: link.id },
      { id: link.id, secret: 7 },
      stopped,
      { id: idOf(), secret: secretOf() },
    ]) {
      const { status, body: text, headers } = await browser().post("/open", body);
      delete headers.date;
      replies.push(JSON.stringify([status, text, headers]));
    }
    expect(new Set(replies).size).toBe(1);
    expect(replies[0]).toContain("404");
  });

  test("refuses another site that opens the stream or sends anything", async () => {
    const link = share([line(1, "Hello")], { suggest: true });
    const guest = await opened(link);
    const others: Record<string, string | undefined>[] = [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      { Origin: undefined },
      { Origin: `https://127.0.0.1:${guest.port}` },
      { Origin: `http://127.0.0.1:${guest.port}.evil.example` },
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
      { "Sec-Fetch-Site": "none" },
      { "Content-Type": "text/plain" },
      { "Content-Type": "application/x-www-form-urlencoded" },
    ];
    for (const headers of others)
      for (const path of ["/watch", "/older", "/open", "/suggest"]) {
        const reply = await guest.post(path, { id: link.id, text: "a", before: 9 }, headers);
        expect({ headers, path, status: reply.status }).toEqual({ headers, path, status: 403 });
        expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
      }
    expect(answers.filter(({ kind }) => kind === "suggestion")).toEqual([]);
  });

  test("refuses every request under another name, whatever a proxy says of it", async () => {
    const guest = browser();
    for (const name of [
      "evil.example",
      `evil.example:${guest.port}`,
      "127.0.0.1",
      `127.0.0.1:${guest.port + 1}`,
      `127.0.0.1:${guest.port}.`,
    ])
      for (const more of [{}, { "X-Forwarded-Host": `127.0.0.1:${guest.port}` }]) {
        const response = await guest.send("GET", "/", { headers: { Host: name, ...more } });
        expect({ name, status: response.statusCode }).toEqual({ name, status: 421 });
        response.resume();
      }
    for (const names of [
      `Host: 127.0.0.1:${guest.port}\r\nHost: evil.example\r\n`,
      "Host:\r\n",
      "",
    ]) {
      const { socket, heard } = await rawGuest(guest.port);
      socket.write(`GET / HTTP/1.1\r\n${names}\r\n`);
      await closed(socket);
      expect(heard()).not.toContain("200 OK");
    }
  });

  test("ends the connections of too many wrong tries, and never the guest who is in", async () => {
    const link = share();
    const guest = await opened(link);
    const { address } = browser();
    const wrong = async () => {
      const other = new TestGuest(guest.port, address);
      const reply = await other
        .post("/open", { id: link.id, secret: secretOf() }, { "X-Forwarded-For": "9.9.9.9" })
        .catch(() => undefined);
      return reply?.status;
    };
    await timeBeforeWrongTriesCountAnew();
    const statuses: (number | undefined)[] = [];
    for (let round = 0; round < 4; round++)
      statuses.push(...(await Promise.all(Array.from({ length: 10 }, wrong))));
    expect(statuses.filter((status) => status === undefined).length).toBeGreaterThanOrEqual(5);
    expect(statuses.filter((status) => status === 404).length).toBeLessThanOrEqual(35);
    const page = await guest.watch(link.id);
    await page.has("Hello");
    await expect
      .poll(() => answers.some(({ kind }) => kind === "refused"), { timeout: 5000 })
      .toBe(true);
    const refused = answers.flatMap((answer) => (answer.kind === "refused" ? [answer.count] : []));
    expect(refused.reduce((sum, count) => sum + count, 0)).toBeLessThanOrEqual(35);
  }, 10_000);

  test("says that a link does not work after the same time, whatever is wrong with it", async () => {
    const link = share();
    const guest = await opened(link);
    const stopped = share();
    host.stop(stopped.id);
    for (const [path, body] of [
      ["/open", { id: link.id, secret: secretOf() }],
      ["/open", stopped],
      ["/open", { id: idOf(), secret: secretOf() }],
      ["/watch", { id: link.id }],
      ["/suggest", { id: idOf(), text: "Turn left" }],
    ] as const) {
      const start = performance.now();
      expect((await browser().post(path, body)).status).toBe(404);
      expect(performance.now() - start).toBeGreaterThanOrEqual(refusalMs - 5);
    }
    const start = performance.now();
    expect((await guest.post("/open", link)).status).toBe(200);
    expect(performance.now() - start).toBeLessThan(refusalMs);
  });

  test("lets a browser that opened the link open it again, also twice at once", async () => {
    const link = share();
    const guest = browser();
    const replies = await Promise.all([guest.post("/open", link), guest.post("/open", link)]);
    expect(replies.map(({ status }) => status)).toEqual([200, 200]);
    expect((await guest.post("/open", link)).status).toBe(200);
    expect(keyHashes()).toEqual([hashed(guest.key)]);
    expect((await guest.post("/open", { ...link, key: "short" })).status).toBe(400);
  });

  test("a link works under the address that it was made for and under no other", async () => {
    const moved = share(undefined, { origin: "https://kite.example" });
    const guest = browser();
    expect((await guest.post("/open", moved)).status).toBe(404);
    const known = share(undefined, { origin: "https://kite.example", key: hashed(guest.key) });
    expect((await guest.watch(known.id)).status).toBe(404);
  });

  test(`shows a link in ${maxStreams} places and no more, and says how many watch`, async () => {
    const link = share();
    const guest = await opened(link);
    const pages = [];
    for (let n = 0; n < maxStreams; n++) pages.push(await guest.watch(link.id));
    expect((await guest.watch(link.id)).status).toBe(429);
    const counts = () =>
      answers.flatMap((answer) => (answer.kind === "watching" ? [answer.count] : []));
    await expect.poll(() => counts().at(-1), { timeout: 5000 }).toBe(maxStreams);
    guest.close();
    await expect.poll(() => counts().at(-1), { timeout: 5000 }).toBe(0);
    expect((await guest.watch(link.id)).status).toBe(200);
  });

  test("holds the last items at first and gives older ones when asked", async () => {
    const items = Array.from({ length: 450 }, (_, index) => line(index + 1, `line ${index + 1}`));
    const link = share(items);
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    await page.has("line 450");
    expect(page.texts).toHaveLength(200);
    expect(page.lines[0]).toMatchObject({ older: true });
    const older = JSON.parse((await guest.post("/older", { id: link.id, before: 251 })).body) as {
      items: CopyItem[];
      older: boolean;
    };
    expect(older.items.map(({ n }) => n)).toEqual(Array.from({ length: 200 }, (_, n) => n + 51));
    expect(older.older).toBe(true);
    for (const before of [-1, 1.5, "1", null, {}])
      expect((await guest.post("/older", { id: link.id, before })).status).toBe(400);
  });

  test("a page that comes back gets what it missed alone, and all of it from a new copy", async () => {
    const link = share([line(1, "one"), line(2, "two")]);
    const guest = await opened(link);
    const back = await guest.watch(link.id, { copy: "one", rev: 1 });
    await back.has("two");
    expect(back.texts).toEqual(["two"]);
    expect(back.lines[0]).toMatchObject({ fresh: false });
    const anew = await guest.watch(link.id, { copy: "older copy", rev: 1 });
    await anew.has("two");
    expect(anew.texts).toEqual(["one", "two"]);
    expect(anew.lines[0]).toMatchObject({ fresh: true });
  });

  test("another copy replaces what open pages hold once it is whole, and not before", async () => {
    const link = share([line(1, "One"), line(2, "Two")]);
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    await page.has("Two");
    host.send({ kind: "copy", link: link.id, copy: "two" });
    host.send({ kind: "items", link: link.id, items: [line(1, "Uno")], first: 1 });
    host.send({ kind: "title", link: link.id, title: "Mend the kite" });
    await page.until(() => page.lines.at(-1)?.kind === "title");
    expect(page.texts).toEqual(["One", "Two"]);
    host.send({ kind: "copied", link: link.id });
    await page.has("Uno");
    expect(page.lines.at(-1)).toMatchObject({
      kind: "start",
      copy: "two",
      fresh: true,
      title: "Mend the kite",
      items: [{ n: 1, text: "Uno" }],
    });
    host.send({ kind: "items", link: link.id, items: [line(2, "Due")], first: 1 });
    await page.has("Due");
    expect(page.lines.at(-1)).toMatchObject({ kind: "items" });
    expect(page.over).toBe(false);
  });

  test("tells the pages whether the computer of the session is away, also a new one", async () => {
    const link = share(undefined, { away: true });
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    await page.has("Hello");
    expect(page.lines[0]).toMatchObject({ kind: "start", away: true });
    host.send({ kind: "away", link: link.id, away: false });
    await page.until(() => page.lines.at(-1)?.kind === "away");
    expect(page.lines.at(-1)).toEqual({ kind: "away", away: false });
    const next = await guest.watch(link.id);
    await next.has("Hello");
    expect(next.lines[0]).toMatchObject({ away: false });
  });

  test("lets a new guest in while others try wrong secrets", async () => {
    const link = share();
    const wrong = () =>
      browser()
        .post("/open", { id: link.id, secret: secretOf() })
        .then(
          () => true,
          () => false,
        );
    let isAnswered = true;
    for (let round = 0; isAnswered && round < 20; round++)
      isAnswered = (await Promise.all(Array.from({ length: 20 }, wrong))).every(Boolean);
    expect(isAnswered).toBe(false);
    const guest = await opened(link);
    await (await guest.watch(link.id)).has("Hello");
    expect(await wrong()).toBe(false);
  });

  test("cuts off a reader that is too slow, which catches up when it comes back", async () => {
    const link = share();
    const guest = await opened(link);
    const slow = await rawGuest(guest.port);
    slow.socket.write(watchOf(guest, link.id));
    await once(slow.socket, "data");
    slow.socket.pause();
    await expect.poll(() => host.connections).toBe(1);
    const [pid] = launcher.pids;
    for (let n = 2; n < 300; n++) {
      host.send({
        kind: "items",
        link: link.id,
        first: Math.max(1, n - 5),
        items: [line(n, `${n} ${"x".repeat(60_000)}`)],
      });
      const hasReadAll = async () => (await guest.post("/open", "null")).status === 400;
      if (n % 50 === 0) expect(await hasReadAll()).toBe(true);
    }
    await expect.poll(() => host.connections, { timeout: 4000 }).toBe(0);
    expect(host.up).toBe(true);
    const memory = Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]);
    expect(memory).toBeLessThan(200 * 1024);
    slow.socket.resume();
    await closed(slow.socket);
    expect(slow.heard()).not.toContain("299 x");
    const back = await guest.watch(link.id, { copy: "one", rev: 298 });
    await back.has("299 x");
    expect(back.texts).toHaveLength(1);
  });

  test("ends a request with too much in its header or body", async () => {
    const link = share();
    const guest = await opened(link);
    const { socket, heard } = await rawGuest(guest.port);
    socket.write(
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\nX: ${"a".repeat(17_000)}\r\n\r\n`,
    );
    await closed(socket);
    expect(heard()).toBe("");
    const large = await guest.post("/open", { ...link, more: "a".repeat(40_000) });
    expect(large.status).toBe(400);
    for (const body of ["", "null", "[]", "{", '"a"', "{}", '{"id":["a"]}', '{"id":"../../x"}'])
      expect((await guest.post("/open", body)).status).toBe(400);
  });

  test("refuses to become another protocol and ends what is not HTTP", async () => {
    const { port } = browser();
    for (const text of [
      `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
      `CONNECT 127.0.0.1:22 HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`,
      "\x16\x03\x01\x02\x00\x01\x00\x01\xfc\x03\x03",
      "SSH-2.0-OpenSSH_10\r\n",
    ]) {
      const { socket, heard } = await rawGuest(port);
      socket.write(text, "latin1");
      await closed(socket);
      expect(heard()).not.toMatch(/ (?:101|200) /);
    }
    expect(host.up).toBe(true);
  });

  test("passes on a suggestion within its limits, and only where the link has the switch", async () => {
    const quiet = share();
    const guest = await opened(quiet);
    expect((await guest.post("/suggest", { id: quiet.id, text: "Turn left" })).status).toBe(400);
    const link = share([line(1, "Hello")], { suggest: true });
    const helper = await opened(link);
    for (const text of ["", "  ", 7, null, "a".repeat(maxSuggestionLength + 1)])
      expect((await helper.post("/suggest", { id: link.id, text })).status).toBe(400);
    const replies = [];
    for (let n = 0; n <= maxSuggestionsAnHour; n++)
      replies.push(await helper.post("/suggest", { id: link.id, text: `Turn left ${n}` }));
    expect(replies.map(({ status }) => status)).toEqual([
      ...Array(maxSuggestionsAnHour).fill(200),
      429,
    ]);
    const told = answers.flatMap((answer) => (answer.kind === "suggestion" ? [answer.text] : []));
    expect(told).toHaveLength(maxSuggestionsAnHour);
    expect(told[0]).toBe("Turn left 0");
  });
});

const fullDoor = ofStrangers.most;

/** How far away a guest is: the time between its connection and its first request. */
const delays = [0, 40, 120];

/** The status that a browser with this key gets this long after it connected. */
async function asks(
  { id }: { id: string },
  key: string,
  ms: number,
  address?: string,
): Promise<number | undefined> {
  const port = host.port as number;
  const { socket, heard } = await rawGuest(port, address);
  await sleep(ms);
  const body = JSON.stringify({ id, key, before: 9 });
  const origin = `127.0.0.1:${port}`;
  socket.write(
    `POST /older HTTP/1.1\r\nHost: ${origin}\r\nOrigin: http://${origin}\r\n` +
      `Content-Type: application/json\r\nContent-Length: ${body.length}\r\n` +
      `Connection: close\r\n\r\n${body}`,
  );
  const late = setTimeout(() => socket.destroy(), 1000);
  await closed(socket);
  clearTimeout(late);
  const status = /^HTTP\/1\.1 (\d+)/.exec(heard())?.[1];
  return status === undefined ? undefined : Number(status);
}

describe("the real program and busy visitors", () => {
  beforeEach(() => serve());

  test.each(delays)(
    "a guest %i ms away is answered while one visitor sends without end",
    async (ms) => {
      const link = share();
      const { key, port } = await opened(link);
      const { address } = browser();
      const body = Buffer.alloc(1024 * 1024, "a");
      let isBusy = true;
      const upload = async (first: string) => {
        while (isBusy) {
          const { socket } = await rawGuest(port, address);
          socket.write(`${first} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n`);
          socket.write(`Content-Length: ${body.length}\r\n\r\n`);
          socket.write(body);
          await Promise.race([closed(socket), sleep(300)]);
          socket.destroy();
          await sleep(20);
        }
      };
      const uploads = ["GET /", "GET /", "POST /open", "POST /"].map(upload);
      await sleep(100);
      for (let round = 0; round < 3; round++)
        expect(await Promise.all(Array.from({ length: 5 }, () => asks(link, key, ms)))).toEqual(
          Array(5).fill(200),
        );
      isBusy = false;
      await Promise.all(uploads);
    },
  );

  test.each(delays)("a guest %i ms away gets in beside many at its own address", async (ms) => {
    const link = share();
    const { key, port } = await opened(link);
    const { address } = browser();
    const others = await Promise.all(Array.from({ length: 40 }, () => rawGuest(port, address)));
    for (let n = 0; n < 5; n++) expect(await asks(link, key, ms, address)).toBe(200);
    expect(others.filter(({ socket }) => socket.closed).length).toBeLessThanOrEqual(13);
    for (const { socket } of others) socket.destroy();
  });

  test.each(delays)("a guest %i ms away gets in while many connect and hang up", async (ms) => {
    const link = share();
    const { key, port, address } = await opened(link);
    let refused = 0;
    let isBusy = true;
    const calls = Array.from({ length: 20 }, async () => {
      const from = browser().address;
      while (isBusy) {
        const { socket } = await rawGuest(port, from).catch(() => ({ socket: undefined }));
        await sleep(5);
        if (socket?.closed) refused++;
        socket?.destroy();
      }
    });
    await expect.poll(() => refused, { timeout: 5000 }).toBeGreaterThan(20);
    for (let n = 0; n < 10; n++) expect(await asks(link, key, ms, address)).toBe(200);
    for (let n = 0; n < 5; n++) expect(await asks(link, key, ms)).toBe(200);
    isBusy = false;
    await Promise.all(calls);
  });

  test.each(delays.flatMap((ms) => [true, false].map((reads) => ({ ms, reads }))))(
    "a new guest $ms ms away gets in while many ask for much, reading it: $reads",
    async ({ ms, reads }) => {
      const link = share();
      const { key, port, address } = await opened(link);
      const ask = `GET /page.mjs HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`.repeat(20);
      const from = Array.from({ length: 12 }, () => browser().address);
      let open: Socket[] = [];
      let isBusy = true;
      const visit = async () => {
        while (isBusy) {
          const visitors = from.map((localAddress) =>
            connect({ port, host: "127.0.0.1", localAddress }),
          );
          open = [...open.filter(({ closed }) => !closed), ...visitors];
          for (const socket of open.splice(0, open.length - 2 * fullDoor)) socket.destroy();
          for (const socket of visitors) {
            socket.on("error", () => {});
            socket.write(ask);
            if (reads) socket.resume();
            else socket.pause();
          }
          const programTookThem = asks(link, key, 0, address);
          await Promise.all([sleep(110), programTookThem]);
        }
      };
      const visits = visit();
      const statuses = [];
      const held = [];
      const full = performance.now() + 10_000;
      for (let n = 0; n < 15; n++) {
        while (host.connections < fullDoor - 4 && performance.now() < full) await sleep(5);
        held.push(host.connections);
        statuses.push(await asks(link, key, ms));
      }
      isBusy = false;
      await visits;
      for (const socket of open) socket.destroy();
      expect(statuses).toEqual(Array(15).fill(200));
      expect(Math.min(...held)).toBeGreaterThan(maxConnections - keptConnections - from.length);
    },
    20_000,
  );

  test("refuses a body where none belongs, and one that is too long, before it came", async () => {
    const { port } = browser();
    for (const [first, length] of [
      ["GET /", "Content-Length: 5"],
      ["GET /", "Transfer-Encoding: chunked"],
      ["POST /", "Content-Length: 5"],
      ["POST /open", "Content-Length: 40000"],
    ]) {
      const { socket, heard } = await rawGuest(port);
      socket.write(`${first} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n${length}\r\n\r\n`);
      await closed(socket);
      expect(heard()).toMatch(/^HTTP\/1\.1 400 /);
    }
  });

  test("one link holds few connections, and all of them end with it", async () => {
    const link = share();
    const other = share();
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    const ask = async (body: object) => {
      const { socket, heard } = await rawGuest(guest.port);
      const text = JSON.stringify({ key: guest.key, before: 9, ...body });
      socket.write(
        `POST /older HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\nOrigin: ${guest.origin}\r\n` +
          `Content-Type: application/json\r\nContent-Length: ${text.length}\r\n\r\n${text}`,
      );
      await expect.poll(heard).toContain("200 OK");
      return socket;
    };
    const beside = await ask({ id: other.id, key: (await opened(other)).key });
    const sockets = [];
    for (let n = 0; n < connectionsOfLink + 4; n++) sockets.push(await ask({ id: link.id }));
    const isOpen = sockets.map((socket) => () => !socket.closed);
    const open = () => isOpen.map((is) => is());
    await expect
      .poll(open)
      .toEqual([...Array<boolean>(5).fill(false), ...Array<boolean>(7).fill(true)]);
    expect(page.over).toBe(false);
    host.stop(link.id);
    await expect.poll(open).toEqual(Array(12).fill(false));
    await page.until(() => page.over);
    expect(beside.closed).toBe(false);
    beside.destroy();
  });

  test("tells a guest that the link ended also while many wrong tries come", async () => {
    const link = share();
    const guest = await opened(link);
    host.stop(link.id);
    const wrong = () =>
      browser()
        .post("/open", { id: link.id, secret: secretOf() })
        .then(
          () => true,
          () => false,
        );
    let isAnswered = true;
    for (let round = 0; isAnswered && round < 20; round++)
      isAnswered = (await Promise.all(Array.from({ length: 20 }, wrong))).every(Boolean);
    expect(isAnswered).toBe(false);
    expect((await guest.watch(link.id)).status).toBe(404);
  });
});

describe("the real program with fewer places", () => {
  const places = 40;
  const kept = 10;
  beforeEach(() =>
    serve((name, text) => {
      if (name !== "wire.mjs") return text;
      const few = text
        .replace("maxConnections = 256", `maxConnections = ${places}`)
        .replace("keptConnections = 96", `keptConnections = ${kept}`);
      expect(few).toContain(`maxConnections = ${places}`);
      expect(few).toContain(`keptConnections = ${kept}`);
      return few;
    }),
  );

  /** Connections from many addresses that say nothing, or one whole request each. */
  async function crowd(port: number, count: number, says = ""): Promise<Socket[]> {
    const sockets = [];
    for (let n = 0; n < count; n++) {
      sockets.push(connect({ port, host: "127.0.0.1", localAddress: `127.3.0.${1 + (n >> 3)}` }));
      const socket = sockets.at(-1) as Socket;
      socket.on("error", () => {});
      if (says) socket.write(says);
      socket.resume();
    }
    await sleep(200);
    return sockets;
  }

  test("a guest still gets in while others hold every connection and say nothing", async () => {
    const link = share();
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    const silent = await crowd(guest.port, 60);
    expect(host.connections).toBeLessThanOrEqual(places);
    expect(host.connections).toBeGreaterThan(places - kept - 5);
    const late = await opened(share());
    expect((await late.send("GET", "/")).statusCode).toBe(200);
    host.send({ kind: "items", link: link.id, items: [line(2, "Still live")], first: 1 });
    await page.has("Still live");
    for (const socket of silent) socket.destroy();
  });

  test.each(delays)(
    "a guest %i ms away gets in while strangers come and hold every place",
    async (ms) => {
      const link = share();
      const guest = await opened(link);
      const page = await guest.watch(link.id);
      const ask = `GET / HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\n\r\n`;
      const strangers = await crowd(guest.port, 60, ask);
      const timer = setInterval(() => {
        void crowd(guest.port, 1, ask).then((more) => strangers.push(...more));
      }, 50);
      for (let round = 0; round < 3; round++)
        expect(
          await Promise.all(Array.from({ length: 5 }, () => asks(link, guest.key, ms))),
        ).toEqual(Array(5).fill(200));
      clearInterval(timer);
      expect(page.over).toBe(false);
      for (const socket of strangers) socket.destroy();
    },
  );

  test("keeps places for the addresses of guests while strangers hold every other", async () => {
    const link = share();
    const guest = await opened(link);
    const wrong = `POST /open HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\n`;
    const pages = await crowd(guest.port, places - kept, wrong);
    const page = await guest.watch(link.id);
    await page.has("Hello");
    expect(host.connections).toBeGreaterThan(places - kept);
    expect(pages.filter(({ closed }) => closed).length).toBeLessThanOrEqual(1);
    for (const socket of pages) socket.destroy();
  });
});

describe("the real program with shorter times", () => {
  beforeEach(() =>
    serve((name, text) => {
      if (name !== "web.mjs") return text;
      const quick = text
        .replace("requestMs = 10_000", "requestMs = 300")
        .replace("betweenMs = 10_000", "betweenMs = 200")
        .replace("aliveMs = 20_000", "aliveMs = 100");
      expect(quick).toContain("requestMs = 300");
      expect(quick).toContain("betweenMs = 200");
      expect(quick).toContain("aliveMs = 100");
      return quick;
    }),
  );

  test("ends a request that comes byte by byte, and a connection that says nothing", async () => {
    const { port } = browser();
    const quiet = await rawGuest(port);
    const drip = await rawGuest(port);
    const text = `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX: ${"a".repeat(500)}`;
    let at = 0;
    const timer = setInterval(() => drip.socket.write(text[at++] ?? "a"), 20);
    await Promise.all([closed(quiet.socket), closed(drip.socket)]);
    clearInterval(timer);
    expect(drip.heard()).toBe("");
    const body = await rawGuest(port);
    body.socket.write(
      `POST /open HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: 900\r\n\r\n{`,
    );
    await closed(body.socket);
    expect(body.heard()).toBe("");
  });

  test("ends a connection that asks nothing more, and keeps one that watches", async () => {
    const link = share();
    const guest = await opened(link);
    const page = await guest.watch(link.id);
    const { socket, heard } = await rawGuest(guest.port);
    socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${guest.port}\r\n\r\n`);
    await closed(socket);
    expect(heard()).toContain("200 OK");
    await page.until(() => page.lines.filter(({ kind }) => kind === "alive").length > 6);
    expect(page.over).toBe(false);
  });
});

test("a guest who reads nothing any more is gone soon after the link, and the program stays", async () => {
  await serve((name, text) =>
    name === "web.mjs"
      ? text
          .replace("aliveMs = 20_000", "aliveMs = 20")
          .replace("maxPending = 1024 * 1024", "maxPending = 64 * 1024 * 1024")
      : text,
  );
  const link = share();
  const guest = await opened(link);
  const deaf = await rawGuest(guest.port);
  deaf.socket.write(watchOf(guest, link.id));
  await once(deaf.socket, "data");
  deaf.socket.pause();
  const connected = host.connections;
  for (let n = 2; n < 100; n++) {
    host.send({
      kind: "items",
      link: link.id,
      first: n,
      items: [line(n, `${n} ${"é".repeat(60_000)}`)],
    });
    await sleep(5);
  }
  await sleep(500);
  expect(host.connections).toBe(connected);
  const start = performance.now();
  host.stop(link.id);
  await expect.poll(() => host.connections, { timeout: 5000 }).toBeLessThan(connected);
  expect(performance.now() - start).toBeLessThan(2500);
  await sleep(200);
  expect(host.up).toBe(true);
  expect(launcher.pids).toHaveLength(1);
  deaf.socket.destroy();
});

function tellingWhatWaits(): Map<string, string> {
  const files = readProgram();
  const main = files.get("main.mjs") ?? "";
  const telling = main.replace(
    /control: \(message\) => follow\((message *)\),/,
    `control: (message) => {
      follow(message);
      const bytes = waiting.reduce((sum, { frame }) => sum + frame.length, 0);
      process.stderr.write(message.kind + " " + bytes + "\\n");
    },`,
  );
  expect(telling).not.toBe(main);
  return files.set("main.mjs", telling);
}

test("the end of a link passes the bytes for guests, and a cut connection takes its own along", async () => {
  let said = "";
  const program = plainLauncher(tellingWhatWaits, undefined, (text) => (said += text)).start();
  const waitingAfter = (kind: Order["kind"]) =>
    [...said.matchAll(/^(\w+) (\d+)$/gm)].flatMap(([, of, bytes]) =>
      of === kind ? [Number(bytes)] : [],
    );
  try {
    const link = idOf();
    program.stdin.write(controlFrame({ kind: "begin", origins: ["http://127.0.0.1:1"] }));
    const request = "GET /page.mjs HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n".repeat(20);
    for (let connection = 1; connection <= 150; connection++) {
      program.stdin.write(
        controlFrame({
          kind: "open",
          connection,
          address: `visitor ${connection}`,
          guest: false,
        }),
      );
      program.stdin.write(dataFrame(connection, Buffer.from(request)));
    }
    const isFull = () => {
      program.stdin.write(controlFrame({ kind: "ping", n: 1 }));
      return Math.max(0, ...waitingAfter("ping"));
    };
    await expect.poll(isFull, { timeout: 10_000 }).toBeGreaterThan(8 * 1024 * 1024);
    program.stdin.write(controlFrame({ kind: "stop", link }));
    program.stdin.write(controlFrame({ kind: "close", connection: 10 }));
    await expect.poll(() => waitingAfter("close").length, { timeout: 10_000 }).toBe(1);
    const sizes = new Map<number, number>();
    let isClosed = false;
    let bytes = 0;
    let before: number | undefined;
    const frames = new Frames(
      {
        control(message) {
          const answer = message as Answer;
          if (answer.kind === "stopped") before = bytes;
          if (answer.kind === "close" && answer.connection === 10) isClosed = true;
        },
        data(connection, piece) {
          sizes.set(connection, (sizes.get(connection) ?? 0) + piece.length);
          bytes += piece.length;
        },
      },
      maxAnswerBytes,
    );
    program.stdout.on("data", (chunk: Buffer) => frames.feed(chunk));
    await expect.poll(() => bytes, { timeout: 10_000 }).toBeGreaterThan(8 * 1024 * 1024);
    expect(before).toBeLessThan(1024 * 1024);
    await expect.poll(() => isClosed, { timeout: 10_000 }).toBe(true);
    await expect.poll(() => sizes.get(9), { timeout: 10_000 }).toBe(connectionWindow);
    expect(sizes.get(10) ?? 0).toBeLessThan(connectionWindow / 2);
  } finally {
    program.kill();
    await program.ended;
  }
}, 30_000);

test("the program ends the oldest stranger when each of them reads nothing of its answer", async () => {
  const program = plainLauncher().start();
  try {
    const places = maxConnections - keptConnections;
    const ended: number[] = [];
    let bytes = 0;
    const frames = new Frames(
      {
        control(message) {
          const answer = message as Answer;
          if (answer.kind === "close") ended.push(answer.connection);
        },
        data: (_connection, piece) => (bytes += piece.length),
      },
      maxAnswerBytes,
    );
    program.stdout.on("data", (chunk: Buffer) => frames.feed(chunk));
    program.stdin.write(controlFrame({ kind: "begin", origins: ["http://127.0.0.1:1"] }));
    const request = "GET /markdown.mjs HTTP/1.1\r\nHost: 127.0.0.1:1\r\n\r\n".repeat(20);
    const ask = (connection: number) => {
      const address = `stranger ${connection}`;
      program.stdin.write(controlFrame({ kind: "open", connection, address, guest: false }));
      program.stdin.write(dataFrame(connection, Buffer.from(request)));
    };
    for (let connection = 1; connection <= places; connection++) ask(connection);
    await expect.poll(() => bytes, { timeout: 10_000 }).toBe(places * connectionWindow);
    expect(ended).toEqual([]);
    ask(places + 1);
    await expect.poll(() => bytes).toBe((places + 1) * connectionWindow);
    expect(ended).toEqual([1]);
  } finally {
    program.kill();
    await program.ended;
  }
});

test("the program ends the oldest of the same address or /48 first, and no guest for a stranger", async () => {
  const program = plainLauncher().start();
  try {
    const ended: number[] = [];
    const frames = new Frames(
      {
        control(message) {
          const answer = message as Answer;
          if (answer.kind === "close") ended.push(answer.connection);
        },
        data: () => {},
      },
      maxAnswerBytes,
    );
    program.stdout.on("data", (chunk: Buffer) => frames.feed(chunk));
    let last = 0;
    const open = (count: number, more: { address?: string; wide?: string; guest?: boolean }) => {
      for (let n = 0; n < count; n++) {
        const connection = ++last;
        const address = `visitor ${connection}`;
        const order = { kind: "open" as const, connection, address, guest: false, ...more };
        program.stdin.write(controlFrame(order));
      }
    };
    const endedNow = async (count: number) => {
      await expect.poll(() => ended.length, { timeout: 5000 }).toBe(count);
      return ended.splice(0);
    };
    open(1, {});
    open(connectionsOfOne, { address: "one" });
    open(2, { address: "one" });
    expect(await endedNow(2)).toEqual([2, 3]);
    open(1, { wide: "wide", guest: true });
    const guest = last;
    open(connectionsOfWide - 1, { wide: "wide" });
    open(1, { wide: "wide" });
    expect(await endedNow(1)).toEqual([guest + 1]);
    open(connectionsOfWide - 1, { wide: "guests", guest: true });
    open(1, { wide: "guests", guest: true });
    expect(await endedNow(1)).toEqual([guest]);
    open(1, { wide: "guests" });
    expect(await endedNow(1)).toEqual([last]);
  } finally {
    program.kill();
    await program.ended;
  }
});
