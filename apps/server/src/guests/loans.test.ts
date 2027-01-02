import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, maxGuestLoans } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { unusedMs } from "./lending.ts";
import { firstCopyMs } from "./loan-desk.ts";
import { LoanLine } from "./loan-line.ts";
import { maxItemText } from "./program/wire.ts";
import { GuestStore } from "./store.ts";
import {
  Computer,
  deskId,
  hubId,
  lampId,
  LoanWorld,
  other,
  refused,
  session,
  settle,
} from "./test-loans.ts";

const hourMs = 60 * 60_000;

let root: string;
let world: LoanWorld;
let hub: Computer;
let lamp: Computer;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "whaleshark-loans-"));
  world = new LoanWorld(root);
  ({ hub } = world);
  lamp = world.join(lampId);
  await settle();
});
afterEach(async () => {
  await world.end();
  rmSync(root, { recursive: true, force: true });
});

async function shared(more: Parameters<Computer["lend"]>[0] = {}) {
  const loan = lamp.lend(more);
  const link = await makeOf(lamp, loan);
  await settle();
  return { loan, link };
}

/** The line opens on a timer, so the time has to pass a little. */
async function makeOf(computer: Computer, loan: ReturnType<Computer["lend"]>, more = {}) {
  const made = hub.make(computer.id, loan, more);
  made.catch(() => {});
  await settle();
  world.clock.advance(1);
  return (await made).link;
}

test("a guest of the hub watches a session of another computer, live and cleaned there", async () => {
  lamp.secrets = ["kept-by-the-lamp"];
  lamp.played.say(session, "Up it goes, with kept-by-the-lamp from /home/2/keys");
  lamp.played.say(other, "Not for guests");
  const { link, loan } = await shared();
  expect(link).toMatchObject({ session, from: { computer: lampId, loan: loan.id }, name: "Kim" });
  expect(link.problem).toBeUndefined();
  expect(hub.seen(link.id)).toEqual({
    title: "Fly the kite",
    away: false,
    texts: ["Up it goes, with [secret] from [a path]"],
  });
  lamp.played.say(session, "Still up", { item: "a", streaming: true });
  lamp.played.say(session, "Still up there", { item: "a" });
  lamp.played.say(other, "Still not for guests");
  await world.pass(1000);
  lamp.played.put(session, { title: "Mend the kite" });
  await settle();
  expect(hub.seen(link.id)).toMatchObject({
    title: "Mend the kite",
    texts: ["Up it goes, with [secret] from [a path]", "Still up there"],
  });
  expect(JSON.stringify(hub.program.orders)).not.toMatch(
    /kept-by|Not for|Something else|\/home\/2/,
  );
  const kept = hub.db.prepare("SELECT * FROM guest_links").all();
  expect(JSON.stringify(kept)).not.toMatch(/Fly|Mend|Up it goes/);
});

test("going back replaces a lent conversation and discards waiting answers", async () => {
  lamp.played.say(session, "Before the link");
  const { link } = await shared({ scope: "new" });
  lamp.played.say(session, "Keep this");
  const removed = lamp.played.say(session, "Remove this");
  await world.pass(1000);
  expect(hub.seen(link.id)?.texts).toEqual(["Keep this", "Remove this"]);
  lamp.played.say(session, "Still waiting");
  lamp.played.goBack(session, removed);
  await world.pass(1000);
  expect(hub.seen(link.id)).toMatchObject({ away: false, texts: ["Keep this"] });
});

test("the hub hides its own secrets again, also those that the computer cannot know", async () => {
  hub.secrets = ["kept-by-the-hub"];
  lamp.played.say(session, "It said kept-by-the-hub in /home/1/keys");
  lamp.played.put(session, { title: "With kept-by-the-hub" });
  const { link } = await shared();
  expect(hub.seen(link.id)).toMatchObject({
    title: "With [secret]",
    texts: ["It said [secret] in [a path]"],
  });
});

test("nothing is read of a session before the hub wants the loan, and then one notice is given", async () => {
  const { reads } = lamp.played;
  const loan = lamp.lend();
  await world.pass(1000);
  expect(lamp.played.reads).toBe(reads);
  expect(lamp.notices).toEqual([]);
  expect(lamp.state.loans).toMatchObject([{ id: loan.id, used: false }]);
  const link = await makeOf(lamp, loan);
  expect(lamp.notices).toEqual([
    {
      guest: loan.id,
      cause: "guest-link",
      title: "A guest link was made for Kim",
      text: "For a day, for “Fly the kite”",
    },
  ]);
  expect(hub.notices).toEqual([]);
  expect(lamp.state.loans).toMatchObject([{ id: loan.id, used: true }]);
  await lamp.restart();
  await world.pass(5000);
  expect(hub.seen(link.id)).toMatchObject({ away: false });
  expect(lamp.notices).toHaveLength(1);
});

