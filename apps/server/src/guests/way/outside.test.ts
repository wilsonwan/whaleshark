import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { errorCode, type GuestsOutside } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { MethodError } from "../../method-error.ts";
import { memoryDatabase } from "../../test-connection.ts";
import { TestClock } from "../../test-sessions.ts";
import type { OutsideAudience, WayOrder } from "./wire.ts";
import {
  crowdOfStrangers,
  noPageMs,
  oldAfterMs,
  Outside,
  pauses,
  slowCertificateMs,
  stepEveryMs,
} from "./outside.ts";
import { proofEveryMs, unansweredVisits, visitAgainMs } from "./proof.ts";
import { OutsideStore } from "./store.ts";
import {
  goodProof,
  playedSource,
  playedWay,
  wayAt,
  wayName,
  type PlayedWay,
  type PlayedWayLauncher,
} from "./test-way.ts";
import { lastEnds, shutSteps, shutStops, takenText, texts } from "./texts.ts";

const dayMs = 24 * 60 * 60_000;
let db: DatabaseSync;
let store: OutsideStore;
let clock: TestClock;
let launcher: PlayedWayLauncher;
let source: ReturnType<typeof playedSource>;
let outside: Outside;
let folder: string;
let words: Map<string, string>;
let entrances: { audience: OutsideAudience; isOpen: boolean }[];
let turnedAway: number;
let reaches: boolean | undefined;
let moves: number;
let turns: boolean[];
let states: GuestsOutside[];
let log: string[];

beforeEach(() => {
  db = memoryDatabase();
  store = new OutsideStore(db);
  clock = new TestClock();
  source = playedSource();
  words = new Map();
  entrances = [];
  turnedAway = moves = 0;
  reaches = true;
  turns = [];
  states = [];
  log = [];
  folder = join(mkdtempSync(join(tmpdir(), "outside-")), "own");
  launcher = playedWay(
    (ask) => words.get(ask),
    () => clock.now(),
  );
  outside = again();
  outside.page(true);
});
/** Such as after a start of the server. */
const again = () =>
  new Outside({
    store,
    source,
    launcher,
    clock,
    log: (line) => log.push(line),
    places: { own: folder, proof: join(folder, "..", "proof") },
    entrance(audience) {
      const entrance = { audience, isOpen: true };
      entrances.push(entrance);
      return { arrived: () => entrance.isOpen, end: () => void (entrance.isOpen = false) };
    },
    expect: ({ ask, word }) => words.set(ask, word),
    takeTurnedAway: () => turnedAway,
    ask: async () => reaches,
    moved: () => moves++,
    turned: (isOpen) => turns.push(isOpen),
    changed: () => states.push(outside.state),
  });
afterEach(() => {
  outside.stop();
  db.close();
  rmSync(join(folder, ".."), { recursive: true, force: true });
});

const settle = () => sleep(15);
const way = () => launcher.ways.at(-1) as PlayedWay;
const opens = () => way().orderOf("open");

/** Lets time pass in steps, as a program that runs has to answer in between. */
async function pass(ms: number): Promise<void> {
  const step = ms > 15 * 60_000 ? ms : 9000;
  for (let left = ms; left > step; left -= step) {
    clock.advance(step);
    await sleep(1);
  }
  clock.advance(ms % step || Math.min(ms, step));
  await settle();
}

/** A person chose it, signed in before and agrees to the name. */
async function open(to: OutsideAudience = "anyone"): Promise<void> {
  outside.choose(to);
  await settle();
  outside.choose(to, wayName);
  await settle();
  expect(outside.state).toMatchObject({ to, is: "on", name: wayName });
}

test("nothing runs and nothing is fetched until a person chooses it", async () => {
  source.there = false;
  expect(outside.state).toEqual({ to: "here", is: "off", notes: [], signedIn: false });
  outside.want();
  outside.lookAgain();
  expect(await outside.ready()).toBeUndefined();
  await settle();
  expect(launcher.ways).toEqual([]);
  expect(source.fetched).toBe(0);
  expect(outside.origin).toBeUndefined();
});

