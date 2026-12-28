import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { guestsSocketName, memberGreeting } from "../hub/program.ts";
import { cleanTitle, LentCopy } from "./lent-copy.ts";
import { burstBytes, bytesPerSecond, knownMs, LoanDesk } from "./loan-desk.ts";
import { loansGreeting, maxLoanLineBytes, silentMs, stalledMs } from "./loan-wire.ts";
import { maxCopyBytes, maxCopyItems, maxItemText } from "./program/wire.ts";
import { connectionsAtOnce } from "./share.ts";
import {
  deskId,
  lampId,
  LoanWorld,
  refused,
  session,
  settle,
  type Computer,
} from "./test-loans.ts";

const loan = "AAAAAAAAAAAAAAAA";
const about = { id: loan, session, name: "Kim", scope: "all", lasts: "day" } as const;
const dayMs = 24 * 60 * 60_000;

let root: string;
let world: LoanWorld;
let hub: Computer;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "whaleshark-desk-"));
  world = new LoanWorld(root);
  ({ hub } = world);
  world.lines.set(lampId, "a".repeat(32));
  world.lines.set(deskId, "b".repeat(32));
  await settle();
});
afterEach(async () => {
  await world.end();
  rmSync(root, { recursive: true, force: true });
});

type Stranger = Awaited<ReturnType<LoanWorld["stranger"]>>;

const copy = (more: object = {}) => ({
  is: "copy",
  loan,
  session,
  scope: "all",
  lasts: "day",
  left: dayMs,
  name: "AAAAAAAAAAAA",
  title: "Fly the kite",
  ...more,
});
const item = (n: number, text: string, more: object = {}) => ({
  n,
  kind: "answer",
  text,
  state: "done",
  ...more,
});
const items = (all: object[], more: object = {}) => ({
  is: "items",
  loan,
  items: all,
  first: 1,
  ...more,
});
const copied = { is: "copied", loan };

/** A computer that a link uses, played by the test. */
async function linked(computer = lampId, name = "Kim"): Promise<{ lamp: Stranger; id: string }> {
  const lamp = await world.stranger(computer);
  const made = hub.make(computer, { ...about, name } as never);
  await settle();
  lamp.say(copy(), items([item(1, "Up it goes")]), copied);
  const { link } = await made;
  await settle();
  return { lamp, id: link.id };
}

test("the hub says which loans it wants and who watches, and nothing else", async () => {
  const { lamp, id } = await linked();
  hub.program.say({ kind: "watching", link: id, count: 3 });
  await settle();
  hub.stopLink(id);
  await settle();
  expect(lamp.heard()).toEqual([
    '{"do":"want","loans":[]}',
    `{"do":"want","loans":[{"loan":"${loan}","watching":0}]}`,
    `{"do":"want","loans":[{"loan":"${loan}","watching":3}]}`,
    '{"do":"want","loans":[]}',
  ]);
});

const long = "x".repeat(maxItemText + 1);
test.each<[string, object | string]>([
  ["no JSON", "rubbish\n"],
  ["bytes that are no text", "\u0000\u0001\n"],
  ["an empty line", "\n"],
  ["a list", "[]\n"],
  ["another kind", { is: "links" }],
  ["an order for the program", { is: "stop", loan }],
  ["a word more", { ...copied, more: 1 }],
  ["a second copy", copy()],
  ["a second end of the copy", copied],
  ["an odd loan", { ...copied, loan: "../../etc" }],
  ["an item of another kind", items([item(2, "a", { kind: "html" })])],
  ["an item with its own number of changes", items([item(2, "a", { rev: 9 })])],
  ["a place below the first", items([item(0, "a")])],
  ["a place that is none", items([item(1.5, "a")])],
  ["a place past every count", items([item(2 ** 53, "a")])],
  ["a text over the limit", items([item(2, long)])],
  ["too many items", items(Array.from({ length: maxCopyItems + 1 }, (_, n) => item(n + 1, "")))],
  ["a title over the limit", { is: "title", loan, title: "x".repeat(401) }],
  ["a line over the limit", "x".repeat(maxLoanLineBytes + 1)],
  ["the greeting again", loansGreeting],
])("one bad message ends the line: %s", async (_name, message) => {
  const { lamp, id } = await linked();
  lamp.say(message, items([item(1, "Changed")]));
  await settle();
  expect(lamp.socket.closed).toBe(true);
  expect(hub.seen(id)).toMatchObject({ away: true, texts: ["Up it goes"] });
  expect(hub.state.links[0]?.problem).toMatch(/not connected/);
});

