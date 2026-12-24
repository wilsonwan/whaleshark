import {
  errorCode,
  maxGuestLinks,
  type Guests as GuestsState,
  type SessionEntity,
  type TimelineItem,
} from "@whaleshark/protocol";
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { MethodError } from "../method-error.ts";
import type { Call } from "../methods.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { Hider } from "./hide.ts";
import { Guests, type GuestNotice } from "./index.ts";
import type { LinkOrder } from "./program/wire.ts";
import { hashed } from "./test-guest.ts";
import { playedLauncher, type PlayedLauncher, type PlayedProgram } from "./test-launcher.ts";

const hourMs = 60 * 60_000;
const session = "00000000-0000-4000-8000-000000000001";
const other = "00000000-0000-4000-8000-000000000002";

let db: DatabaseSync;
let clock: TestClock;
let isHub: boolean;
let launcher: PlayedLauncher;
let guests: Guests;
let directory: Directory;
let notices: GuestNotice[];
let states: GuestsState[];
let items: Map<string, TimelineItem[]>;
let followers: Map<string, Set<(change: { items: TimelineItem[] }) => void>>;
let sharedOf: string[];

beforeEach(() => {
  db = memoryDatabase();
  clock = new TestClock();
  isHub = true;
  items = new Map();
  run();
});
afterEach(() => {
  guests.stop();
  db.close();
});

const data = (changes: Partial<SessionEntity["data"]> = {}): SessionEntity["data"] => ({
  agent: "fake",
  project: "project",
  title: "Fly the kite",
  created: 1,
  lastActivity: 1,
  state: "done",
  unread: false,
  request: null,
  ...changes,
});
const put = (id: string, changes: Partial<SessionEntity["data"]> = {}) =>
  directory.put({ kind: "session", id, data: data(changes) });

/** Starts the part of the server that knows the guests, on the database as it is. */
function run() {
  launcher = playedLauncher();
  notices = [];
  states = [];
  sharedOf = [];
  followers = new Map();
  directory = new Directory("epoch");
  put(session);
  put(other, { title: "" });
  const last = (id: string) => items.get(id)?.at(-1)?.seq ?? 0;
  guests = new Guests({
    db,
    directory,
    sessions: {
      check(id) {
        if (!directory.get("session", id)) throw new MethodError(errorCode.notFound, "No session");
      },
      subscribe: (({ session: id }, follower) => {
        const all = followers.get(id) ?? new Set();
        followers.set(id, all.add(follower as never));
        return {
          result: {
            epoch: "e",
            seq: last(id),
            reset: true,
            older: false,
            items: items.get(id) ?? [],
          },
          unsubscribe: () => all.delete(follower as never),
        };
      }) as ConstructorParameters<typeof Guests>[0]["sessions"]["subscribe"],
      fetch: () => ({ items: [], older: false }),
      sharedChanged: (id) => sharedOf.push(id),
    },
    around: () => ({ folders: ["/work/kite"], home: "/home/robin" }),
    hider: new Hider({
      clock,
      known: () => ["kept-secret-1"],
      given: (text) => text,
      isToken: () => false,
    }),
    launcher,
    clock,
    home: "/home/robin",
    log: () => {},
    isHub: () => isHub,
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

let seq = 0;
function said(id: string, text: string): TimelineItem {
  seq++;
  const item = {
    id: `i-${seq}`,
    seq,
    rev: seq,
    time: 1,
    kind: "agent",
    author: "Otter",
    model: null,
    text,
    streaming: false,
  } as TimelineItem;
  items.set(id, [...(items.get(id) ?? []), item]);
  for (const follower of followers.get(id) ?? []) follower({ items: [item] });
  return item;
}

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
  expect(state()).toEqual({ on: false, links: [] });
  expect((await refused(make))[0]).toBe(errorCode.notAllowed);
  on();
  expect(state().on).toBe(true);
  await settle();
  expect(launcher.programs).toEqual([]);
  expect(notices).toMatchObject([{ cause: "guests-on", title: "Guest links were switched on" }]);
  on();
  expect(notices).toHaveLength(1);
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
  expect(links()).toMatchObject([{ id, secret: hashed(secret), cookie: null }]);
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
  guests.stop();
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
    guests.stop();
    clock.time = link.until - 1;
    run();
    expect(state().links).toHaveLength(1);
    guests.stop();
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
  guests.stop();
  run();
  expect(state()).toEqual({ on: true, links: [] });
  await settle();
  expect(launcher.programs).toEqual([]);
});

test("a restart changes neither the end of a link nor who opened it", async () => {
  on();
  const { link } = await make();
  await settle();
  const cookie = hashed("cookie");
  program().say({ kind: "opened", link: link.id, cookie });
  await settle();
  const before = state().links;
  expect(before[0]?.openedAt).toBe(clock.now());
  clock.time += 5000;
  guests.stop();
  run();
  await settle();
  expect(state().links).toEqual(before);
  expect(links()).toMatchObject([{ id: link.id, until: link.until, cookie }]);
});

test("a second browser is told no, also when the program forgot the first", async () => {
  on();
  const { link } = await make();
  await settle();
  program().say({ kind: "opened", link: link.id, cookie: hashed("first") });
  program().say({ kind: "opened", link: link.id, cookie: hashed("second") });
  await settle();
  expect(
    program()
      .orderOf("opened")
      .map(({ ok }) => ok),
  ).toEqual([true, false]);
  expect(db.prepare("SELECT cookie FROM guest_links").get()?.cookie).toBe(hashed("first"));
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
  expect(state()).toEqual({ on: false, links: [] });
  on();
  await make();
  isHub = false;
  guests.hubChanged();
  expect(state().links).toEqual([]);
  isHub = true;
  guests.hubChanged();
  expect(state()).toEqual({ on: false, links: [] });
  on();
  await make();
  put(session, { archivedAt: 5 });
  expect(state().links).toEqual([]);
  expect(db.prepare("SELECT count(*) AS n FROM guest_links").get()?.n).toBe(0);
});

test("a computer that stopped being the hub while the server was off has no links", async () => {
  on();
  await make();
  guests.stop();
  isHub = false;
  run();
  isHub = true;
  guests.stop();
  run();
  expect(state()).toEqual({ on: false, links: [] });
});

test("a computer that becomes the hub later hears of a title, an archive and a removal", async () => {
  guests.stop();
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
  expect(items.get(session)).toBeUndefined();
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