test("a person signs in, has the device approved, agrees to the name, and it opens", async () => {
  source.there = false;
  launcher.network.isSignedIn = false;
  outside.choose("anyone");
  expect(outside.state).toMatchObject({ is: "busy", text: texts.fetching });
  await settle();
  expect(source.fetched).toBe(1);
  expect(outside.state).toMatchObject({
    is: "step",
    text: texts.signIn,
    link: "https://login.tailscale.com/a/example",
    signedIn: false,
  });
  way().state("approval", { link: "https://login.tailscale.com/admin/machines" });
  await settle();
  expect(outside.state).toMatchObject({ is: "step", text: texts.approval });
  way().runs();
  await settle();
  expect(outside.state).toMatchObject({ is: "step", text: texts.confirm, confirm: wayName });
  expect(outside.origin).toBeUndefined();
  expect(opens()).toEqual([]);
  outside.choose("anyone", wayName);
  expect(outside.origin).toBe(wayAt(443));
  await settle();
  expect(opens()).toEqual([{ kind: "open", n: 1, to: "anyone", name: wayName }]);
  expect(outside.state).toMatchObject({ is: "on", notes: [] });
  expect(turns).toEqual([true]);
});

test("the program has to prove itself on a file that is there", async () => {
  outside.choose("network");
  await settle();
  const [order] = way().orderOf("prove");
  expect(order?.home).not.toContain(folder);
  expect(existsSync(join(order?.home ?? "", "secret"))).toBe(true);
});

test("a name that is not the one shown is not agreed to", async () => {
  outside.choose("anyone");
  await settle();
  for (const [to, name] of [
    ["anyone", "other.kite.ts.net"],
    ["network", wayName],
  ] as const) {
    let code: unknown;
    try {
      outside.choose(to, name);
    } catch (error) {
      code = error instanceof MethodError && error.code;
    }
    expect(code).toBe(errorCode.conflict);
  }
  expect(opens()).toEqual([]);
  expect(outside.state).toMatchObject({ to: "anyone", is: "step" });
});

test("nobody is let in before the look and the visit were right", async () => {
  const held: WayOrder[] = [];
  launcher.network.play = (order) => {
    if (order.kind !== "look" && order.kind !== "visit") return false;
    held.push(order);
    return true;
  };
  outside.choose("network");
  await settle();
  outside.choose("network", wayName);
  await settle();
  expect(outside.state).toMatchObject({ is: "busy", text: texts.checking });
  expect(held).toEqual([{ kind: "look", n: 1 }]);
  way().say({ kind: "connection", connection: 1, address: "100.64.0.9", own: false });
  way().say({ kind: "connection", connection: 2, address: "100.64.0.1", own: true });
  await settle();
  expect(way().orderOf("close")).toEqual([{ kind: "close", connection: 1 }]);
  way().say({ kind: "serves", n: 1, to: "network", port: 443, exact: true });
  await settle();
  expect(outside.state.is).toBe("busy");
  const word = [...words.values()].at(-1);
  const got = Buffer.from(`HTTP/1.1 200 OK\r\n\r\n${word}`).toString("base64");
  way().say({ kind: "visited", n: 2, got });
  await settle();
  expect(outside.state.is).toBe("on");
  way().say({ kind: "connection", connection: 3, address: "100.64.0.9", own: false });
  await settle();
  expect(way().orderOf("close")).toHaveLength(1);
});

