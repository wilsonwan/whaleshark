import {
  errorCode,
  maxGuestLinks,
  type Guests as GuestsState,
  type SessionEntity,
} from "@whaleshark/protocol";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { Hider } from "./hide.ts";
import { Guests, outsideFarewellMs } from "./index.ts";
import type { GuestNotice } from "./own-copy.ts";
import type { LinkOrder } from "./program/wire.ts";
import { hashed } from "./test-guest.ts";
import { PlayedSessions } from "./test-played-sessions.ts";
import { playedSource, playedWay, wayAt, wayName, type PlayedWayLauncher } from "./way/test-way.ts";
import { playedLauncher, type PlayedLauncher, type PlayedProgram } from "./test-launcher.ts";

const hourMs = 60 * 60_000;
const closed = { to: "here", is: "off", notes: [], signedIn: false };
const session = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

let db: DatabaseSync;
let clock: TestClock;
let isHub: boolean;
let launcher: PlayedLauncher;
let way: PlayedWayLauncher;
let guests: Guests;
let directory: Directory;
let notices: GuestNotice[];
let states: GuestsState[];
let played: PlayedSessions;
let sharedOf: string[];
let dataDir: string;

beforeEach(() => {
  db = memoryDatabase();
  dataDir = mkdtempSync(join(tmpdir(), "guests-"));
  clock = new TestClock();
  isHub = true;
  played = new PlayedSessions();
  run();
});
afterEach(() => {
  void guests.stop();
  db.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const put = (id: string, changes?: Partial<SessionEntity["data"]>) => played.put(id, changes);

/** Starts the part of the server that knows the guests, on the database as it is. */
function run() {
  launcher = playedLauncher();
  way = playedWay(
    (ask) =>
      program()
        .orderOf("number")
        .find((order) => order.ask === ask)?.word,
    () => clock.now(),
  );
  notices = [];
  states = [];
  sharedOf = [];
  directory = new Directory("epoch");
  const sessions = played.start(directory, (id) => sharedOf.push(id));
  put(session);
  put(other, { title: "" });
  guests = new Guests({
    db,
    directory,
    sessions,
    around: () => ({ folders: ["/work/kite"], home: "/home/robin" }),
    hider: new Hider({
      clock,
      known: () => ["kept-secret-1"],
      given: (text) => text,
      isToken: () => false,
    }),
    launcher,
    outside: { launcher: way, source: playedSource(), ask: async () => true },
    clock,
    home: "/home/robin",
    log: () => {},
    dataDir,
    hub: {
      id: null,
      get isHub() {
        return isHub;
      },
      canBeJoined: false,
      way: () => undefined,
      computerOf: () => undefined,
      isMember: () => false,
    },
    notify: (notice) => notices.push(notice),
  });
  guests.start();
}

const call = {
  sendEvent: (_name: string, state: GuestsState) => states.push(state),
  subscribe: () => {},
} as unknown as Call;

const on = () => void guests.handlers["guests.switch"]({ on: true }, call);
const state = () => guests.handlers["guests.subscribe"]({}, call) as GuestsState;
const make = (more: object = {}) =>
  guests.handlers["guests.make"](
    { session, name: "Kim", scope: "all", lasts: "day", suggest: false, files: false, ...more },
    call,
  ) as Promise<{ link: GuestsState["links"][number]; address: string }>;
const program = () => launcher.programs.at(-1) as PlayedProgram;
const settle = () => sleep(20);

const said = (id: string, text: string) => played.say(id, text);

async function refused(act: () => unknown): Promise<[string, string]> {
  try {
    await act();
  } catch (error) {
    if (error instanceof MethodError) return [error.code, error.message];
    throw error;
  }
  throw new Error("It was not refused");
}

const links = (): LinkOrder[] =>
  program()
    .orderOf("link")
    .map(({ link }) => link);
const sent = () =>
  program()
    .orderOf("items")
    .flatMap((order) => order.items.map(({ text }) => text));

test("it is off until a person switches it on, and runs no program without a link", async () => {
  expect(state()).toEqual({ on: false, links: [], outside: closed });
  expect((await refused(make))[0]).toBe(errorCode.notAllowed);
  on();
  expect(state().on).toBe(true);
  await settle();
  expect(launcher.programs).toEqual([]);
  expect(notices).toMatchObject([{ cause: "guests-on", title: "Guest links were switched on" }]);
  on();
  expect(notices).toHaveLength(1);
});

test("the notice that guest links were switched on names the app that did it", () => {
  void guests.handlers["guests.switch"]({ on: true, by: "00000000000a" }, call);
  expect(notices).toMatchObject([{ cause: "guests-on", by: "00000000000a" }]);
});

test("it cannot be switched on where this is not the hub, or where the program cannot be kept in", async () => {
  isHub = false;
  expect(state().closed).toMatch(/Only the hub/);
  expect((await refused(on))[0]).toBe(errorCode.notAllowed);
  isHub = true;
  launcher.missing = "Guest links need systemd.";
  expect(state().closed).toBe("Guest links need systemd.");
  expect(await refused(on)).toEqual([errorCode.notAllowed, "Guest links need systemd."]);
});

test("a link has a long secret, of which the server keeps a hash alone, and every app hears of it", async () => {
  on();
  const { link, address } = await make();
  const [, id = "", secret = ""] =
    /^http:\/\/127\.0\.0\.1:\d+\/#([\w-]{16})\.([\w-]{43})$/.exec(address) ?? [];
  expect(id).toBe(link.id);
  expect(Buffer.from(secret, "base64url")).toHaveLength(32);
  expect(link).toMatchObject({ until: clock.now() + 24 * hourMs, openedAt: null, watching: 0 });
  await settle();
  expect(links()).toMatchObject([{ id, secret: hashed(secret), key: null }]);
  const kept = JSON.stringify([
    db.prepare("SELECT * FROM guest_links").all(),
    program().orders,
    state(),
    notices,
  ]);
  expect(kept).not.toContain(secret);
  expect(notices.at(-1)).toEqual({
    guest: id,
    cause: "guest-link",
    title: "A guest link was made for Kim",
    text: "For a day, for “Fly the kite”",
  });
});

test("the program gets the copy of the one session and not a word of another", async () => {
  said(session, "Up it goes, with kept-secret-1 from /home/robin/keys");
  said(other, "Something else");
  on();
  await make();
  said(other, "More of something else");
  said(session, "Still up");
  clock.advance(1000);
  await settle();
  expect(sent()).toEqual(["Up it goes, with [secret] from [a path]", "Still up"]);
  expect(JSON.stringify(program().orders)).not.toMatch(/something else|kept-secret|Kim/i);
});

test("a link from now on tells the program nothing from before, also after a restart", async () => {
  said(session, "Before");
  on();
  await make({ scope: "new" });
  said(session, "After");
  clock.advance(1000);
  await settle();
  expect(sent()).toEqual(["After"]);
  void guests.stop();
  run();
  await settle();
  expect(sent()).toEqual(["After"]);
});

test("changes and files are refused as not there yet", async () => {
  on();
  expect(await refused(() => make({ files: true }))).toEqual([
    errorCode.notAllowed,
    "Guests cannot be shown changes and files yet.",
  ]);
});

test("a guest has one link, there are ten at most, and an archived session has none", async () => {
  on();
  await make();
  expect((await refused(() => make({ name: "KIM" })))[0]).toBe(errorCode.conflict);
  for (let n = 1; n < maxGuestLinks; n++) await make({ name: `Guest ${n}` });
  expect((await refused(() => make({ name: "One more" })))[0]).toBe(errorCode.limitReached);
  const [first] = state().links;
  void guests.handlers["guests.stop"]({ link: first!.id }, call);
  await make({ name: "One more" });
  put(other, { archivedAt: 5 });
  void guests.handlers["guests.stop"]({ link: state().links[0]!.id }, call);
  expect((await refused(() => make({ session: other })))[0]).toBe(errorCode.notFound);
  expect((await refused(() => make({ session: "unknown" })))[0]).toBe(errorCode.notFound);
});

test("links made at the same time do not pass the limits", async () => {
  on();
  const made = await Promise.allSettled(
    Array.from({ length: maxGuestLinks + 4 }, (_, n) => make({ name: `Guest ${n}` })),
  );
  expect(made.filter(({ status }) => status === "fulfilled")).toHaveLength(maxGuestLinks);
  const twice = await Promise.allSettled([make({ name: "Kim" }), make({ name: "Kim" })]);
  expect(twice.every(({ status }) => status === "rejected")).toBe(true);
});

test.each([
  ["hour", hourMs],
  ["day", 24 * hourMs],
  ["week", 7 * 24 * hourMs],
] as const)(
  "a link for a %s ends when that is over, also while the server is off",
  async (lasts, ms) => {
    on();
    const { link } = await make({ lasts });
    expect(link.until).toBe(clock.now() + ms);
    void guests.stop();
    clock.time = link.until - 1;
    run();
    expect(state().links).toHaveLength(1);
    void guests.stop();
    clock.time = link.until;
    run();
    expect(state().links).toEqual([]);
  },
);

test("the end comes by itself, and the program goes with the last link", async () => {
  on();
  const { link } = await make({ lasts: "hour" });
  const first = program();
  for (let at = 0; at < hourMs; at += 10_000) {
    clock.advance(10_000);
    await new Promise(setImmediate);
    await new Promise(setImmediate);
  }
  expect(state().links).toEqual([]);
  await settle();
  expect(first.orderOf("stop")).toEqual([{ kind: "stop", link: link.id }]);
  clock.advance(1000);
  expect(first.killed).toBe(true);
  await settle();
  expect(launcher.programs).toHaveLength(1);
});

test("a stop reaches the program at once and outlasts a restart", async () => {
  on();
  const { link } = await make();
  void guests.handlers["guests.stop"]({ link: link.id }, call);
  await settle();
  expect(program().orderOf("stop")).toHaveLength(1);
  expect(state().links).toEqual([]);
  expect((await refused(() => guests.handlers["guests.stop"]({ link: link.id }, call)))[0]).toBe(
    errorCode.notFound,
  );
  void guests.stop();
  run();
  expect(state()).toEqual({ on: true, links: [], outside: closed });
  await settle();
  expect(launcher.programs).toEqual([]);
});

test("a restart changes neither the end of a link nor who opened it", async () => {
  on();
  const { link } = await make();
  await settle();
  const key = hashed("key");
  program().say({ kind: "opened", link: link.id, key });
  await settle();
  const before = state().links;
  expect(before[0]?.openedAt).toBe(clock.now());
  clock.time += 5000;
  void guests.stop();
  run();
  await settle();
  expect(state().links).toEqual(before);
  expect(links()).toMatchObject([{ id: link.id, until: link.until, key }]);
});

test("a second browser is told no, also when the program forgot the first", async () => {
  on();
  const { link } = await make();
  await settle();
  program().say({ kind: "opened", link: link.id, key: hashed("first") });
  program().say({ kind: "opened", link: link.id, key: hashed("second") });
  await settle();
  expect(
    program()
      .orderOf("opened")
      .map(({ ok }) => ok),
  ).toEqual([true, false]);
  expect(db.prepare("SELECT key FROM guest_links").get()?.key).toBe(hashed("first"));
});

test("a new link for the same guest is one call, and ends the old one", async () => {
  said(session, "Before");
  on();
  const old = await make({ scope: "new", lasts: "hour", suggest: true });
  said(session, "Between");
  clock.advance(5000);
  const { link, address } = (await guests.handlers["guests.renew"](
    { link: old.link.id },
    call,
  )) as Awaited<ReturnType<typeof make>>;
  expect(address).not.toBe(old.address);
  expect(link).toMatchObject({ name: "Kim", scope: "new", lasts: "hour", suggest: true });
  expect(link.until).toBe(clock.now() + hourMs);
  expect(state().links.map(({ id }) => id)).toEqual([link.id]);
  await settle();
  expect(program().orderOf("stop")).toEqual([{ kind: "stop", link: old.link.id }]);
  expect(sent()).not.toContain("Before");
});

test("turning it off, moving the hub and archiving the session end the links", async () => {
  on();
  await make();
  void guests.handlers["guests.switch"]({ on: false }, call);
  expect(state()).toEqual({ on: false, links: [], outside: closed });
  on();
  await make();
  isHub = false;
  guests.hubChanged();
  expect(state().links).toEqual([]);
  isHub = true;
  guests.hubChanged();
  expect(state()).toEqual({ on: false, links: [], outside: closed });
  on();
  await make();
  put(session, { archivedAt: 5 });
  expect(state().links).toEqual([]);
  expect(db.prepare("SELECT count(*) AS n FROM guest_links").get()?.n).toBe(0);
});

test("a computer that stopped being the hub while the server was off has no links", async () => {
  on();
  await make();
  void guests.stop();
  isHub = false;
  run();
  isHub = true;
  void guests.stop();
  run();
  expect(state()).toEqual({ on: false, links: [], outside: closed });
});

test("a computer that becomes the hub later hears of a title, an archive and a removal", async () => {
  void guests.stop();
  isHub = false;
  run();
  isHub = true;
  guests.hubChanged();
  on();
  await make();
  put(session, { title: "Mend the kite" });
  await settle();
  expect(program().orderOf("title").at(-1)?.title).toBe("Mend the kite");
  put(session, { archivedAt: 5 });
  expect(state().links).toEqual([]);
  await make({ session: other });
  directory.forgetSessions([other]);
  expect(state().links).toEqual([]);
});

test("a session says that it is shared and how many watch", async () => {
  on();
  const { link } = await make();
  await make({ name: "Lee" });
  state();
  await settle();
  program().say({ kind: "watching", link: link.id, count: 2 });
  await settle();
  expect(guests.shared(session)).toEqual({ links: 2, watching: 2 });
  expect(guests.shared(other)).toBeUndefined();
  expect(sharedOf.at(-1)).toBe(session);
  expect(state().links[0]).toMatchObject({ watching: 2, lastSeenAt: clock.now() });
  expect(states.at(-1)?.links[0]).toMatchObject({ watching: 2 });
});

test("a suggestion waits for the person, one at a time and twenty in an hour", async () => {
  on();
  const { link } = await make({ suggest: true });
  await settle();
  const suggest = async (text: string) => {
    program().say({ kind: "suggestion", link: link.id, text });
    await settle();
    return program().orderOf("suggested").at(-1)?.answer;
  };
  const close = () =>
    void guests.handlers["guests.closeSuggestion"](
      { link: link.id, suggestion: state().links[0]!.suggestion!.id },
      call,
    );
  expect(await suggest("Turn \u202Eleft\u0007")).toBe("taken");
  expect(state().links[0]?.suggestion).toMatchObject({ text: "Turn left", at: clock.now() });
  expect(await suggest("Turn right")).toBe("waiting");
  close();
  expect(state().links[0]?.suggestion).toBeUndefined();
  for (let n = 1; n < 20; n++) {
    expect(await suggest(`${n}`)).toBe("taken");
    close();
  }
  expect(await suggest("21")).toBe("limit");
  clock.time += hourMs + 1;
  expect(await suggest("Later")).toBe("taken");
  expect(played.items(session)).toEqual([]);
});

test("a suggestion on a link without the switch is dropped, whatever the program says", async () => {
  on();
  const { link } = await make();
  await settle();
  program().say({ kind: "suggestion", link: link.id, text: "Turn left" });
  program().say({ kind: "suggestion", link: "AAAAAAAAAAAAAAAA", text: "Turn left" });
  program().say({ kind: "watching", link: "AAAAAAAAAAAAAAAA", count: 1 });
  await settle();
  expect(state().links[0]?.suggestion).toBeUndefined();
  expect(db.prepare("SELECT count(*) AS n FROM guest_suggestions").get()?.n).toBe(0);
});

test("a link says why it cannot be served, and works again once the program does", async () => {
  on();
  const { link } = await make();
  await settle();
  program().end();
  await settle();
  expect(state().links[0]?.problem).toBe(
    "The page for guests stopped working. It starts again in a moment.",
  );
  clock.advance(1000);
  await settle();
  expect(state().links[0]?.problem).toBeUndefined();
  expect(launcher.programs).toHaveLength(2);
  expect(links().map(({ id }) => id)).toEqual([link.id]);
});

test("no link is made while the program cannot be proven, and the person reads why", async () => {
  on();
  launcher.missing = "Guest links need systemd.";
  expect(await refused(make)).toEqual([errorCode.failed, "Guest links need systemd."]);
  expect(state().links).toEqual([]);
  expect(notices.filter(({ cause }) => cause === "guest-link")).toEqual([]);
});

test("a title that changes reaches the guests, cleaned as the rest", async () => {
  on();
  const { link } = await make();
  await settle();
  put(session, { title: "With kept-secret-1 in /home/robin/keys" });
  await settle();
  expect(program().orderOf("title")).toEqual([
    { kind: "title", link: link.id, title: "With [secret] in [a path]" },
  ]);
});

test("a link ends for good once the page has another address", async () => {
  on();
  const { link, address } = await make();
  const origin = new URL(address).origin;
  await settle();
  expect(links()).toMatchObject([{ id: link.id, origin }]);
  void guests.stop();
  run();
  expect(state().links).toHaveLength(1);
  void guests.stop();
  db.exec("UPDATE guests SET port = port + 1");
  run();
  expect(state().links).toEqual([]);
  expect(db.prepare("SELECT count(*) AS n FROM guest_links").get()?.n).toBe(0);
});

const choose = (to: "here" | "network" | "anyone", more: object = {}) =>
  guests.handlers["guests.outside"]({ to, forget: false, ...more }, call);
const outside = () => state().outside;

async function openOutside(to: "network" | "anyone" = "anyone"): Promise<void> {
  await choose(to);
  await settle();
  await choose(to, { name: wayName });
  await settle();
  expect(outside()).toMatchObject({ to, is: "on" });
}

test("people outside are let in only where links are on, on the hub", async () => {
  expect((await refused(() => choose("anyone")))[0]).toBe(errorCode.notAllowed);
  isHub = false;
  expect(outside()).toBeUndefined();
  for (const to of ["here", "anyone"] as const)
    expect((await refused(() => choose(to)))[0]).toBe(errorCode.notAllowed);
  await settle();
  expect(way.ways).toEqual([]);
});

test("a link has the public address once it is open, and the program knows no other link", async () => {
  on();
  const local = await make();
  await openOutside();
  expect(state().links).toEqual([]);
  const { address } = await make();
  expect(address).toMatch(new RegExp(`^${wayAt(443)}/#[\\w-]{16}\\.[\\w-]{43}$`));
  await settle();
  expect(links().at(-1)?.origin).toBe(wayAt(443));
  expect(program().orderOf("allow").at(-1)?.origins).toEqual([
    new URL(local.address).origin,
    wayAt(443),
  ]);
  const said = JSON.stringify(way.ways.map(({ orders }) => orders));
  expect(said).not.toContain(new URL(address).hash.slice(1));
  expect(said).not.toContain(session);
});

test("the choice is told to the person's devices, without the name", async () => {
  on();
  await choose("anyone", { by: "00000000000a" });
  expect(notices.at(-1)).toMatchObject({
    cause: "guests-on",
    title: "Guest links were opened to the outside",
    text: "Anyone with a guest link can now watch what a link shows",
    by: "00000000000a",
  });
  const count = notices.length;
  await settle();
  await choose("anyone", { name: wayName });
  await choose("here");
  expect(notices).toHaveLength(count);
});

test("a link is not made while the way in waits for a person", async () => {
  on();
  way.network.refusal = { why: "https", link: "https://login.tailscale.com/admin/dns" };
  await choose("network");
  await settle();
  expect((await refused(make))[1]).toMatch(/^Links will have this name/);
  await choose("network", { name: wayName });
  await settle();
  expect((await refused(make))[1]).toMatch(/^Switch on HTTPS/);
  expect(state().links).toEqual([]);
});

test("it closes an hour after the last link, and opens again with the next", async () => {
  on();
  await openOutside();
  const { link } = await make();
  void guests.handlers["guests.stop"]({ link: link.id }, call);
  for (let left = outsideFarewellMs - 5000; left > 0; left -= 5000) {
    clock.advance(5000);
    await sleep(0);
  }
  await settle();
  expect(way.ways[0]?.killed).toBe(false);
  clock.advance(5000);
  expect(way.ways[0]?.killed).toBe(true);
  expect(program().killed).toBe(true);
  expect(outside()?.is).toBe("ready");
  expect((await make()).address).toContain(wayAt(443));
  expect(way.ways).toHaveLength(2);
});

test("links from outside go on after a restart, and so does the way in", async () => {
  on();
  await openOutside();
  await make();
  await guests.stop();
  run();
  await settle();
  expect(state().links).toMatchObject([{ name: "Kim" }]);
  expect(outside()).toMatchObject({ to: "anyone", is: "on", name: wayName });
});

test("a link that is renewed has the public address too, and none while nobody is let in", async () => {
  on();
  await openOutside();
  const { link } = await make();
  const renew = (id: string) =>
    guests.handlers["guests.renew"]({ link: id }, call) as ReturnType<typeof make>;
  const renewed = await renew(link.id);
  expect(renewed.address).toContain(`${wayAt(443)}/#`);
  way.ways[0]?.about("shut", { why: "old" });
  await settle();
  const [code, text] = await refused(() => renew(renewed.link.id));
  expect(code).toBe(errorCode.failed);
  expect(text).toMatch(/older than 90 days/);
  expect(state().links.map(({ id }) => id)).toEqual([renewed.link.id]);
});

test("a restart without a link starts nothing", async () => {
  on();
  await openOutside();
  await guests.stop();
  run();
  await settle();
  expect(way.ways).toEqual([]);
  expect(outside()).toMatchObject({ to: "anyone", is: "ready" });
});

test("another name of the device ends every link for good", async () => {
  on();
  await openOutside();
  await make();
  way.ways[0]?.runs({ name: "whaleshark-guests-1.kite.ts.net" });
  await settle();
  expect(state().links).toEqual([]);
  way.ways[0]?.runs();
  await settle();
  expect(state().links).toEqual([]);
  expect(outside()).toMatchObject({ is: "step", confirm: wayName });
});

test.each(["guests.switch", "another hub"])(
  "%s off lets nobody outside in any more",
  async (how) => {
    on();
    await openOutside();
    await make();
    if (how === "guests.switch") void guests.handlers["guests.switch"]({ on: false }, call);
    else {
      isHub = false;
      guests.hubChanged();
    }
    expect(way.ways[0]?.killed).toBe(true);
    isHub = true;
    expect(outside()).toMatchObject({ to: "here", is: "off" });
    expect(state().links).toEqual([]);
    on();
    await make();
    expect(way.ways).toHaveLength(1);
  },
);

test("a link says why nobody outside can open it", async () => {
  on();
  await openOutside();
  await make();
  way.ways[0]?.about("shut", { why: "old" });
  await settle();
  expect(state().links[0]?.problem).toMatch(/older than 90 days/);
  void guests.handlers["guests.lookAgain"]({}, call);
  await settle();
  expect(state().links[0]?.problem).toBeUndefined();
});