test("from now on means from when it was lent, also after a restart and in a new link", async () => {
  lamp.played.say(session, "Before");
  const { link, loan } = await shared({ scope: "new" });
  lamp.played.say(session, "After");
  await world.pass(1000);
  expect(hub.seen(link.id)?.texts).toEqual(["After"]);
  await lamp.restart();
  await world.pass(5000);
  expect(hub.seen(link.id)?.texts).toEqual(["After"]);
  const again = lamp.lend({ scope: "new", renews: loan.id, lasts: "day" });
  const made = hub.renew(link.id, again.id);
  await settle();
  const next = (await made).link;
  await settle();
  expect(hub.seen(link.id)).toBeUndefined();
  expect(hub.seen(next.id)?.texts).toEqual(["After"]);
  expect(lamp.state.loans?.map(({ id }) => id)).toEqual([again.id]);
  expect(next).toMatchObject({ name: "Kim", from: { computer: lampId, loan: again.id } });
});

test("a link to a lent session is renewed with another loan and not without", async () => {
  const { link, loan } = await shared();
  expect((await refused(() => hub.renew(link.id)))[0]).toBe(errorCode.notAllowed);
  expect((await refused(() => hub.renew(link.id, loan.id)))[0]).toBe(errorCode.conflict);
  expect(hub.state.links.map(({ id }) => id)).toEqual([link.id]);
  const elsewhere = lamp.lend({ session: other });
  expect((await refused(() => hub.renew(link.id, elsewhere.id)))[1]).toMatch(/something else/);
  expect(hub.state.links.map(({ id }) => id)).toEqual([link.id]);
});

test("the hub gets nothing for a session that nobody lent, a loan that ended, or one of another computer", async () => {
  const desk = world.join(deskId);
  const loan = lamp.lend();
  const { reads } = lamp.played;
  await world.pass(1000);
  const about = { ...loan };
  for (const id of ["AAAAAAAAAAAAAAAA", session.slice(0, 16)])
    expect((await refused(() => makeOf(lamp, { ...about, id })))[1]).toMatch(/does not lend/);
  expect(lamp.played.reads).toBe(reads);
  lamp.takeBack(loan.id);
  lamp.lend({ session: other });
  expect((await refused(() => makeOf(lamp, loan)))[1]).toMatch(/does not lend/);
  const mine = lamp.lend({ name: "Lee" });
  desk.lend();
  await world.pass(1000);
  expect((await refused(() => makeOf(desk, mine)))[1]).toMatch(/does not lend/);
  expect(lamp.played.reads).toBe(reads);
  expect(hub.state.links).toEqual([]);
});

test("a hub that asks for another session, scope or time than was lent is given what was lent", async () => {
  lamp.played.say(session, "Before");
  for (const wish of [{ session: other }, { scope: "all" }, { lasts: "week" }] as const) {
    const loan = lamp.lend({ scope: "new", lasts: "hour" });
    expect((await refused(() => makeOf(lamp, loan, wish)))[1]).toMatch(/something else/);
    await settle();
    expect(lamp.state.loans).toEqual([]);
  }
  expect(JSON.stringify(hub.program.orders)).not.toMatch(/Before|Something else/);
});

test("the time ends on both sides, and at the computer also without the hub", async () => {
  const loan = lamp.lend({ lasts: "hour" });
  await world.pass(60_000);
  const link = await makeOf(lamp, loan);
  expect(link.until).toBe(loan.until);
  await hub.guests.stop();
  await world.pass(hourMs, 30_000);
  expect(lamp.state.loans).toEqual([]);
  hub.start();
  await settle();
  expect(hub.state.links).toEqual([]);
  const made = refused(() => hub.make(lampId, loan));
  await settle();
  await world.pass(firstCopyMs);
  expect((await made)[0]).toBe(errorCode.failed);
});

test("a loan that no link uses ends after five minutes", async () => {
  lamp.lend();
  await world.pass(unusedMs - 1000);
  expect(lamp.state.loans).toHaveLength(1);
  await world.pass(1000);
  expect(lamp.state.loans).toEqual([]);
  expect(lamp.db.prepare("SELECT count(*) AS n FROM guest_loans").get()?.n).toBe(0);
  expect(lamp.notices).toEqual([]);
});

