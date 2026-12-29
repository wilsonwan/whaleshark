import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  hubNoticeLifetimeMs,
  hubNoticeSchema,
  maxHubBatch,
  maxHubMembers,
  maxHubNoticeBytes,
  maxHubNotices,
  maxHubTitleLength,
  type EventName,
  type HubNotice,
  type HubState,
  type KeptHubNotice,
  type Notification,
  type Result,
} from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { Directory, type EntityChange } from "../directory.ts";
import type { Call } from "../methods.ts";
import { notificationHandlers } from "../notifications/handlers.ts";
import type { Ssh } from "../phones/ssh.ts";
import { PhonesWorld } from "../phones/test-phones.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import type { Delivery, Way } from "./courier.ts";
import { HubDevices } from "./devices.ts";
import { Hub, type HubOptions } from "./index.ts";
import { lookMs, retryMs } from "./member.ts";
import { visibleLine } from "./notice.ts";

const ids = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`);
const [hubId, lampId, thirdId] = ids as [string, string, string];
const publicKey = (byte: number) => Buffer.alloc(32, byte).toString("base64");
const hostKeys = [{ type: "ssh-ed25519", encoded: "AAAA" }];
const way = { user: "sam", addresses: [{ address: "192.0.2.1", port: 22 }], hostKeys };

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "whaleshark-hub-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const takesAll: Partial<Ssh> = {
  find: async () => ({ host: "127.0.0.1", port: 22, software: "OpenSSH_10.0" }),
  scan: async () => [{ type: "ssh-ed25519", encoded: "AAAA" }],
  reachable: async () => [{ address: "192.0.2.1", port: 22, keys: [], tailnet: false }],
  accepts: async () => "accepted",
};

/** One computer. `restart` gives the same one after its server started again. */
function computer(
  id: string,
  {
    ssh = takesAll,
    db = memoryDatabase(),
    clock = new TestClock(),
    tellsOfChanges = false,
    ...more
  }: {
    ssh?: Partial<Ssh>;
    db?: ReturnType<typeof memoryDatabase>;
    clock?: TestClock;
    tellsOfChanges?: boolean;
  } & Partial<Pick<HubOptions, "account" | "inWsl" | "deliver">> = {},
  before?: { chosen: string | null; name: string },
) {
  const name = before?.name ?? id.slice(0, 1);
  const home = join(root, name, "home");
  const dataDir = join(root, name, "data");
  for (const folder of [home, dataDir]) mkdirSync(folder, { recursive: true });
  let chosen = before?.chosen ?? null;
  let stamp = { at: clock.now(), count: 0, by: "00000000000a-1" };
  const others = new Map<string, unknown>();
  let kept = () => {};
  const sent: HubNotice[][] = [];
  const answers: Delivery[] = [];
  const place = { network: "home" };
  const directory = new Directory();
  const log: string[] = [];
  const hub = new Hub({
    id,
    db,
    dataDir,
    uid: process.getuid!(),
    directory,
    clock,
    log: (line) => log.push(line),
    saved: {
      kept: (name) => ({ name, value: chosen, stamp }),
      value: (name) => (name === "hub.computer" ? chosen : others.get(name)),
      onKept: (name, listener) => {
        if (name === "hub.computer") kept = listener;
      },
    },
    shown: () => ({ icon: "laptop" }),
    displayName: () => "Kiln",
    automationName: () => "Nightly checks",
    account: {
      home,
      user: "sam",
      program: () => ({ node: "/node", entry: "/main.js", dataDir }),
      ssh: ssh as Ssh,
    },
    notify: (notice) => notifications.say(notice),
    inWsl: false,
    deliver: async (_way, notices) => {
      sent.push([...notices]);
      return answers.shift() ?? "taken";
    },
    network: () => place.network,
    ...more,
  });
  const told: Notification[] = [];
  const notifications = notificationHandlers(
    directory,
    clock,
    () => {},
    (notice) => {
      if (notice.change !== undefined) {
        told.push(notice);
        if (!tellsOfChanges) return;
      }
      hub.made(notice);
    },
    undefined,
    (session, request) => hub.answered(session, request),
    undefined,
    (mission) => hub.quieted(mission),
  );
  const keysPath = join(home, ".ssh/authorized_keys");
  return {
    hub,
    notifications,
    db,
    clock,
    directory,
    sent,
    answers,
    place,
    log,
    dataDir,
    keysPath,
    told,
    others,
    choose(next: string | null, of = { at: clock.now(), count: 0, by: "00000000000a-1" }) {
      stamp = of;
      chosen = next;
      kept();
    },
    state: () => client(hub).call("hub.subscribe", {}) as HubState,
    keys: () => (existsSync(keysPath) ? readFileSync(keysPath, "utf8") : ""),
    session: (data: object, session = "s1") =>
      directory.put({
        kind: "session",
        id: session,
        data: {
          title: "Fix the login page",
          project: "p1",
          state: "working",
          unread: true,
          parent: null,
          ...data,
        },
      } as unknown as EntityChange),
    restart: () => {
      void hub.stop();
      return computer(id, { ssh, db, clock, tellsOfChanges, ...more }, { chosen, name });
    },
  };
}
type Computer = ReturnType<typeof computer>;

function client(hub: Hub) {
  const events: { name: EventName; data: unknown }[] = [];
  const call = {
    sendEvent: (name: EventName, data: unknown) => events.push({ name, data }),
    subscribe: () => {},
  } as unknown as Call;
  return {
    events,
    notices: () =>
      events.flatMap(({ name, data }) =>
        name === "hub.notices" ? (data as { notices: KeptHubNotice[] }).notices : [],
      ),
    call: (method: keyof Hub["handlers"], params: object): unknown =>
      hub.handlers[method](params as never, call),
  };
}

const lineOf = (hub: Computer) => / hub-take ([0-9a-f]{32})/.exec(hub.keys())![1]!;
const failed = (at = 1) => ({ state: "error", unread: true, lastActivity: at });
const asks = (id: string) => ({ state: "needs-you", request: { id, kind: "approval" } });

/** Lets a delivery that runs come to its end. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
async function pass(one: Computer, ms = 1000) {
  one.clock.advance(ms);
  await settle();
}

async function joined() {
  const lamp = computer(lampId);
  lamp.choose(hubId);
  await client(lamp.hub).call("hub.key", { hub: hubId });
  client(lamp.hub).call("hub.join", { hub: hubId, ...way });
  lamp.hub.start();
  await pass(lamp);
  expect(lamp.sent.splice(0)).toEqual([[]]);
  lamp.directory.put({ kind: "project", id: "p1", data: { name: "shop" } } as never);
  return lamp;
}

async function hubWith(...members: string[]) {
  const kiln = computer(hubId);
  kiln.choose(hubId);
  kiln.hub.start();
  const lines: string[] = [];
  for (const [index, member] of members.entries()) {
    const before = kiln.keys();
    const admitted = await client(kiln.hub).call("hub.admit", {
      computer: member,
      name: "Lamp",
      key: publicKey(index + 1),
    });
    expect(admitted).toEqual({ state: "admitted", user: "sam", addresses: way.addresses });
    lines.push(/ hub-take ([0-9a-f]{32})/.exec(kiln.keys().replace(before, ""))![1]!);
  }
  return { kiln, lines };
}

const notice = (number: number, text = "Tests failed") => ({
  id: `n${number}`,
  session: `s${number}`,
  cause: "failed",
  request: null,
  at: 1,
  text,
});

test("a notice leaves with its words, and its end follows once the hub has it", async () => {
  const lamp = await joined();
  lamp.session({});
  lamp.session({
    ...asks("r1"),
    title: "Fix\u202e the\nlogin page",
    line: { kind: "request", text: "Wants to run pnpm test" },
  });
  await pass(lamp);
  const [[first]] = lamp.sent.splice(0) as [[HubNotice]];
  expect(first).toMatchObject({
    session: "s1",
    cause: "needs-you",
    request: { id: "r1", kind: "approval" },
    title: "Fix the login page",
    project: "shop",
    text: "Wants to run pnpm test",
  });
  expect(hubNoticeSchema.safeParse(first).success).toBe(true);
  lamp.session({ unread: false });
  await pass(lamp);
  expect(lamp.sent).toEqual([[{ id: first.id, session: "s1", schedule: undefined, ended: true }]]);
  await pass(lamp, hubNoticeLifetimeMs);
  expect(lamp.sent).toHaveLength(1);
});

test("a failed automation is handed over by its name", async () => {
  const lamp = await joined();
  const run = (outcome: string, at: number) =>
    lamp.directory.put({
      kind: "schedule",
      id: "a".repeat(22),
      data: { enabled: true, nextDueAt: null, updatedAt: 1, lastRun: { outcome, at } },
    } as never);
  run("starting", 1);
  run("failed", 1);
  await pass(lamp);
  expect(lamp.sent.splice(0)).toMatchObject([
    [{ schedule: "a".repeat(22), cause: "automation-failed", title: "Nightly checks" }],
  ]);
  run("sent", 2);
  await pass(lamp);
  expect(lamp.sent).toMatchObject([[{ schedule: "a".repeat(22), ended: true }]]);
});

test("a notice that is over before it left never leaves", async () => {
  const lamp = await joined();
  lamp.session({});
  lamp.session(failed());
  lamp.session({ archivedAt: 5 });
  await pass(lamp, 60_000);
  expect(lamp.sent).toEqual([]);
});

test("a hub that cannot be reached is tried again with growing pauses, and old notices are dropped", async () => {
  const lamp = await joined();
  lamp.answers.push(...Array<Delivery>(200).fill("unreachable"));
  lamp.session({});
  lamp.session(failed());
  await pass(lamp);
  for (const [index, pause] of retryMs.entries()) {
    expect(lamp.sent).toHaveLength(index + 1);
    await pass(lamp, pause - 1);
    expect(lamp.sent).toHaveLength(index + 1);
    await pass(lamp, 1);
  }
  const { link } = lamp.state();
  expect(link).toMatchObject({ state: "failed", message: expect.stringContaining("192.0.2.1") });
  expect(link!.message).toContain("Tailscale");
  for (let hours = 0; hours < 50; hours++) await pass(lamp, 30 * 60_000);
  expect(lamp.sent.at(-1)).toEqual([]);
  lamp.answers.splice(0);
  await pass(lamp, 30 * 60_000);
  expect(lamp.state().link).toMatchObject({ state: "reached" });
});

test.each(["a new network", "a sleep"])(
  "after %s a notice that waits leaves without the rest of the pause",
  async (what) => {
    const lamp = await joined();
    lamp.answers.push(...Array<Delivery>(retryMs.length).fill("unreachable"));
    lamp.session({});
    lamp.session(failed());
    await pass(lamp);
    for (const pause of retryMs.slice(0, -1)) await pass(lamp, pause);
    lamp.sent.splice(0);
    await pass(lamp, 2 * lookMs);
    expect(lamp.sent).toEqual([]);
    if (what === "a sleep") lamp.clock.jump(3 * lookMs);
    else lamp.place.network = "office";
    await pass(lamp, lookMs);
    await pass(lamp);
    expect(lamp.sent).toMatchObject([[{ session: "s1", cause: "failed" }]]);
    expect(lamp.state().link).toMatchObject({ state: "reached" });
  },
);

test("what waits, and an end that came while the server was off, survive a restart", async () => {
  const lamp = await joined();
  lamp.session({});
  lamp.session(failed());
  lamp.session({}, "s2");
  lamp.session(failed(), "s2");
  await pass(lamp);
  expect(lamp.sent.at(-1)).toHaveLength(2);
  lamp.answers.push("unreachable");
  lamp.session({}, "s3");
  lamp.session(failed(), "s3");
  await pass(lamp);

  const again = lamp.restart();
  again.session(failed(), "s1");
  again.session(failed(), "s3");
  again.hub.start();
  await pass(again);
  expect(again.sent.flat()).toHaveLength(2);
  expect(again.sent.flat()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ session: "s2", ended: true }),
      expect.objectContaining({ session: "s3", cause: "failed" }),
    ]),
  );
});

test("a computer that the hub's SSH server holds off waits, and says so", async () => {
  const lamp = await joined();
  lamp.answers.push("blocked");
  lamp.session({});
  lamp.session(failed());
  await pass(lamp);
  expect(lamp.state().link).toMatchObject({
    state: "new",
    message: expect.stringContaining("It tries again by itself"),
  });
  await pass(lamp, retryMs[0]! + 1000);
  expect(lamp.state().link).toMatchObject({ state: "reached" });
  expect(lamp.state().link).not.toHaveProperty("message");
});

test("a computer that was refused stops asking until it has something", async () => {
  const lamp = await joined();
  lamp.answers.push("gone");
  lamp.session({});
  lamp.session(failed());
  await pass(lamp);
  expect(lamp.state().link).toMatchObject({ state: "refused" });
  await pass(lamp, 2 * hubNoticeLifetimeMs);
  const { length } = lamp.sent;
  await pass(lamp, hubNoticeLifetimeMs);
  expect(lamp.sent).toHaveLength(length);
});

test("another hub, or none, takes the key away, and the new hub hears what still stands", async () => {
  const lamp = await joined();
  lamp.session({});
  lamp.session(failed());
  await pass(lamp);
  const file = join(lamp.dataDir, "hub/key");
  const { key } = lamp.state().link!;
  expect(readFileSync(file, "utf8")).toContain("PRIVATE KEY");
  lamp.choose(thirdId);
  expect(existsSync(file)).toBe(false);
  expect(lamp.state()).toMatchObject({ hub: thirdId, link: { state: "new" } });
  await expect(client(lamp.hub).call("hub.key", { hub: hubId })).rejects.toThrow(/Another hub/);
  const made = (await client(lamp.hub).call("hub.key", { hub: thirdId })) as { key: string };
  expect(made.key).not.toBe(key);
  client(lamp.hub).call("hub.join", { hub: thirdId, ...way });
  lamp.sent.splice(0);
  await pass(lamp);
  expect(lamp.sent).toMatchObject([[{ session: "s1", cause: "failed" }]]);
  expect(lamp.log.join("\n")).not.toContain(made.key);

  lamp.choose(null);
  expect(existsSync(join(lamp.dataDir, "hub"))).toBe(false);
  expect(lamp.state()).toEqual({ hub: null, stays: "sleeps", removed: [] });
  expect(lamp.db.prepare("SELECT count(*) AS n FROM hub_outbox").get()).toEqual({ n: 0 });
});

test("without a hub nothing is kept or sent", async () => {
  const lamp = computer(lampId);
  lamp.hub.start();
  lamp.session({});
  lamp.session(failed());
  await pass(lamp, 60_000);
  expect(lamp.sent).toEqual([]);
  expect(lamp.db.prepare("SELECT count(*) AS n FROM hub_outbox").get()).toEqual({ n: 0 });
  expect(() => client(lamp.hub).call("hub.follow", {})).toThrow(/not the hub/);
});

test("a computer that is the hub itself keeps its own notices without SSH", async () => {
  const { kiln } = await hubWith();
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  kiln.session({});
  kiln.session(failed());
  await pass(kiln);
  expect(phone.notices()).toMatchObject([{ computer: hubId, notice: { session: "s1" } }]);
  kiln.session({ unread: false });
  await pass(kiln);
  expect(phone.notices()).toMatchObject([{}, { computer: hubId, notice: { ended: true } }]);
  expect(kiln.sent).toEqual([]);
  expect(kiln.state().link).toBeUndefined();
});

test("another computer has nothing to say of the guests of the hub", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  const { session: _session, ...about } = notice(1);
  const claimed = { ...about, guest: "a", cause: "guest-link", request: null, title: "Made" };
  phone.call("hub.take", { member: lines[0], notices: [claimed, notice(2)] });
  expect(phone.notices()).toEqual([{ seq: 1, computer: lampId, notice: notice(2) }]);
});

test("another computer tells of a link to what it lent, once and in the words of the hub, and of nothing else about guests", async () => {
  const { kiln, lines } = await hubWith(lampId, thirdId);
  const words = { title: "A guest link was made for Kim", text: "For a day, for “Kites”" };
  const waiting = new Set(["a"]);
  kiln.hub.useGuests({
    noticeOf: (computer, loan) =>
      computer === lampId && waiting.delete(loan)
        ? { guest: loan, cause: "guest-link", ...words }
        : undefined,
    computerRemoved: () => {},
    hubChanged: () => {},
    joined: () => {},
  });
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  const { session: _session, ...about } = notice(1);
  const told = { ...about, guest: "a", cause: "guest-link", request: null, title: "Made" };
  phone.call("hub.take", { member: lines[1], notices: [told] });
  phone.call("hub.take", {
    member: lines[0],
    notices: [
      { ...told, id: "n7", guest: "b" },
      { ...told, id: "n8", guest: ["a"] },
      { ...told, id: "n9", cause: "guests-on" },
      { id: "n10", guest: "a", ended: true },
      { ...told, project: "Another", text: "Anything" },
      ...Array.from({ length: 40 }, (_, n) => ({ ...told, id: `m${n}`, title: `Read this ${n}` })),
    ],
  });
  const { id, at, guest, cause, request } = told;
  expect(phone.notices()).toEqual([
    { seq: 1, computer: lampId, notice: { id, at, guest, cause, request, ...words } },
  ]);
});

test("another computer tells which hub it learned of, and says nothing of shared MCP servers", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  const { session: _session, ...about } = notice(1);
  const told = {
    ...about,
    change: "hub",
    cause: "hub-changed",
    request: null,
    title: "Kiln is your hub now",
    by: "00000000000a",
  };
  phone.call("hub.take", {
    member: lines[0],
    notices: [told, { ...told, id: "n2", change: "mcp-1", cause: "mcp-shared" }],
  });
  expect(phone.notices()).toMatchObject([{ computer: lampId, notice: told }]);
});

test("every computer that learns of another hub tells the same, with the app that chose it", async () => {
  const kiln = computer(hubId, { tellsOfChanges: true });
  const lamp = computer(lampId, { tellsOfChanges: true });
  lamp.others.set(`computer.${hubId}`, {
    id: hubId,
    name: "Attic",
    user: "sam",
    addresses: [],
    hostKeys: [],
  });
  const stamp = { at: kiln.clock.now(), count: 0, by: "00000000000b-2" };
  kiln.choose(hubId, stamp);
  lamp.clock.advance(60_000);
  lamp.choose(hubId, stamp);
  expect(kiln.told).toMatchObject([
    { change: "hub", cause: "hub-changed", title: "Kiln is your hub now", by: "00000000000b" },
  ]);
  expect(lamp.told).toEqual([{ ...kiln.told[0], title: "Attic is your hub now" }]);
  await pass(kiln);
  const phone = client(kiln.hub);
  expect(phone.call("hub.follow", {})).toMatchObject({
    notices: [],
  });
  kiln.hub.start();
  await pass(kiln);
  expect(phone.notices()).toMatchObject([
    { computer: hubId, notice: { id: kiln.told[0]!.id, by: "00000000000b" } },
  ]);
  lamp.choose(null);
  expect(lamp.told[1]).toMatchObject({ change: "hub", title: "The hub was turned off" });
  expect(lamp.told[1]!.id).not.toBe(lamp.told[0]!.id);
});

test("a computer that learns of the hub a day later, or of the same one again, tells nothing", () => {
  const lamp = computer(lampId);
  const stamp = { at: lamp.clock.now(), count: 0, by: "00000000000a-1" };
  lamp.clock.advance(24 * 60 * 60_000 + 1);
  lamp.choose(hubId, stamp);
  lamp.choose(hubId);
  expect(lamp.told).toEqual([]);
});

test("a hub whose name nobody knows here is another computer", () => {
  const lamp = computer(lampId);
  lamp.choose(hubId, { at: lamp.clock.now(), count: 0, by: "server-1" });
  expect(lamp.told).toMatchObject([{ title: "Another computer is your hub now" }]);
  expect(lamp.told[0]!.by).toBeUndefined();
});

test("the sender is the line, whatever a notice says", async () => {
  const { kiln, lines } = await hubWith(lampId, thirdId);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  const claimed = { ...notice(1), computer: hubId, member: lines[0], seq: 99 };
  phone.call("hub.take", { member: lines[1], notices: [claimed] });
  expect(phone.notices()).toEqual([{ seq: 1, computer: thirdId, notice: notice(1) }]);
  phone.call("hub.take", {
    member: lines[0],
    notices: [{ id: "n1", session: "s1", ended: true }],
  });
  const { notices } = phone.call("hub.follow", {}) as { notices: KeptHubNotice[] };
  expect(notices).toMatchObject([
    { computer: thirdId, notice: { cause: "failed" } },
    { computer: lampId, notice: { ended: true } },
  ]);
  expect(await phone.call("hub.take", { member: "f".repeat(32), notices: [] })).toEqual({
    state: "gone",
  });
});

test("each phone gets every notice once, and catches up from where it was", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const [one, two] = [client(kiln.hub), client(kiln.hub)];
  const start = one.call("hub.follow", {}) as { epoch: string; seq: number };
  two.call("hub.follow", {});
  const take = (...notices: unknown[]) => one.call("hub.take", { member: lines[0], notices });
  take(notice(1));
  take(notice(1), notice(2));
  take({ id: "n1", session: "s1", ended: true });
  take(notice(1));
  for (const phone of [one, two])
    expect(phone.notices().map(({ seq, notice: { id } }) => [seq, id])).toEqual([
      [1, "n1"],
      [2, "n2"],
      [3, "n1"],
    ]);
  const catchUp = (after: object) =>
    (one.call("hub.follow", { after }) as { notices: KeptHubNotice[] }).notices.map(
      ({ seq }) => seq,
    );
  expect(catchUp({ epoch: start.epoch, seq: 2 })).toEqual([3]);
  expect(catchUp({ epoch: "x".repeat(22), seq: 2 })).toEqual([2, 3]);
});

test("one computer that sends too much loses its oldest notices and no other's", async () => {
  const { kiln, lines } = await hubWith(lampId, thirdId);
  const phone = client(kiln.hub);
  const kept = (of: string) =>
    (phone.call("hub.follow", {}) as { notices: KeptHubNotice[] }).notices.filter(
      ({ computer: from }) => from === of,
    );
  const send = (line: string, from: number, count: number, text?: string) => {
    for (let at = from; at < from + count; at += maxHubBatch)
      phone.call("hub.take", {
        member: line,
        notices: Array.from({ length: Math.min(maxHubBatch, from + count - at) }, (_, index) =>
          notice(at + index, text),
        ),
      });
  };
  send(lines[0]!, 0, 1);
  send(lines[1]!, 0, maxHubNotices + 30);
  expect(kept(lampId)).toHaveLength(1);
  expect(kept(thirdId).map(({ notice: { id } }) => id)).toEqual(
    Array.from({ length: maxHubNotices }, (_, index) => `n${index + 30}`),
  );
  const long = (number: number) => ({
    ...notice(number, "🐋".repeat(160)),
    title: "🐋".repeat(200),
    project: "🐋".repeat(100),
  });
  for (let at = 0; at < 100; at += 25)
    phone.call("hub.take", {
      member: lines[1],
      notices: Array.from({ length: 25 }, (_, index) => long(at + index)),
    });
  const rest = kept(thirdId);
  const bytes = rest.map(({ notice: one }) => Buffer.byteLength(JSON.stringify(one)));
  expect(bytes.reduce((sum, one) => sum + one)).toBeLessThanOrEqual(maxHubNoticeBytes);
  expect(rest.at(-1)!.notice.id).toBe("n99");
  expect(kept(lampId)).toHaveLength(1);
});

test("a notice the hub cannot read is left out, and the others are kept", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  phone.call("hub.take", {
    member: lines[0],
    notices: [
      null,
      "text",
      { ...notice(1), text: "two\nlines" },
      { ...notice(2), title: "x".repeat(maxHubTitleLength + 1) },
      { ...notice(3), title: "gnp.\u202Eexe" },
      { ...notice(4), session: "../../etc" + "x".repeat(400) },
      { ...notice(5), request: null, cause: "needs-you" },
      { ...notice(6), schedule: "a".repeat(22) },
      { ...notice(7), url: "https://example.com", command: "rm" },
    ],
  });
  expect(phone.notices().map(({ notice: one }) => one)).toEqual([notice(7)]);
});

test("nothing is kept longer than a day, also with a clock that is ahead", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  const ahead = { ...notice(1), at: kiln.clock.now() + 10 * hubNoticeLifetimeMs };
  phone.call("hub.take", { member: lines[0], notices: [ahead] });
  expect(phone.notices()).toMatchObject([{ notice: { at: kiln.clock.now() } }]);
  const count = () => kiln.db.prepare("SELECT count(*) AS n FROM hub_notices").get()!.n;
  kiln.clock.advance(hubNoticeLifetimeMs - 1);
  expect(count()).toBe(1);
  kiln.clock.advance(1);
  expect(count()).toBe(0);
});

test("a hub that starts again keeps its notices and gives them all to a phone that was there before", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  const { epoch } = phone.call("hub.follow", {}) as { epoch: string };
  phone.call("hub.take", { member: lines[0], notices: [notice(1)] });
  const again = kiln.restart();
  const after = client(again.hub).call("hub.follow", { after: { epoch, seq: 1 } });
  expect(after).toMatchObject({ seq: 1, notices: [{ seq: 1, notice: { id: "n1" } }] });
  expect(await client(again.hub).call("hub.take", { member: lines[0], notices: [] })).toEqual({
    state: "taken",
  });
});

test("a removed computer hands over nothing, loses its notices, and comes back only when it is added again", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  phone.call("hub.take", { member: lines[0], notices: [notice(1)] });
  phone.call("hub.remove", { computer: lampId, name: "Lamp" });
  expect(kiln.keys()).toBe("");
  expect(await phone.call("hub.take", { member: lines[0], notices: [notice(2)] })).toEqual({
    state: "gone",
  });
  expect(phone.call("hub.follow", {})).toMatchObject({ notices: [] });
  const admit = { computer: lampId, name: "Lamp", key: publicKey(1) };
  expect(await phone.call("hub.admit", admit)).toEqual({ state: "removed" });
  kiln.choose(null);
  kiln.choose(hubId);
  expect(kiln.state().removed).toEqual([{ computer: lampId, name: "Lamp" }]);
  expect(await phone.call("hub.admit", admit)).toEqual({ state: "removed" });
  expect(await phone.call("hub.admit", { ...admit, again: true })).toMatchObject({
    state: "admitted",
  });
  expect(kiln.state()).toMatchObject({ members: [{ computer: lampId }], removed: [] });
});

test.each([
  ["removed", /removed/],
  ["hub restarted", /hub changed/],
  ["line deleted", /line/],
] as const)("a computer stays out if admission is interrupted: %s", async (change, reason) => {
  let asked = () => {};
  const asking = new Promise<void>((resolve) => (asked = resolve));
  let answer = (_taken: "accepted") => {};
  const kiln = computer(hubId, {
    ssh: {
      ...takesAll,
      accepts: () => {
        asked();
        return new Promise((resolve) => (answer = resolve));
      },
    },
  });
  kiln.choose(hubId);
  const app = client(kiln.hub);
  const admitted = app.call("hub.admit", { computer: lampId, name: "Lamp", key: publicKey(1) });
  await asking;
  expect(kiln.keys()).toContain("whaleshark-hub");
  if (change === "removed") app.call("hub.remove", { computer: lampId, name: "Lamp" });
  else if (change === "hub restarted") {
    kiln.choose(null);
    kiln.choose(hubId);
  } else writeFileSync(kiln.keysPath, "");
  answer("accepted");
  await expect(admitted).rejects.toThrow(reason);
  expect(kiln.keys()).toBe("");
  expect(kiln.state().members).toEqual([]);
});

test("a hub that is turned off keeps no line, computer or notice, and tells its phones", async () => {
  const { kiln, lines } = await hubWith(lampId, thirdId);
  writeFileSync(kiln.keysPath, `# mine\nssh-rsa AAAA me\n${kiln.keys()}`);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  phone.call("hub.take", { member: lines[0], notices: [notice(1)] });
  kiln.choose(lampId);
  expect(kiln.keys()).toBe("# mine\nssh-rsa AAAA me\n");
  expect(phone.events.at(-1)).toEqual({ name: "hub.gone", data: {} });
  expect(kiln.state().members).toBeUndefined();
  for (const table of ["hub_members", "hub_notices"])
    expect(kiln.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
  expect(await phone.call("hub.take", { member: lines[0], notices: [] })).toEqual({
    state: "gone",
  });
});