test.each(["", "{}\n", '{"loans":2}\n', '{"loans":1,"x":1}\n', '{"notices":[]}\n'])(
  "the first line has to be the right one: %j",
  async (greeting) => {
    const lamp = await world.stranger(lampId, greeting);
    lamp.say({ is: "here" });
    await settle();
    expect(lamp.heard()).toEqual([]);
    expect(lamp.socket.closed).toBe(true);
  },
);

test("a computer changes nothing of what another one lent, with its number or with its own", async () => {
  const { id } = await linked();
  const desk = await world.stranger(deskId);
  desk.say(
    copy({ name: "BBBBBBBBBBBB", title: "Mine now" }),
    items([item(1, "Changed")]),
    copied,
    { is: "title", loan, title: "Mine now" },
    { is: "over", loan },
  );
  await settle();
  expect(hub.seen(id)).toEqual({ title: "Fly the kite", away: false, texts: ["Up it goes"] });
  const line = world.lines.get(lampId);
  expect(world.computerOf(line!)).toBe(lampId);
  expect(hub.guests.noticeOf(deskId, loan)).toBeUndefined();
  expect(hub.guests.noticeOf(lampId, loan)).toMatchObject({ guest: loan });
});

test("a computer cannot make a link last longer, or be of another session than the person chose", async () => {
  const lamp = await world.stranger(lampId);
  const made = hub.make(lampId, { ...about, lasts: "hour" } as never);
  await settle();
  lamp.say(copy({ lasts: "hour", left: 7 * dayMs }), copied);
  expect((await made).link.until).toBe(world.clock.now() + 60 * 60_000);
  lamp.socket.destroy();
  const again = await world.stranger(lampId);
  const other = refused(() =>
    hub.make(lampId, { ...about, id: "BBBBBBBBBBBBBBBB", name: "Lee" } as never),
  );
  await settle();
  again.say(copy({ loan: "BBBBBBBBBBBBBBBB", session: "something-else" }), {
    ...copied,
    loan: "BBBBBBBBBBBBBBBB",
  });
  expect((await other)[1]).toMatch(/something else/);
});

test("odd text is cleaned as any text, and takes no long time", async () => {
  hub.secrets = ["kept-by-the-hub"];
  const { lamp, id } = await linked();
  lamp.say(
    items([
      item(2, "Turn \u202Eleft\u0007 \u0000now"),
      item(3, "kept-by-\u200bthe-hub kept-by-the-hub"),
      item(4, "a \ud800 b"),
    ]),
    { is: "title", loan, title: "A\u202E title\nof two lines" },
  );
  await settle();
  expect(hub.seen(id)).toMatchObject({
    title: "A title of two lines",
    texts: ["Up it goes", "Turn left now", "kept-by-\u200bthe-hub [secret]", "a  b"],
  });
});

const cleaning = () => ({
  hider: { hide: (text: string) => text },
  around: { folders: [], home: "/home/1" },
});