test("a stop at the hub ends the loan, and one at the computer ends the link", async () => {
  const one = await shared();
  hub.stopLink(one.link.id);
  await settle();
  expect(lamp.state.loans).toEqual([]);
  expect(lamp.guests.shared(session)).toBeUndefined();
  const two = await shared();
  lamp.takeBack(two.loan.id);
  await settle();
  expect(hub.state.links).toEqual([]);
  expect(hub.seen(two.link.id)).toBeUndefined();
  await settle();
  expect(lamp.db.prepare("SELECT count(*) AS n FROM guest_loans").get()?.n).toBe(0);
});

test("a stop at the hub while the computer is off ends the loan when it is back", async () => {
  const { link } = await shared();
  await lamp.guests.stop();
  await settle();
  hub.stopLink(link.id);
  lamp.start();
  expect(lamp.state.loans).toHaveLength(1);
  const { reads } = lamp.played;
  await world.pass(5000);
  expect(lamp.state.loans).toEqual([]);
  expect(lamp.played.reads).toBe(reads);
});

test("a stop at the computer while the hub is off ends the link when it is back", async () => {
  const { link, loan } = await shared();
  await hub.guests.stop();
  await settle();
  lamp.takeBack(loan.id);
  await lamp.restart();
  expect(lamp.state.loans).toEqual([]);
  hub.start();
  await settle();
  expect(hub.state.links.map(({ id }) => id)).toEqual([link.id]);
  expect(hub.seen(link.id)).toEqual({ title: "", away: true, texts: [] });
  await world.pass(60_000, 1000);
  expect(hub.state.links).toEqual([]);
  expect(lamp.db.prepare("SELECT count(*) AS n FROM guest_loans").get()?.n).toBe(0);
  const { calls } = world;
  await world.pass(10 * 60_000);
  expect(world.calls).toBe(calls);
});

test("a guest reads that nothing is live while the computer is away, and it goes on by itself", async () => {
  lamp.played.say(session, "Up it goes");
  const { link } = await shared();
  await lamp.guests.stop();
  await settle();
  expect(hub.seen(link.id)).toMatchObject({ away: true, texts: ["Up it goes"] });
  expect(hub.state.links[0]?.problem).toMatch(/not connected/);
  lamp.played.say(session, "Down it came");
  lamp.start();
  await world.pass(1000);
  expect(hub.seen(link.id)).toMatchObject({ away: false, texts: ["Up it goes", "Down it came"] });
  expect(hub.state.links[0]?.problem).toBeUndefined();
  expect(hub.program.orderOf("copied")).toHaveLength(1);
});

test("a line that broke is opened again, and the pages do not start over", async () => {
  lamp.played.say(session, "Up it goes");
  const { link } = await shared();
  const line = await world.stranger(lampId);
  await settle();
  expect(hub.seen(link.id)).toMatchObject({ away: true });
  line.socket.destroy();
  lamp.played.say(session, "Still up");
  await world.pass(3000);
  expect(hub.seen(link.id)).toMatchObject({ away: false, texts: ["Up it goes", "Still up"] });
  expect(hub.program.orderOf("copied")).toHaveLength(0);
});

test("after a restart of the hub the copy comes again, as nothing of it was kept", async () => {
  lamp.played.say(session, "Up it goes");
  const { link } = await shared();
  await hub.restart();
  expect(hub.seen(link.id)).toMatchObject({ away: true, texts: [] });
  await world.pass(5000);
  expect(hub.seen(link.id)).toMatchObject({ away: false, texts: ["Up it goes"] });
  expect(hub.state.links).toMatchObject([{ id: link.id, until: link.until }]);
});

test("a computer that is removed while a guest watches is gone with its link and its line", async () => {
  const { link } = await shared();
  world.lines.delete(lampId);
  hub.guests.computerRemoved(lampId);
  await settle();
  expect(hub.state.links).toEqual([]);
  expect(hub.seen(link.id)).toBeUndefined();
  await world.pass(5000);
  expect(hub.log.filter((line) => line.includes("connected to lend"))).toHaveLength(1);
  expect((await refused(() => hub.make(lampId, lamp.lend())))[0]).toBe(errorCode.notFound);
});