test.each([
  ["serves more than its port", { exact: false }],
  ["serves other people", { to: "anyone", exact: true }],
  ["serves another port", { port: 8443, exact: true }],
])("a device that %s is closed at once, and tried again with growing pauses", async (_, serves) => {
  await open("network");
  launcher.network.serves = serves;
  await pass(proofEveryMs);
  expect(launcher.ways[0]?.killed).toBe(true);
  expect(entrances.every(({ isOpen }) => !isOpen)).toBe(true);
  expect(outside.state).toMatchObject({ is: "busy", text: texts.notRight });
  expect(turns).toEqual([true, false]);
  for (const pause of pauses) await pass(pause);
  expect(outside.state).toMatchObject({ is: "stopped", text: texts.tooOften });
  const count = launcher.ways.length;
  await pass(dayMs);
  expect(launcher.ways).toHaveLength(count);
  launcher.network.serves = { exact: true };
  outside.lookAgain();
  await settle();
  expect(outside.state.is).toBe("on");
});

test("a visit that finds another page is made twice more, and then it closes", async () => {
  await open();
  const answer = (text: string) => ({ got: Buffer.from(text).toString("base64") });
  launcher.network.visited = () => answer("HTTP/1.1 200 OK\r\n\r\nanother page");
  await pass(proofEveryMs);
  expect(way().orderOf("visit")).toHaveLength(2);
  expect(outside.state.is).toBe("on");
  await pass(visitAgainMs);
  expect(outside.state.is).toBe("on");
  await pass(visitAgainMs);
  expect(way().orderOf("visit")).toHaveLength(4);
  expect(outside.state).toMatchObject({ is: "busy", text: texts.notRight });
  expect(way().killed).toBe(true);
});

test("one visit that fails is no reason to close", async () => {
  await open();
  const { visited } = launcher.network;
  launcher.network.visited = () => ({ problem: "unanswered" });
  await pass(proofEveryMs);
  launcher.network.visited = visited;
  await pass(visitAgainMs);
  await pass(60_000);
  expect(outside.state.is).toBe("on");
  expect(launcher.ways).toHaveLength(1);
});

test("a visit that only gets no answer is made more often while it is open", async () => {
  await open();
  const { visited } = launcher.network;
  launcher.network.visited = () => ({ problem: "unanswered" });
  await pass(proofEveryMs);
  for (let more = 1; more < unansweredVisits - 1; more++) await pass(visitAgainMs);
  expect(way().orderOf("visit")).toHaveLength(unansweredVisits);
  expect(outside.state.is).toBe("on");
  launcher.network.visited = visited;
  await pass(visitAgainMs);
  expect(outside.state.is).toBe("on");
  expect(launcher.ways).toHaveLength(1);

  launcher.network.visited = () => ({ problem: "unreachable" });
  await pass(proofEveryMs);
  for (let more = 1; more < unansweredVisits; more++) await pass(visitAgainMs);
  expect(outside.state).toMatchObject({ is: "busy", text: texts.notRight });
});

test.each(["certificate", "shut"])(
  "a visit that ends with %s closes after three",
  async (problem) => {
    await open();
    launcher.network.visited = () => ({ problem: "unanswered" });
    await pass(proofEveryMs);
    await pass(visitAgainMs);
    expect(outside.state.is).toBe("on");
    launcher.network.visited = () => ({ problem });
    await pass(visitAgainMs);
    expect(outside.state).toMatchObject({ is: "busy", text: texts.notRight });
  },
);

test("each visit asks for a word of its own", async () => {
  await open();
  await pass(proofEveryMs);
  const asks = way()
    .orderOf("visit")
    .map(({ ask }) => ask);
  expect(asks).toHaveLength(2);
  expect(new Set(asks).size).toBe(2);
});

test.each(Object.keys(goodProof))("a program that could %s is ended for good", async (name) => {
  launcher.network.proof = { ...goodProof, [name]: "worked" };
  outside.choose("anyone");
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: lastEnds.unproven });
  expect(way().kinds()).toEqual(["prove"]);
  await pass(dayMs);
  expect(launcher.ways).toHaveLength(1);
});