test("a hub that starts again drops a line it does not know, and a computer whose line is gone", async () => {
  const { kiln, lines } = await hubWith(lampId, thirdId);
  const [lamp, third] = kiln.keys().trim().split("\n") as [string, string];
  expect(lamp).toContain(lines[0]);
  const unknown = third.replaceAll(lines[1]!, "e".repeat(32));
  writeFileSync(kiln.keysPath, `# mine\n${lamp}\n${unknown}\n`);
  const again = kiln.restart();
  expect(again.keys()).toBe(`# mine\n${lamp}\n`);
  expect(again.state()).toMatchObject({
    members: [{ computer: lampId }],
    removed: [{ computer: thirdId, name: "Lamp" }],
  });
});

test("the same computer with a new key has one line, and another cannot use its key", async () => {
  const { kiln } = await hubWith(lampId);
  const app = client(kiln.hub);
  const first = lineOf(kiln);
  const admit = (of: string, key: string) =>
    app.call("hub.admit", { computer: of, name: "Lamp", key });
  await admit(lampId, publicKey(1));
  expect(lineOf(kiln)).toBe(first);
  await Promise.all([admit(lampId, publicKey(8)), admit(lampId, publicKey(9))]);
  expect(kiln.keys().trim().split("\n")).toHaveLength(1);
  expect(kiln.state().members).toMatchObject([{ key: publicKey(9) }]);
  expect(await admit(thirdId, publicKey(9))).toMatchObject({ state: "failed" });
  expect(kiln.state().members).toHaveLength(1);
});

