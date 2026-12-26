import { EventEmitter } from "node:events";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { startSsh } from "../hub/courier.ts";
import { hubGuestsWord, hubTakeLine } from "../hub/program.ts";
import { TestClock } from "../test-sessions.ts";
import { LoanLine, pausesMs, restMs } from "./loan-line.ts";
import { hereMs, loansGreeting, maxLoanLineBytes, stalledMs, type LoanWant } from "./loan-wire.ts";
import { settle } from "./test-loans.ts";

/** Stands in for `ssh`, with a hub on the other side that the test plays. */
class PlayedSsh extends EventEmitter {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  written = "";
  isReading = true;
  isEnded = false;
  readonly stdin = new Writable({
    highWaterMark: 1024,
    write: (chunk: Buffer, _encoding, done) => {
      this.written += chunk.toString();
      if (this.isReading) done();
    },
    final: (done) => {
      this.isEnded = true;
      done();
    },
  });

  end(): void {
    this.emit("close", 255);
  }
}

let clock: TestClock;
let started: { word: string; ssh: PlayedSsh }[];
let wants: LoanWant[];
let log: string[];
let line: LoanLine;
let ended: number;
let order: string[];
let addresses: { address: string; port: number }[];

beforeEach(() => {
  clock = new TestClock();
  started = [];
  wants = [];
  log = [];
  ended = 0;
  order = [];
  addresses = [{ address: "192.0.2.1", port: 22 }];
  line = new LoanLine({
    clock,
    log: (text) => log.push(text),
    way: () => ({ user: "sam", folder: "/", addresses }),
    wanted: (want) => wants.push(want),
    ready: () => {},
    ended: () => {
      ended++;
      order.push("ended");
    },
    slept: () => order.push("slept"),
    changed: () => {},
    random: () => 0.5,
    start: ((...[, , , word, options]: Parameters<typeof startSsh>) => {
      const ssh = new PlayedSsh();
      started.push({ word, ssh });
      options?.signal?.addEventListener("abort", () => ssh.end(), { once: true });
      return ssh;
    }) as unknown as typeof startSsh,
  });
});
afterEach(() => line.stop());

const ssh = () => started.at(-1)!.ssh;
async function begin(): Promise<void> {
  line.use(true);
  clock.advance(0);
  await settle(5);
}
async function open(): Promise<void> {
  await begin();
  ssh().stdout.write(hubTakeLine("open"));
  await settle(5);
}
const loan = "AAAAAAAAAAAAAAAA";
const want = (loans: object[]) => `${JSON.stringify({ do: "want", loans })}\n`;

test("it asks the hub for one word and says what it is before anything else", async () => {
  await open();
  expect(started.map(({ word }) => word)).toEqual([hubGuestsWord]);
  expect(ssh().written).toBe(loansGreeting);
  expect(line.state).toBe("open");
  ssh().stdout.write(want([{ loan, watching: 2 }]));
  await settle(5);
  expect(wants).toEqual([{ do: "want", loans: [{ loan, watching: 2 }] }]);
});

test.each<[string, string]>([
  ["another order", '{"do":"copy","session":"00000000-0000-4000-8000-000000000001"}\n'],
  ["a session with a loan", want([{ loan, watching: 0, session: "s1" }])],
  ["more time", want([{ loan, watching: 0, lasts: "week" }])],
  ["a word more", `${JSON.stringify({ do: "want", loans: [], all: true })}\n`],
  ["an odd number of a loan", want([{ loan: "*", watching: 0 }])],
  ["more who watch than can", want([{ loan, watching: 4 }])],
  ["too many loans", want(Array.from({ length: 41 }, () => ({ loan, watching: 0 })))],
  ["no JSON", "rubbish\n"],
  ["a line over the limit", "x".repeat(maxLoanLineBytes + 1)],
])("a hub that sends %s gets no further", async (_name, text) => {
  await open();
  ssh().stdout.write(text + want([{ loan, watching: 0 }]));
  await settle(5);
  expect(wants).toEqual([]);
  expect(line.state).toBe("failed");
  expect(ended).toBe(1);
  expect(line.canTake).toBe(false);
});