test.each([
  ["https", shutSteps.https],
  ["funnel", shutSteps.funnel],
  ["port", shutSteps.port],
])(
  "without %s the person is shown where to allow it, and it goes on by itself",
  async (why, text) => {
    launcher.network.refusal = { why, link: "https://login.tailscale.com/admin/dns" };
    outside.choose("anyone");
    await settle();
    outside.choose("anyone", wayName);
    await settle();
    expect(outside.state).toMatchObject({
      is: "step",
      text,
      link: "https://login.tailscale.com/admin/dns",
    });
    await pass(stepEveryMs);
    expect(outside.state.is).toBe("step");
    launcher.network.refusal = undefined;
    await pass(stepEveryMs);
    expect(outside.state.is).toBe("on");
  },
);

test("what is taken away while it is open closes it at once", async () => {
  await open();
  launcher.network.refusal = { why: "funnel", link: "https://login.tailscale.com/admin/acls" };
  way().about("shut", { why: "funnel", link: "https://login.tailscale.com/admin/acls" });
  await settle();
  expect(entrances[0]?.isOpen).toBe(false);
  expect(outside.state).toMatchObject({ is: "step", text: shutSteps.funnel });
  expect(turns).toEqual([true, false]);
});

test.each([
  ["old", shutStops.old],
  ["serves", shutStops.serves],
])(
  "a program that shuts because of %s stays closed until a person looks again",
  async (why, text) => {
    await open();
    way().about("shut", { why });
    await settle();
    expect(outside.state).toMatchObject({ is: "stopped", text });
    outside.want();
    await pass(dayMs);
    expect(launcher.ways).toHaveLength(1);
    outside.lookAgain();
    await settle();
    expect(outside.state.is).toBe("on");
  },
);

test("a sign-in that ended is not renewed by itself", async () => {
  await open();
  launcher.network.isSignedIn = false;
  way().state("signed-out");
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: texts.signedOut, signedIn: false });
  expect(way().kinds()).not.toContain("sign-in");
  outside.want();
  await pass(dayMs);
  expect(launcher.ways).toHaveLength(1);
  outside.lookAgain();
  await settle();
  expect(outside.state).toMatchObject({ is: "step", text: texts.signIn });
});

test("looking again while it is open does not allow a sign-in later", async () => {
  await open();
  outside.lookAgain();
  await settle();
  way().state("signed-out");
  await settle();
  expect(way().kinds()).not.toContain("sign-in");
});

test("another name ends the address, and the person has to agree to the new one", async () => {
  await open();
  const before = moves;
  way().runs({ name: "whaleshark-guests-1.kite.ts.net" });
  way().about("shut", { why: "name" });
  await settle();
  expect(outside.origin).toBeUndefined();
  expect(moves).toBe(before + 1);
  expect(entrances[0]?.isOpen).toBe(false);
  const step = {
    is: "step",
    text: texts.otherName,
    confirm: "whaleshark-guests-1.kite.ts.net",
  };
  expect(outside.state).toMatchObject(step);
  expect(states.filter((state) => state.is === "on" && state.name === undefined)).toEqual([]);
  await pass(stepEveryMs);
  expect(outside.state).toMatchObject(step);
  expect(opens()).toHaveLength(1);
  outside.choose("anyone", "whaleshark-guests-1.kite.ts.net");
  await settle();
  expect(outside.origin).toBe("https://whaleshark-guests-1.kite.ts.net");
  expect(opens().at(-1)?.name).toBe("whaleshark-guests-1.kite.ts.net");
});

test("a port that is not 443 is part of the address", async () => {
  launcher.network.port = 8443;
  await open();
  expect(outside.origin).toBe(wayAt(8443));
  const again = new OutsideStore(db);
  expect(again.choice).toMatchObject({ to: "anyone", name: wayName, port: 8443 });
});