test("a computer that is removed while its link is made gets none", async () => {
  const loan = lamp.lend();
  const made = refused(() => hub.make(lampId, loan));
  await settle();
  world.lines.delete(lampId);
  hub.guests.computerRemoved(lampId);
  expect((await made)[0]).toBe(errorCode.notFound);
});

test("another hub, or none, ends every loan, and an archived or removed session its own", async () => {
  const { link } = await shared();
  await lamp.choose(deskId);
  expect(lamp.state.loans).toEqual([]);
  expect(hub.state.links).toEqual([]);
  expect(hub.seen(link.id)).toBeUndefined();
  await lamp.choose(hubId);
  const next = await shared();
  await shared({ session: other, name: "Lee" });
  lamp.played.put(session, { archivedAt: 5 });
  await settle();
  expect(hub.seen(next.link.id)).toBeUndefined();
  expect(hub.state.links).toMatchObject([{ session: other }]);
  lamp.directory.forgetSessions([other]);
  await settle();
  expect(hub.state.links).toEqual([]);
  await lamp.choose(null);
  expect(lamp.state.loans).toBeUndefined();
  expect((await refused(() => lamp.lend()))[0]).toBe(errorCode.notAllowed);
});

test("a hub that is one no more, or switches guests off, ends the loans of the others", async () => {
  await shared();
  void hub.guests.handlers["guests.switch"]({ on: false }, {} as never);
  await settle();
  expect(lamp.state.loans).toEqual([]);
  void hub.guests.handlers["guests.switch"]({ on: true }, {} as never);
  await shared();
  await hub.choose(deskId);
  expect(lamp.state.loans).toEqual([]);
});

test("the hub itself lends nothing, and a computer lends only what it has and not too much", async () => {
  expect((await refused(() => hub.lend()))[0]).toBe(errorCode.notAllowed);
  expect((await refused(() => lamp.lend({ session: "unknown" })))[0]).toBe(errorCode.notFound);
  lamp.played.put(other, { archivedAt: 5 });
  expect((await refused(() => lamp.lend({ session: other })))[0]).toBe(errorCode.notFound);
  expect((await refused(() => lamp.lend({ renews: "AAAAAAAAAAAAAAAA" })))[0]).toBe(
    errorCode.notFound,
  );
  for (let n = 0; n < maxGuestLoans; n++) lamp.lend();
  expect((await refused(() => lamp.lend()))[0]).toBe(errorCode.limitReached);
});