test("a hub that sends without a pause is read slowly, and nothing piles up here", async () => {
  await open();
  const text = Buffer.from(want([{ loan, watching: 1 }]).repeat(20_000));
  for (let at = 0; at < text.length; at += 64 * 1024)
    ssh().stdout.write(text.subarray(at, at + 64 * 1024));
  await settle(100);
  const first = wants.length;
  expect(first).toBeLessThan(6000);
  await settle(100);
  expect(wants.length).toBe(first);
});

test("a hub that takes nothing is cut off, and until then no more is given to it", async () => {
  await open();
  ssh().isReading = false;
  let sent = 0;
  while (line.canTake && sent < 1000) {
    line.send({ is: "title", loan, title: "x".repeat(200) });
    sent++;
  }
  expect(sent).toBeLessThan(20);
  clock.advance(stalledMs);
  await settle(5);
  expect(line.state).toBe("unreachable");
  expect(log.join()).toMatch(/took nothing/);
  clock.advance(pausesMs[0]!);
  await settle(5);
  expect(started).toHaveLength(2);
});

test("it says that it is there, and begins again after the computer slept", async () => {
  await open();
  clock.advance(hereMs);
  await settle(5);
  expect(ssh().written).toBe(`${loansGreeting}{"is":"here"}\n`);
  clock.jump(60 * 60_000);
  clock.advance(hereMs);
  await settle(5);
  expect(started).toHaveLength(2);
  expect(ended).toBe(1);
  expect(order).toEqual(["slept", "ended"]);
});

test.each([
  ["invalid", "old", restMs],
  ["gone", "gone", restMs],
  ["not-running", "not-running", pausesMs[0]!],
] as const)("a hub that answers %s is tried again after its pause", async (says, state, pause) => {
  await begin();
  ssh().stdout.write(hubTakeLine(says));
  await settle(5);
  ssh().end();
  await settle(5);
  expect(line.state).toBe(state);
  clock.advance(pause - 1);
  expect(started).toHaveLength(1);
  clock.advance(1);
  expect(started).toHaveLength(2);
});

test("an end lets the hub read what was said, and a new begin is not taken down by it", async () => {
  await open();
  const before = ssh();
  line.send({ is: "over", loan });
  line.use(false);
  await settle(5);
  expect(before.written).toContain('"is":"over"');
  expect(before.isEnded).toBe(true);
  await open();
  before.end();
  await settle(5);
  clock.advance(5000);
  await settle(5);
  expect(line.state).toBe("open");
  expect(started).toHaveLength(2);
});

test("a person who lends does not wait for the end of a pause", async () => {
  await begin();
  ssh().end();
  await settle(5);
  expect(line.state).toBe("unreachable");
  line.use(true, { soon: true });
  clock.advance(0);
  expect(started).toHaveLength(2);
});

test.each([
  ["and the other one is silent", false, pausesMs[0]!],
  ["and at the other one too", true, restMs],
])("another computer at one address of the hub, %s", async (_name, isOtherToo, pause) => {
  addresses = ["10.98.7.1", "100.99.98.97"].map((address) => ({ address, port: 22 }));
  await begin();
  const end = async (says: string) => {
    ssh().stderr.write(says);
    await settle(5);
    ssh().end();
    await settle(5);
  };
  await end("Host key verification failed.\n");
  await end(isOtherToo ? "Host key verification failed.\n" : "");
  if (!isOtherToo) await end("");
  const tries = started.length;
  expect(line.state).toBe("other-key");
  clock.advance(pause - 1);
  expect(started).toHaveLength(tries);
  clock.advance(1);
  expect(started).toHaveLength(tries + 1);
});

test("joining again keeps an open line to guests", async () => {
  await open();
  line.startOver();
  expect(line.state).toBe("open");
  expect(ended).toBe(0);
});