test("the network instead of anyone needs no new name and lets in nobody else", async () => {
  await open("anyone");
  const { origin } = outside;
  outside.choose("network");
  expect(entrances[0]?.isOpen).toBe(false);
  await settle();
  expect(outside.origin).toBe(origin);
  expect(opens().map(({ to }) => to)).toEqual(["anyone", "network"]);
  expect(entrances.map(({ audience }) => audience)).toEqual(["anyone", "network"]);
  expect(outside.state).toMatchObject({ to: "network", is: "on" });
});

test("an answer to a choice of before opens nothing", async () => {
  await open("anyone");
  launcher.network.play = (order) => order.kind === "open";
  outside.choose("network");
  way().say({ kind: "opened", n: 1, to: "network", name: wayName, port: 443 });
  await settle();
  expect(entrances).toHaveLength(1);
  expect(outside.state.is).toBe("busy");
});

test("a word about an order of before closes nothing", async () => {
  await open("anyone");
  outside.choose("network");
  await settle();
  way().say({ kind: "shut", n: 1, why: "funnel" });
  way().say({ kind: "page", n: 1, link: "https://login.tailscale.com/f/funnel" });
  await settle();
  expect(outside.state).toMatchObject({ to: "network", is: "on" });
});

test("a better page for a step takes the place of the first, and stays", async () => {
  launcher.network.refusal = { why: "funnel", link: "https://login.tailscale.com/admin/acls" };
  outside.choose("anyone");
  await settle();
  outside.choose("anyone", wayName);
  await settle();
  const link = "https://login.tailscale.com/f/funnel";
  way().about("page", { link });
  await settle();
  expect(outside.state).toMatchObject({ is: "step", text: shutSteps.funnel, link });
  await pass(stepEveryMs);
  expect(opens()).toHaveLength(2);
  expect(outside.state).toMatchObject({ is: "step", link });
});

test("a device whose name is none is not shown as open", async () => {
  await open();
  way().state("starting");
  way().about("shut", { why: "name" });
  await settle();
  expect(outside.state).toMatchObject({ is: "busy", text: texts.connecting });
  expect(turns).toEqual([true, false]);
});

test("a clock that is wrong is named as the reason", async () => {
  launcher.network.built = clock.now() + dayMs;
  launcher.network.refusal = { why: "old" };
  outside.choose("anyone");
  await settle();
  outside.choose("anyone", wayName);
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: texts.wrongClock });
});

test.each(Object.keys(goodProof))("a cage that refuses %s in another way is none", async (name) => {
  launcher.network.proof = { ...goodProof, [name]: "ENOENT" };
  outside.choose("network");
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: lastEnds.unproven });
  expect(way().killed).toBe(true);
});

test("a certificate that does not come is said after two minutes", async () => {
  launcher.network.play = (order, played) => {
    if (order.kind !== "open") return false;
    played.say({ kind: "certificate", failed: 0 });
    return true;
  };
  launcher.network.serves = { to: "anyone", exact: true };
  outside.choose("anyone");
  await settle();
  outside.choose("anyone", wayName);
  await settle();
  expect(outside.state).toMatchObject({ is: "busy", text: texts.certificate });
  await pass(slowCertificateMs);
  way().say({ kind: "certificate", failed: 4 });
  await settle();
  expect(outside.state).toMatchObject({ is: "busy", text: texts.slowCertificate });
  way().about("opened", { to: "anyone", name: wayName, port: 443 });
  await settle();
  expect(outside.state.is).toBe("on");
});