test("a copy stays within the limits of a copy, whatever is sent", () => {
  const held = new LentCopy("AAAAAAAAAAAA", cleaning());
  let n = 0;
  for (let round = 0; round < 100; round++) {
    const { first } = held.take({
      items: Array.from({ length: 50 }, () => ({
        n: ++n,
        kind: "answer",
        text: "x".repeat(2000),
        state: "done",
      })),
      first: 1,
    });
    expect(first).toBeGreaterThan(0);
  }
  const { items: all, first } = held.all;
  expect(all.length).toBeLessThanOrEqual(maxCopyItems);
  expect(all.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(maxCopyBytes);
  expect(all.at(-1)?.n).toBe(5000);
  expect(all.every((each) => each.n >= first)).toBe(true);
  const back = held.take({ items: [{ n: 1, kind: "answer", text: "x", state: "done" }], first: 1 });
  expect(back).toEqual({ items: [], first });
  const last = held.take({ items: [], first: 0x7fff_ffff });
  expect(last.items).toEqual([]);
  expect(held.all.items).toEqual([]);
});

test("a title of any length and kind becomes one short line", () => {
  expect(cleanTitle(" \n\t", cleaning())).toBe("");
  expect(cleanTitle("x".repeat(400), cleaning())).toHaveLength(200);
});

test("a computer that says nothing for a minute is taken for gone", async () => {
  const { lamp, id } = await linked();
  await world.pass(silentMs - 1000);
  lamp.say({ is: "here" });
  await settle();
  await world.pass(silentMs - 1000);
  expect(hub.seen(id)?.away).toBe(false);
  await world.pass(1000);
  expect(hub.seen(id)?.away).toBe(true);
  expect(lamp.socket.closed).toBe(true);
});

test("a computer that reads nothing is cut off, and little waits for it until then", async () => {
  const log: string[] = [];
  const more = {
    dataDir: join(root, "desk"),
    clock: world.clock,
    log: (line: string) => log.push(line),
    computerOf: () => lampId,
    cleaning: cleaning(),
  };
  mkdirSync(more.dataDir);
  const desk = new LoanDesk(more);
  await desk.open(true);
  const lent = desk.borrow({ computer: lampId, loan }, { ...about, told: false });
  const lamp = connect(join(more.dataDir, guestsSocketName));
  lamp.on("error", () => {});
  lamp.write(memberGreeting("a".repeat(32)) + loansGreeting);
  lamp.pause();
  await settle();
  for (let count = 0; count < 50_000; count++) {
    lent.watching = count % 4;
    if (count % 1000 === 0) await settle(1);
  }
  for (let left = 0; left <= stalledMs; left += stalledMs / 4) {
    lamp.write('{"is":"here"}\n');
    await settle(10);
    world.clock.advance(stalledMs / 4);
  }
  expect(log.at(-1)).toMatch(/took no answer/);
  let read = 0;
  lamp.on("data", (chunk: Buffer) => (read += chunk.length));
  await settle(100);
  expect(read).toBeLessThan(1024 * 1024);
  await desk.stop();
});

test("a computer that leaves the hub is cut off with the next word it says", async () => {
  const { lamp, id } = await linked();
  world.lines.delete(lampId);
  lamp.say({ is: "here" });
  await settle();
  expect(lamp.socket.closed).toBe(true);
  expect(hub.seen(id)?.away).toBe(true);
});

test("a new line of a computer takes the place of the one before", async () => {
  const { lamp, id } = await linked();
  const next = await world.stranger(lampId);
  expect(lamp.socket.closed).toBe(true);
  expect(hub.seen(id)?.away).toBe(true);
  next.say(copy({ name: "BBBBBBBBBBBB" }), items([item(1, "Another copy")]));
  await settle();
  expect(hub.seen(id)).toMatchObject({ away: true, texts: ["Up it goes"] });
  next.say(copied);
  await settle();
  expect(hub.seen(id)).toMatchObject({ away: false, texts: ["Another copy"] });
});

/** A long text without words, because cleaning one takes the hub longer with every word. */
const wordless = ". ".repeat(30_000);

/** How many bytes of long items the hub takes of a computer, while the hub's clock stands still. */
async function taken(lamp: Stranger, id: string, from: number): Promise<number> {
  const lines = Array.from(
    { length: Math.ceil((2 * burstBytes) / wordless.length) },
    (_, n) => `${JSON.stringify(items([item(from + n, wordless)]))}\n`,
  );
  lamp.say(...lines);
  let newest = -1;
  for (;;) {
    const orders = hub.program.orderOf("items").filter(({ link }) => link === id);
    const now = Math.max(from - 1, ...orders.flatMap((order) => order.items.map(({ n }) => n)));
    if (now === newest) return (now - from + 1) * lines[0]!.length;
    newest = now;
    await settle(200);
  }
}

test("each computer has its own share, and a new line brings no new one", async () => {
  const { lamp, id } = await linked();
  const first = await taken(lamp, id, 10);
  expect(first).toBeGreaterThan(burstBytes * 0.9);
  expect(first).toBeLessThan(burstBytes + 256 * 1024);

  const { lamp: desk, id: next } = await linked(deskId, "Lee");
  desk.say(items([item(2, "On time")]));
  await settle();
  expect(hub.seen(next)).toMatchObject({ texts: ["Up it goes", "On time"], away: false });

  lamp.socket.destroy();
  await settle();
  const again = await world.stranger(lampId);
  again.say(copy());
  expect(await taken(again, id, 10_000)).toBeLessThan(256 * 1024);
  await world.pass(4000);
  const orders = hub.program.orderOf("items").filter(({ link }) => link === id);
  expect(orders.at(-1)?.items[0]?.n).toBeGreaterThan(10_000 + (2 * bytesPerSecond) / 60_000);
  expect(orders.at(-1)?.items[0]?.n).toBeLessThan(10_000 + (6 * bytesPerSecond) / 60_000);
}, 20_000);

test("a loan that is over before its link stands makes no link", async () => {
  const lamp = await world.stranger(lampId);
  const made = refused(() => hub.make(lampId, about as never));
  await settle();
  lamp.socket.write(
    [copy(), items([item(1, "Up it goes")]), copied, { is: "over", loan }]
      .map((message) => `${JSON.stringify(message)}\n`)
      .join(""),
  );
  expect((await made)[1]).toMatch(/does not lend this session any more/);
  expect(hub.state.links).toEqual([]);
  expect(JSON.stringify(hub.program.orders)).not.toContain("Up it goes");
});

/** Lines one after the other, each with an item in the first bytes it brings. Gives those shown. */
async function broughtBy(lines: number, id: string): Promise<number[]> {
  for (let n = 0; n < lines; n++) {
    const begin = [copy(), items([item(50_000 + n, wordless)])].map((one) => JSON.stringify(one));
    const next = await world.stranger(lampId, `${loansGreeting}${begin.join("\n")}\n`);
    next.say(copied);
    await settle(5);
    next.socket.destroy();
  }
  await settle(100);
  const orders = hub.program.orderOf("items").filter(({ link }) => link === id);
  const places = orders.flatMap((order) => order.items.map(({ n }) => n));
  return [...new Set(places.filter((n) => n >= 50_000))];
}

test("a computer that opens line after line is read a few times and then waits", async () => {
  const { id } = await linked();
  expect(await broughtBy(30, id)).toHaveLength(connectionsAtOnce - 1);
});

test("a computer that used up its share brings nothing with the first bytes of a new line", async () => {
  const { lamp, id } = await linked();
  await taken(lamp, id, 10);
  expect(await broughtBy(2, id)).toEqual([]);
});

test("lines that come and go are read one in five seconds after the first few, and logged once a minute", async () => {
  const { lamp } = await linked();
  lamp.socket.destroy();
  await settle();
  const changes = () => hub.program.orderOf("away").length;
  const before = changes();
  const secondMs = 1000;
  for (let n = 0; n < 60; n++) {
    const next = await world.stranger(lampId);
    next.say(copy({ name: `BBBBBBBBBB${10 + n}` }), copied, "rubbish\n");
    world.clock.advance(secondMs);
    await settle(10);
  }
  expect(changes() - before).toBeLessThanOrEqual(2 * (60 / 5 + connectionsAtOnce + 1));
  expect(hub.log.filter((line) => line.includes("lends sessions")).length).toBeLessThanOrEqual(2);
  expect(hub.log.filter((line) => line.includes("connected to lend")).length).toBeLessThanOrEqual(
    2,
  );
});

test("a computer whose line in the key file was removed is cut off, whatever it sends", async () => {
  const { lamp, id } = await linked();
  world.lines.delete(lampId);
  for (let n = 2; n < 6; n++) {
    lamp.say(items([item(n, "More")]));
    await world.pass(knownMs / 4);
  }
  expect(lamp.socket.closed).toBe(true);
  expect(hub.seen(id)?.away).toBe(true);
});