test("a loan is for one link", async () => {
  const { loan } = await shared();
  expect((await refused(() => hub.make(lampId, loan, { name: "Lee" })))[0]).toBe(
    errorCode.conflict,
  );
  const twice = lamp.lend({ name: "Lee" });
  const made = await Promise.allSettled([
    makeOf(lamp, twice, { name: "Lee" }),
    makeOf(lamp, twice, { name: "Mo" }),
  ]);
  expect(made.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
});

test("a link waits so long for the first copy and no longer, and says why", async () => {
  world.isHubAway = true;
  const loan = lamp.lend();
  const made = refused(() => hub.make(lampId, loan));
  await settle();
  await world.pass(firstCopyMs);
  expect(await made).toEqual([
    errorCode.failed,
    "The computer of this session did not send it. Check that it is on, then try again.",
  ]);
  expect(lamp.state.loans?.[0]?.problem).toMatch(/cannot reach the hub/);
  expect(hub.state.links).toEqual([]);
});

test("both computers say how many watch", async () => {
  const { link, loan } = await shared();
  hub.program.say({ kind: "watching", link: link.id, count: 2 });
  await settle();
  expect(hub.state.links).toMatchObject([{ watching: 2 }]);
  expect(lamp.state.loans).toMatchObject([{ id: loan.id, watching: 2 }]);
  expect(lamp.guests.shared(session)).toEqual({ links: 1, watching: 2 });
  expect(hub.guests.shared(session)).toBeUndefined();
  await hub.guests.stop();
  await settle();
  expect(lamp.guests.shared(session)).toEqual({ links: 1, watching: 0 });
  hub.start();
});

test("the pauses between tries at a hub that is away stay under a minute", async () => {
  vi.spyOn(Math, "random").mockReturnValue(1);
  await shared();
  await hub.guests.stop();
  const portKeeper = createServer().listen(new GuestStore(hub.db).port, "127.0.0.1");
  await once(portKeeper, "listening");
  await world.pass(10 * 60_000, 1000);
  const { calls } = world;
  await world.pass(60_000, 1000);
  expect(world.calls).toBeGreaterThan(calls);
  portKeeper.close();
  await once(portKeeper, "close");
  hub.start();
  await world.pass(60_000, 1000);
  expect(hub.state.links[0]?.problem).toBeUndefined();
  vi.restoreAllMocks();
}, 30_000);

/** The computers sleep: the time goes on and every timer stands still. */
const sleep = (ms: number) => world.clock.jump(ms);

test("what a computer lent ends by the clock, also when its timers stood still", async () => {
  lamp.played.say(session, "Up it goes");
  const { link } = await shared({ lasts: "hour" });
  sleep(8 * hourMs);
  lamp.played.say(session, "Seven hours too late");
  await world.pass(1000);
  expect(JSON.stringify(hub.program.orders)).not.toContain("too late");
  expect(hub.seen(link.id)).toBeUndefined();
  expect(lamp.state.loans).toEqual([]);
});

test("the computer that lends sends nothing after the end, whatever the hub does", async () => {
  lamp.lend({ lasts: "hour" });
  const [loan] = lamp.state.loans!;
  const line = vi.spyOn(LoanLine.prototype, "send");
  await makeOf(lamp, loan!);
  sleep(8 * hourMs);
  line.mockClear();
  lamp.played.say(session, "Too late");
  await world.pass(300);
  expect(line.mock.calls.map(([message]) => message.is)).toEqual(["over"]);
  line.mockRestore();
});

test("a loan that waited too long is not copied when the hub asks for it after a sleep", async () => {
  const loan = lamp.lend();
  await world.pass(1000);
  const { reads } = lamp.played;
  sleep(3 * hourMs);
  const made = refused(() => hub.make(lampId, loan));
  await settle();
  expect((await made)[1]).toMatch(/does not lend this session any more/);
  expect(lamp.played.reads).toBe(reads);
  expect(lamp.notices).toEqual([]);
});

test("a link to a session of the hub ends by the clock, also when its timers stood still", async () => {
  hub.played.say(session, "Up it goes");
  const { link } = await hub.makeOwn({ lasts: "hour" });
  sleep(2 * hourMs);
  hub.played.say(session, "Too late");
  await world.pass(1000);
  expect(hub.seen(link.id)).toBeUndefined();
  expect(JSON.stringify(hub.program.orders)).not.toContain("Too late");
});

test("an end that came during a sleep of the hub is noticed within half a minute without anything new", async () => {
  await hub.makeOwn({ lasts: "hour" });
  sleep(2 * hourMs);
  await world.pass(30_000);
  expect(hub.state.links).toEqual([]);
});

test("a computer that slept without its hub ends what is due within half a minute", async () => {
  await shared({ lasts: "hour" });
  await hub.guests.stop();
  world.isHubAway = true;
  await settle();
  sleep(2 * hourMs);
  await world.pass(30_000);
  expect(lamp.state.loans).toEqual([]);
});

test("one notice is told of each loan, in the words of the hub, also after a restart", async () => {
  const { loan } = await shared();
  const words = {
    guest: loan.id,
    cause: "guest-link",
    title: "A guest link was made for Kim",
    text: "For a day, for “Fly the kite”",
  };
  expect(hub.guests.noticeOf(deskId, loan.id)).toBeUndefined();
  expect(hub.guests.noticeOf(lampId, "AAAAAAAAAAAAAAAA")).toBeUndefined();
  expect(hub.guests.noticeOf(lampId, loan.id)).toEqual(words);
  expect(hub.guests.noticeOf(lampId, loan.id)).toBeUndefined();
  await hub.restart();
  await world.pass(5000);
  expect(hub.guests.noticeOf(lampId, loan.id)).toBeUndefined();
});

test("a notice that comes before the link is made counts as the one of that link", async () => {
  const loan = lamp.lend();
  const made = hub.make(lampId, loan);
  await settle();
  const early = hub.guests.noticeOf(lampId, loan.id);
  await world.pass(1000);
  await made;
  expect(early?.title).toBe("A guest link was made for Kim");
  expect(hub.guests.noticeOf(lampId, loan.id)).toBeUndefined();
  await hub.restart();
  expect(hub.guests.noticeOf(lampId, loan.id)).toBeUndefined();
});

test("a link ends once its computer was away for a day without a break", async () => {
  const { link } = await shared({ lasts: "week" });
  await lamp.guests.stop();
  await settle();
  await world.pass(23 * hourMs, hourMs);
  lamp.start();
  await world.pass(60_000);
  expect(hub.seen(link.id)).toMatchObject({ away: false });
  await lamp.guests.stop();
  await settle();
  await world.pass(23 * hourMs, hourMs);
  expect(hub.state.links).toHaveLength(1);
  await world.pass(hourMs, 60_000);
  expect(hub.state.links).toEqual([]);
  lamp.start();
  await world.pass(60_000);
  expect(lamp.state.loans).toEqual([]);
});

test("the day away is counted on over a restart and a sleep of the hub", async () => {
  await shared({ lasts: "week" });
  await lamp.guests.stop();
  await world.pass(10 * hourMs, hourMs);
  await hub.restart();
  expect(hub.state.links).toHaveLength(1);
  sleep(13 * hourMs);
  await world.pass(60_000);
  expect(hub.state.links).toHaveLength(1);
  await hub.guests.stop();
  sleep(hourMs);
  hub.start();
  await settle();
  expect(hub.state.links).toEqual([]);
});

test("the longest text of characters that take four bytes is lent like any other", async () => {
  lamp.played.say(session, "🪁".repeat(maxItemText));
  const { link } = await shared();
  expect(hub.seen(link.id)).toMatchObject({ away: false, texts: ["🪁".repeat(maxItemText)] });
});

/** Somebody sets the clock back, or the network does. */
const setBack = (ms: number) => world.clock.jump(-ms);

test("a link to a session of the hub lasts no longer when the clock is set back", async () => {
  const { link } = await hub.makeOwn({ lasts: "hour" });
  await world.pass(60_000);
  setBack(5 * hourMs);
  await world.pass(30_000);
  const [shown] = hub.state.links;
  expect(link.until - shown!.until).toBeGreaterThan(5 * hourMs - 60_000);
  expect(shown!.until - shown!.madeAt).toBe(hourMs);
  await world.pass(57 * 60_000);
  expect(hub.state.links).toHaveLength(1);
  await world.pass(3 * 60_000);
  expect(hub.state.links).toEqual([]);
});

test("a loan lasts no longer when the clock is set back, also without the hub", async () => {
  await shared({ lasts: "hour" });
  await hub.guests.stop();
  await world.pass(60_000);
  setBack(5 * hourMs);
  await world.pass(57 * 60_000);
  expect(lamp.state.loans).toHaveLength(1);
  await world.pass(3 * 60_000);
  expect(lamp.state.loans).toEqual([]);
});

test("a clock that is set back does not make the day away longer", async () => {
  await shared({ lasts: "week" });
  await lamp.guests.stop();
  await settle();
  await world.pass(10 * hourMs, hourMs);
  setBack(3 * hourMs);
  await world.pass(13 * hourMs, hourMs);
  expect(hub.state.links).toHaveLength(1);
  await world.pass(hourMs + 60_000);
  expect(hub.state.links).toEqual([]);
});

test("ends that moved with the clock stay so after a restart", async () => {
  const { link } = await shared({ lasts: "day" });
  await world.pass(60_000);
  setBack(5 * hourMs);
  await world.pass(30_000);
  const until = hub.state.links[0]!.until;
  expect(until).toBeLessThan(link.until);
  await hub.restart();
  await lamp.restart();
  expect(hub.state.links).toMatchObject([{ until }]);
  expect(lamp.state.loans?.[0]?.until).toBeLessThan(link.until);
});

test("a clock that was set back while the servers were off is noticed at their start", async () => {
  const { link, loan } = await shared({ lasts: "day" });
  await lamp.guests.stop();
  await hub.guests.stop();
  setBack(5 * hourMs);
  hub.start();
  lamp.start();
  await settle();
  expect(link.until - hub.state.links[0]!.until).toBeGreaterThan(5 * hourMs - 60_000);
  expect(loan.until - lamp.state.loans![0]!.until).toBeGreaterThan(5 * hourMs - 60_000);
});

test("what is made after the clock was set back gets its whole time", async () => {
  await hub.makeOwn();
  setBack(5 * hourMs);
  const { link } = await hub.makeOwn({ name: "Lee", lasts: "hour" });
  const loan = lamp.lend({ lasts: "hour" });
  await world.pass(30_000);
  expect(hub.state.links.find(({ id }) => id === link.id)?.until).toBe(link.until);
  expect(lamp.state.loans).toMatchObject([{ until: loan.until }]);
  expect(link.until - world.clock.now()).toBeGreaterThan(hourMs - 60_000);
});