test("a hub is full at its limit", async () => {
  const { kiln } = await hubWith();
  const app = client(kiln.hub);
  const states: string[] = [];
  for (let index = 0; index <= maxHubMembers; index++) {
    const id = `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
    const params = { computer: id, name: "Lamp", key: publicKey(index) };
    states.push(((await app.call("hub.admit", params)) as { state: string }).state);
  }
  expect(states.filter((state) => state === "admitted")).toHaveLength(maxHubMembers);
  expect(states.at(-1)).toBe("failed");
});

test("a computer that cannot be the hub of others says so before and leaves no line", async () => {
  const windows = computer(hubId, { inWsl: true });
  expect(windows.state()).toMatchObject({
    stays: "sleeps",
    closed: expect.stringContaining("Windows"),
  });
  windows.choose(hubId);
  const params = { computer: lampId, name: "Lamp", key: publicKey(1) };
  expect(await client(windows.hub).call("hub.admit", params)).toMatchObject({ state: "failed" });

  for (const [ssh, words] of [
    [{ find: async () => undefined }, "No SSH server is running on Kiln"],
    [{ accepts: async () => "no-keys" as const }, "does not take keys"],
    [{ accepts: async () => "refused" as const }, "did not take the key"],
    [{ reachable: async () => [] }, "no address"],
  ] as const) {
    const kiln = computer(thirdId, { ssh: { ...takesAll, ...ssh } });
    kiln.choose(thirdId);
    const failure = (await client(kiln.hub).call("hub.admit", params)) as { message: string };
    expect(failure).toMatchObject({ state: "failed" });
    expect(failure.message).toContain(words);
    expect(failure.message).not.toContain("phone");
    expect(kiln.keys()).toBe("");
    expect(kiln.state().members).toEqual([]);
  }
});

test("a hub that cannot ask its SSH server for a moment says when to ask again", async () => {
  const params = { computer: lampId, name: "Lamp", key: publicKey(1) };
  for (const ssh of [
    { find: async () => "blocked" as const },
    { scan: async () => [] },
    { accepts: async () => "blocked" as const },
  ]) {
    const kiln = computer(thirdId, { ssh: { ...takesAll, ...ssh } });
    kiln.choose(thirdId);
    expect(await client(kiln.hub).call("hub.admit", params)).toMatchObject({
      state: "failed",
      message: expect.stringContaining("takes no new connections for a moment"),
      waitMs: 15_000,
    });
    expect(kiln.keys()).toBe("");
    expect(kiln.state().members).toEqual([]);
  }
});

test("removal tells the owner which key to remove when the file cannot be changed", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const phone = client(kiln.hub);
  writeFileSync(join(root, "elsewhere"), kiln.keys());
  rmSync(kiln.keysPath);
  symlinkSync(join(root, "elsewhere"), kiln.keysPath);
  expect(() => phone.call("hub.remove", { computer: lampId, name: "Lamp" })).toThrow(
    `On the hub, open ~/.ssh/authorized_keys and remove only the line that ends in ${lines[0]}.`,
  );
  expect(await phone.call("hub.take", { member: lines[0], notices: [] })).toEqual({
    state: "gone",
  });
});

test("a hub whose keys file cannot be changed says that the keys are still there", async () => {
  const { kiln } = await hubWith(lampId);
  const lines = kiln.keys();
  writeFileSync(join(root, "elsewhere"), lines);
  rmSync(kiln.keysPath);
  symlinkSync(join(root, "elsewhere"), kiln.keysPath);
  kiln.choose(null);
  expect(kiln.state().problem).toContain("still on this computer");
  rmSync(kiln.keysPath);
  writeFileSync(kiln.keysPath, lines);
  const again = kiln.restart();
  expect(again.keys()).toBe("");
  expect(again.state().problem).toBeUndefined();
});

test("a text is one line without tricks, cut to its limit", () => {
  expect(visibleLine(" a\r\n\tb\u200b\u202e ", 10)).toBe("a b");
  expect(visibleLine("\u0000\u200b", 10)).toBeUndefined();
  expect(visibleLine("🐋".repeat(20), 5)).toBe("🐋🐋🐋🐋…");
});

test("a way keeps its latest addresses first, and only the new host keys", async () => {
  const lamp = await joined();
  const other = { address: "100.64.0.1", port: 22 };
  const next = {
    user: "sam",
    addresses: [other],
    hostKeys: [{ type: "ssh-rsa", encoded: "BBBB" }],
  };
  client(lamp.hub).call("hub.join", { hub: hubId, ...next });
  const stored = JSON.parse(String(lamp.db.prepare("SELECT way FROM hub_link").get()!.way)) as Way;
  expect(stored).toEqual({ ...next, addresses: [other, ...way.addresses] });
  expect(readFileSync(join(lamp.dataDir, "hub/known_hosts"), "utf8")).toBe(
    "whaleshark-hub ssh-rsa BBBB\n",
  );
});

test("the hub tells where it is only to a computer that joined", async () => {
  const { kiln, lines } = await hubWith(lampId);
  const take = (member: string) =>
    client(kiln.hub).call("hub.take", { member, notices: [] }) as Promise<unknown>;
  expect(await take(lines[0]!)).toEqual({ state: "taken" });
  let known: Way["addresses"] = [];
  kiln.hub.tellAddresses(async () => known);
  expect(await take(lines[0]!)).toEqual({ state: "taken" });
  known = [...way.addresses, { address: "100.99.98.97", port: 22 }];
  expect(await take(lines[0]!)).toEqual({ state: "taken", addresses: known });
  expect(await take("f".repeat(32))).toEqual({ state: "gone" });
});

test("a computer delivers its next notice where a waiting device report found the hub", async () => {
  const { kiln, lines } = await hubWith(lampId);
  kiln.hub.useDevices(undefined, () => null);
  const phone = client(kiln.hub);
  phone.call("hub.follow", {});
  let current = way.addresses[0]!;
  kiln.hub.tellAddresses(async () => [current]);
  const lamp = computer(lampId, {
    deliver: async (to, notices) => {
      if (!to.addresses.some((one) => one.address === current.address)) return "unreachable";
      const devices = notices.length
        ? undefined
        : { on: true, applied: 0, elsewhere: [], description: null, wait: true };
      const reply = (await phone.call("hub.take", {
        member: lines[0],
        notices,
        devices,
      })) as Result<"hub.take">;
      if (reply.addresses) to.told?.(reply.addresses);
      return reply.state;
    },
  });
  lamp.choose(hubId);
  await client(lamp.hub).call("hub.key", { hub: hubId });
  client(lamp.hub).call("hub.join", { hub: hubId, ...way });
  lamp.hub.start();
  await pass(lamp);
  current = { address: "10.98.7.2", port: 22 };
  await pass(kiln, 25000);
  lamp.session({});
  lamp.session(failed());
  await pass(lamp);
  expect(phone.notices()).toMatchObject([{ computer: lampId, notice: { session: "s1" } }]);
});

test("device reports belong to the member on the line and stop waiting when membership ends", async () => {
  const { kiln, lines } = await hubWith(lampId);
  kiln.hub.useDevices(undefined, () => null);
  const hub = client(kiln.hub);
  const take = (devices: object) =>
    hub.call("hub.take", { member: lines[0], notices: [], devices });
  const report = { on: true, applied: 0, elsewhere: [], description: null };
  await expect(
    take({ ...report, description: { ...way, id: thirdId, name: "Another" } }),
  ).rejects.toThrow(/own/);
  const list = { hub: hubId, seq: 0, devices: [], removed: [] };
  expect(await take(report)).toEqual({ state: "taken", devices: list });
  const waiting = take({ ...report, wait: true });
  await pass(kiln, 25000);
  expect(await waiting).toEqual({ state: "taken", devices: list });
  const removed = take({ ...report, wait: true });
  hub.call("hub.remove", { computer: lampId, name: "Lamp" });
  expect(await removed).toEqual({ state: "gone" });
  expect(await take(report)).toEqual({ state: "gone" });
});

test("sign out leaves hub approvals in place even if the device paired directly first", async () => {
  const { db, clock } = computer(hubId);
  const world = new PhonesWorld(root);
  const owner = await world.letIn(1, "Owner");
  const existing = await world.letIn(2, "Direct");
  await world.letIn(3, "Other");
  const devices = new HubDevices({
    id: hubId,
    db,
    clock,
    phones: world.phones,
    current: () => null,
    way: () => ({ ...way, folder: root }),
  });
  devices.use(hubId);
  const call = { phone: owner.id, transfers: {} } as Call;
  const reports: boolean[] = [];
  const stop = world.phones.follow((listed) =>
    reports.push(!!listed.find((d) => d.id === existing.id)?.byHub),
  );
  for (const byte of [2, 4]) {
    await devices.handlers["hub.approveDevice"](
      {
        key: publicKey(byte),
        name: "Same",
        device: byte === 2 ? "phone" : "computer",
        by: "abcdef123456",
      },
      call,
    );
    expect(reports.at(-1)).toBe(true);
  }
  expect(await world.phones.signOutOthers(call)).toEqual({
    removed: 1,
    keptByHub: 2,
    keyElsewhere: false,
  });
  expect(world.phones.list().phones).toMatchObject([
    { id: owner.id },
    { id: existing.id, byHub: true },
    { key: publicKey(4), byHub: true, device: "computer" },
  ]);
  const status = await devices.handlers["hub.devices"]({}, call);
  expect(status.list?.devices.map(({ key }) => key)).toEqual([publicKey(2), publicKey(4)]);
  stop();
  devices.stop();
});

test("a device added after the switch preview requires a new review", async () => {
  const { db, clock } = computer(hubId);
  const world = new PhonesWorld(root);
  const owner = await world.letIn(1, "Owner");
  const devices = new HubDevices({
    id: hubId,
    db,
    clock,
    phones: world.phones,
    current: () => null,
    way: () => ({ ...way, folder: root }),
  });
  devices.use(hubId);
  const call = { phone: owner.id, transfers: {} } as Call;
  const approve = (key: string) =>
    devices.handlers["hub.approveDevice"](
      { key, name: "Phone", device: "phone", by: "abcdef123456" },
      call,
    );
  const change = devices.handlers["hub.switchDevices"];
  const off = { hub: hubId, on: false };
  await change({ hub: hubId, on: true }, call);
  await approve(publicKey(2));
  expect(await change(off, call)).toMatchObject({ done: false, affected: [{ key: publicKey(2) }] });
  await approve(publicKey(3));
  await expect(change({ ...off, keep: [] }, call)).rejects.toThrow(
    "The devices changed. Try again.",
  );
  expect(await devices.handlers["hub.devices"]({}, call)).toMatchObject({
    enabledFor: hubId,
    affected: [{ key: publicKey(2) }, { key: publicKey(3) }],
  });
  expect(await change(off, call)).toMatchObject({ done: false });
  expect(await change({ ...off, keep: [] }, call)).toMatchObject({ done: true });
  devices.stop();
});

test("device exchanges back off for ten failures and reset after success or a local change", async () => {
  const lamp = computer(lampId);
  const { clock, db } = lamp;
  const start = clock.now();
  const times: number[] = [];
  const devices = new HubDevices({
    id: lampId,
    db,
    clock,
    phones: new PhonesWorld(root).phones,
    current: () => null,
    way: () => ({ ...way, folder: root }),
    deliver: async (to) => {
      times.push((clock.now() - start) / 1000);
      if (times.length === 11) to.devices!({ hub: hubId, seq: 0, devices: [], removed: [] });
      return times.length % 2 ? "taken" : "failed";
    },
  });
  const change = (on: boolean) =>
    devices.handlers["hub.switchDevices"]({ hub: hubId, on }, {} as Call);
  devices.use(hubId);
  await change(true);
  for (const seconds of [0, 3, 6, 12, 24, 48, 60, 60, 60, 60, 60, 3, 3])
    await pass(lamp, seconds * 1000);
  expect(times).toEqual([0, 3, 9, 21, 45, 93, 153, 213, 273, 333, 393, 396, 399]);
  const expectReset = async () => {
    const count = times.length;
    await pass(lamp, 0);
    await pass(lamp, 3000);
    expect(times).toHaveLength(count + 2);
  };
  devices.joined();
  await expectReset();
  devices.use(hubId);
  await expectReset();
  await change(false);
  await expectReset();
  devices.stop();
});

test("a queued notice leaves after writing becomes possible again, even while idle", async () => {
  const lamp = await joined();
  lamp.session({});
  lamp.session(failed());
  lamp.db.exec("PRAGMA query_only = ON");
  await pass(lamp);
  expect(lamp.sent).toEqual([]);
  expect(lamp.log.at(-1)).toContain("Could not hand notices");
  lamp.db.exec("PRAGMA query_only = OFF");
  await pass(lamp, retryMs[0]!);
  expect(lamp.sent).toMatchObject([[{ session: "s1", cause: "failed" }]]);
});

test("answering a coordinator ends only that question for phones catching up", async () => {
  const { kiln } = await hubWith();
  kiln.session({ mission: { id: "m1" } });
  kiln.notifications.about("s1", { cause: "needs-you", request: { id: "q2", kind: "question" } });
  await pass(kiln);
  const catchUp = () => client(kiln.hub).call("hub.follow", {});
  kiln.notifications.answered("s1", "q1");
  await pass(kiln);
  expect(catchUp()).toMatchObject({ notices: [{ notice: { request: { id: "q2" } } }] });
  kiln.notifications.answered("s1", "q2");
  await pass(kiln);
  expect(catchUp()).toMatchObject({ notices: [{ notice: { session: "s1", ended: true } }] });
});

test("a notice of a project names it and its thread, and keeps the folder apart", async () => {
  const lamp = await joined();
  const line = { kind: "request", text: "Which colour?" };
  const put = (kind: "mission" | "mission-thread", id: string, title: string) =>
    lamp.directory.put({ kind, id, data: { title } } as unknown as EntityChange);
  const tell = async (session: string, data: object, before: object = {}) => {
    lamp.session({ mission: { id: "m", part: "t" }, ...before }, session);
    lamp.session({ mission: { id: "m", part: "t" }, ...data }, session);
    await pass(lamp);
    return lamp.sent.splice(0).flat()[0];
  };
  const asking = (id: string) => ({ ...asks(id), title: "Session", line });
  expect(await tell("s1", asking("r1"))).toMatchObject({ title: "Session", text: line.text });

  put("mission", "m", "The new shop");
  expect(await tell("s2", asking("r2"))).toMatchObject({
    title: "The new shop",
    text: "Session: Which colour?",
    project: "shop",
  });
  put("mission-thread", "t", `Fix the login ${"a".repeat(80)}`);
  const thread = `Fix the login ${"a".repeat(45)}…`;
  for (const parent of [null, "s2"])
    expect(await tell(`s3${parent}`, { ...asking("r3"), parent })).toMatchObject({
      title: "The new shop",
      text: `${thread}: Which colour?`,
      project: "shop",
    });
  put("mission-thread", "t", "Fix the login");
  expect(await tell("s4", { ...asking("r4"), line: undefined })).toMatchObject({
    text: "Fix the login: Needs you",
  });
  const about = (session: string, cause: string) =>
    lamp.notifications.about(session, { cause, request: null });
  lamp.session({ ...failed(), mission: { id: "m", part: "t" } }, "s5");
  about("s5", "failed");
  await pass(lamp);
  expect(lamp.sent.splice(0).flat()).toMatchObject([
    { title: "The new shop", text: "Fix the login", project: "shop" },
  ]);
  const answer = { kind: "answer", text: "The login works." };
  lamp.session({ state: "done", mission: { id: "m" }, line: answer }, "s6");
  about("s6", "finished");
  await pass(lamp);
  expect(lamp.sent.splice(0).flat()).toMatchObject([
    { cause: "finished", title: "The new shop", text: "The login works.", project: "shop" },
  ]);
});

test("a project that is made quiet ends its notices, and so does a thread that works well again", async () => {
  const lamp = await joined();
  const ends = async () => {
    await pass(lamp);
    return lamp.sent.splice(0).flat();
  };
  const part = { mission: { id: "m", part: "t" } };
  for (const id of ["s1", "s2", "s3"]) {
    lamp.session({ ...failed(), ...(id !== "s3" && part) }, id);
    lamp.notifications.about(id, { cause: "failed", request: null });
  }
  await ends();
  lamp.session({ state: "working", ...part }, "s1");
  expect(await ends()).toEqual([]);
  lamp.session({ state: "done", ...part }, "s1");
  expect(await ends()).toMatchObject([{ session: "s1", ended: true }]);
  lamp.notifications.quiet("m");
  expect(await ends()).toMatchObject([{ session: "s2", ended: true }]);
});

test("turning the hub off cancels admissions still waiting for SSH discovery", async () => {
  let searches = 0;
  const kiln = computer(hubId, {
    ssh: {
      ...takesAll,
      find: async (...args) => {
        if (++searches === 1) {
          kiln.choose(null);
          kiln.choose(hubId);
        }
        return takesAll.find!(...args);
      },
    },
  });
  kiln.choose(hubId);
  const app = client(kiln.hub);
  const admission = (computer: string) =>
    app.call("hub.admit", { computer, name: "Lamp", key: publicKey(1) });
  const first = admission(lampId);
  const queued = admission(thirdId);
  await Promise.all(
    [first, queued].map(async (result) => {
      await expect(result).rejects.toThrow(/hub changed/);
    }),
  );
  expect(kiln.state().members).toEqual([]);
});