test("what changes while a certificate is awaited is said, and nothing opens", async () => {
  launcher.network.play = (order, played) => {
    if (order.kind !== "open") return false;
    played.say({ kind: "certificate", failed: 0 });
    return true;
  };
  outside.choose("anyone");
  await settle();
  outside.choose("anyone", wayName);
  await settle();
  expect(outside.state).toMatchObject({ is: "busy", text: texts.certificate });
  const other = "whaleshark-guests-1.kite.ts.net";
  way().runs({ name: other });
  way().about("shut", { why: "name" });
  await settle();
  const step = { is: "step", text: texts.otherName, confirm: other };
  expect(outside.state).toMatchObject(step);
  await pass(slowCertificateMs);
  expect(outside.state).toMatchObject(step);
  expect(opens()).toHaveLength(1);
  outside.choose("anyone", other);
  await settle();
  expect(opens().at(-1)?.name).toBe(other);
  launcher.network.isSignedIn = false;
  way().state("signed-out");
  way().about("shut", { why: "signed-out" });
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: texts.signedOut, signedIn: false });
});

test("an address that does not answer from outside is said, and asked again", async () => {
  reaches = false;
  await open();
  expect(outside.state.notes).toEqual([{ text: texts.unreachable, act: false }]);
  reaches = true;
  await pass(stepEveryMs);
  expect(outside.state).toMatchObject({ is: "on", notes: [] });
  expect(launcher.ways).toHaveLength(1);
});

test("without the page for guests nobody is let in after a minute", async () => {
  await open();
  outside.page(false);
  await pass(noPageMs - 1);
  expect(entrances[0]?.isOpen).toBe(true);
  await pass(1);
  expect(entrances[0]?.isOpen).toBe(false);
  expect(way().kinds()).toContain("shut");
  expect(outside.state).toMatchObject({ is: "busy", text: texts.noPage });
  outside.page(true);
  await settle();
  expect(outside.state.is).toBe("on");
});

test("a page for guests that comes back soon keeps it open and is proven again", async () => {
  await open();
  outside.page(false);
  await pass(1000);
  outside.page(true);
  await pass(noPageMs);
  expect(entrances).toHaveLength(1);
  expect(way().orderOf("visit")).toHaveLength(2);
  expect(outside.state.is).toBe("on");
});

test("a program that ends is started again with growing pauses", async () => {
  await open();
  for (const pause of pauses) {
    launcher.network.play = () => true;
    way().end();
    await settle();
    expect(outside.state).toMatchObject({ is: "busy", text: texts.again });
    const count = launcher.ways.length;
    await pass(pause - 1);
    expect(launcher.ways).toHaveLength(count);
    await pass(1);
    expect(launcher.ways).toHaveLength(count + 1);
  }
  way().end();
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text: texts.tooOften });
});

test.each([
  ["cage", lastEnds.cage],
  ["folder", lastEnds.folder],
])("a program that cannot run because of its %s is not started again", async (why, text) => {
  launcher.network.play = (order, played) => {
    if (order.kind === "resume") played.say({ kind: "cannot", why });
    return order.kind === "resume";
  };
  outside.choose("network");
  await settle();
  expect(outside.state).toMatchObject({ is: "stopped", text });
  await pass(dayMs);
  expect(launcher.ways).toHaveLength(1);
});

test("a folder that another server uses is tried again, and then said", async () => {
  launcher.network.play = (order, played) => {
    if (order.kind === "prove") played.say({ kind: "cannot", why: "taken" });
    return true;
  };
  outside.choose("network");
  await settle();
  for (const pause of pauses) await pass(pause);
  expect(outside.state).toMatchObject({ is: "stopped", text: takenText });
});

test("a program that needs new name servers starts again at once", async () => {
  await open();
  way().say({ kind: "cannot", why: "names" });
  await settle();
  await pass(0);
  expect(launcher.ways).toHaveLength(2);
  expect(outside.state.is).toBe("on");
});

test.each([
  { kind: "state", state: "running" },
  { kind: "opened", n: 1, to: "anyone", name: "Not a name", port: 443 },
  { kind: "shut", n: 1, why: "because" },
  { kind: "shut", n: 1, why: "funnel", link: "https://example.com/" },
  { kind: "shut", n: 1, why: "funnel", link: "https://login.tailscale.com.example.com/" },
  { kind: "shut", why: "asked" },
  { kind: "page", n: 1, link: "https://example.com/" },
  { kind: "ready" },
  { kind: "pong", n: 7 },
  { kind: "proof", proof: goodProof },
  { kind: "sent", connection: 5, bytes: 1 },
  { kind: "close", connection: 5 },
  { kind: "connection", connection: 1, address: "somewhere", own: false },
  { kind: "something" },
])("a program that says %j is ended", async (answer) => {
  await open();
  way().say(answer);
  await settle();
  expect(launcher.ways[0]?.killed).toBe(true);
  expect(outside.state).toMatchObject({ is: "busy", text: texts.again });
});

test("a program that does not answer is ended", async () => {
  await open();
  launcher.network.play = (order) => order.kind === "ping";
  await pass(10_000);
  await pass(10_000);
  expect(launcher.ways[0]?.killed).toBe(true);
});

test("the end of the sign-in and of the 90 days are said two weeks before", async () => {
  await open("anyone");
  way().runs({ until: clock.now() + 10 * dayMs });
  await settle();
  expect(outside.state.notes).toEqual([
    { text: expect.stringContaining("ends in 10 days"), act: true },
  ]);
  way().runs();
  await settle();
  clock.time += oldAfterMs - 3 * dayMs;
  expect(outside.state.notes).toEqual([
    { text: expect.stringContaining("close in 3 days"), act: true },
  ]);
  outside.choose("network");
  await settle();
  clock.time += 4 * dayMs;
  expect(outside.state).toMatchObject({
    is: "on",
    notes: [{ text: texts.oldForNetwork, act: true }],
  });
});

test("many strangers are said, and do not close it", async () => {
  await open();
  turnedAway = crowdOfStrangers;
  await pass(60_000);
  expect(outside.state).toMatchObject({ is: "on", notes: [{ text: texts.crowd, act: false }] });
  turnedAway = 0;
  await pass(11 * 60_000);
  expect(outside.state).toMatchObject({ is: "on", notes: [] });
});

test("it rests with the choice kept, and opens again without a step", async () => {
  await open();
  outside.rest();
  expect(way().killed).toBe(true);
  expect(outside.state).toMatchObject({ to: "anyone", is: "ready" });
  expect(outside.origin).toBe(wayAt(443));
  expect(await outside.ready()).toBeUndefined();
  expect(outside.state.is).toBe("on");
  expect(launcher.ways).toHaveLength(2);
});

test("whoever waits for it hears what is missing", async () => {
  launcher.network.refusal = { why: "https" };
  store.change({ to: "anyone", name: wayName });
  outside.rest();
  expect(await outside.ready()).toBe(shutSteps.https);
  outside.stop();
  launcher.missing = "No systemd here.";
  expect(await outside.ready()).toBe("No systemd here.");
});

test("a wait for it has an end", async () => {
  launcher.network.play = () => true;
  store.change({ to: "anyone", name: wayName });
  outside.rest();
  const waiting = outside.ready();
  await settle();
  await pass(20_000);
  expect(await waiting).toBe(texts.again);
});

test("closing it for people outside keeps the sign-in", async () => {
  await open();
  mkdirSync(join(folder, "device"), { recursive: true });
  outside.choose("here");
  expect(outside.origin).toBeUndefined();
  expect(outside.state).toEqual({ to: "here", is: "off", notes: [], signedIn: true });
  expect(way().killed).toBe(true);
  expect(way().kinds()).not.toContain("sign-out");
  expect(existsSync(folder)).toBe(true);
});

test.each(["while it is open", "while it rests"])(
  "signing out %s forgets the key",
  async (when) => {
    await open();
    mkdirSync(join(folder, "device"), { recursive: true });
    if (when === "while it rests") outside.rest();
    outside.leave();
    expect(outside.origin).toBeUndefined();
    expect(outside.state).toMatchObject({ to: "here", is: "busy", text: texts.leaving });
    expect(() => outside.choose("anyone")).toThrow(texts.leaving);
    await settle();
    expect(way().kinds()).toContain("sign-out");
    expect(existsSync(folder)).toBe(false);
    expect(outside.state).toEqual({
      to: "here",
      is: "off",
      text: texts.left,
      notes: [],
      signedIn: false,
    });
    expect(store.choice.name).toBeNull();
  },
);

test("a sign-out that Tailscale did not hear of is said, and the key is gone", async () => {
  await open();
  mkdirSync(join(folder, "device"), { recursive: true });
  launcher.network.play = (order) => order.kind === "sign-out";
  outside.leave();
  await settle();
  expect(outside.state.is).toBe("busy");
  await pass(60_000);
  expect(outside.state).toMatchObject({ is: "off", text: texts.notLeft, signedIn: false });
  expect(existsSync(folder)).toBe(false);
  expect(way().killed).toBe(true);
});

test.each([
  ["and Tailscale hears of it", texts.left],
  ["also when the program is not there any more", texts.notLeft],
])("a sign-out that was interrupted goes on after the next start, %s", async (_, text) => {
  await open();
  mkdirSync(join(folder, "device"), { recursive: true });
  launcher.network.play = (order) => order.kind === "sign-out";
  outside.leave();
  await settle();
  outside.stop();
  expect(existsSync(folder)).toBe(true);
  launcher.network.play = () => false;
  source.there = text === texts.left;
  const next = again();
  next.begin();
  await settle();
  expect(next.state).toMatchObject({ to: "here", is: "off", text, signedIn: false });
  expect(existsSync(folder)).toBe(false);
  const { length } = launcher.ways;
  mkdirSync(join(folder, "device"), { recursive: true });
  again().begin();
  await settle();
  expect(launcher.ways).toHaveLength(length);
  expect(existsSync(folder)).toBe(true);
});

test("a key that cannot be deleted stops no start, and the sign-out goes on after the next", async () => {
  await open();
  const device = join(folder, "device");
  mkdirSync(device, { recursive: true });
  writeFileSync(join(device, "key"), "made up");
  launcher.network.play = (order) => order.kind === "sign-out";
  outside.leave();
  await settle();
  outside.stop();
  launcher.network.play = () => false;
  source.there = false;
  chmodSync(device, 0o500);
  const next = again();
  try {
    next.begin();
    expect(next.state).toMatchObject({ to: "here", is: "off", text: texts.notLeft });
    expect(log.at(-1)).toBe("Could not delete the folder of the way for guests: EACCES");
    expect(store.choice.isLeaving).toBe(true);
    expect(() => next.choose("network")).toThrow(texts.notLeft);
  } finally {
    chmodSync(device, 0o700);
  }
  const last = again();
  last.begin();
  expect(last.state).toMatchObject({ is: "off", signedIn: false });
  expect(store.choice.isLeaving).toBe(false);
  expect(existsSync(folder)).toBe(false);
});

test("a sign-out waits for a program that is just ending", async () => {
  await open();
  mkdirSync(join(folder, "device"), { recursive: true });
  outside.rest();
  let isFirst = true;
  launcher.network.play = (order, played) => {
    if (order.kind !== "prove" || !isFirst) return false;
    isFirst = false;
    played.say({ kind: "cannot", why: "taken" });
    return true;
  };
  outside.leave();
  await settle();
  await pass(1000);
  expect(outside.state).toMatchObject({ is: "off", text: texts.left });
});

test("the log holds no name, address or link", async () => {
  await open();
  way().about("opened", { to: "anyone", name: "BAD whaleshark-guests.kite.ts.net", port: 1 });
  await settle();
  expect(log.length).toBeGreaterThan(0);
  expect(log.join("\n")).not.toMatch(/kite|tailscale\.com|192\.|100\./);
});
