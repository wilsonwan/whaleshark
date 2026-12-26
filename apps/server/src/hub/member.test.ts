import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { atEachAddress, type Delivery, type Way, type WayToHub } from "./courier.ts";
import { Member, retryMs } from "./member.ts";

const [hubId, thirdId] = ["1", "3"].map(
  (digit) => `${digit.repeat(8)}-0000-4000-8000-000000000000`,
) as [string, string];
const at = (address: string, port = 22) => ({ address, port });
const [typed, local, moved, tailnet] = [
  at("192.0.2.1"),
  at("10.98.7.1"),
  at("10.98.7.2"),
  at("100.99.98.97"),
];
const way: Way = {
  user: "sam",
  addresses: [typed],
  hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
};

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "whaleshark-member-"));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

/** A computer that joined its hub, and what it tried there since. */
async function joined(withdraw?: (to: WayToHub, signal: AbortSignal) => Promise<Delivery>) {
  const clock = new TestClock();
  const db = memoryDatabase();
  const ways: WayToHub[] = [];
  const sent: unknown[] = [];
  const withdrawals: WayToHub[] = [];
  const answers: Delivery[] = [];
  const start = (hub: string | null = hubId) => {
    const member = new Member({
      db,
      dataDir,
      directory: new Directory(),
      clock,
      log: () => {},
      takeOwn: () => {},
      automationName: () => undefined,
      changed: () => {},
      deliver: async (to, notices, signal, devices) => {
        if (devices) {
          expect(devices.on).toBe(false);
          withdrawals.push(to);
          const answer = withdraw ? await withdraw(to, signal) : (answers.shift() ?? "taken");
          if (answer === "taken") to.devices?.({ hub: hubId, seq: 0, devices: [], removed: [] });
          return answer;
        }
        ways.push(to);
        sent.push(notices);
        return "taken";
      },
      network: () => "home",
    });
    member.use(hub, false);
    member.start();
    return member;
  };
  const member = start();
  const pass = async (ms = 1000) => {
    clock.advance(ms);
    await new Promise((resolve) => setImmediate(resolve));
  };
  await member.key(hubId);
  member.join({ hub: hubId, ...way });
  await pass();
  expect(sent.splice(0)).toEqual([[]]);
  const restart = () => {
    member.stop();
    return { member: start() };
  };
  return { member, db, ways, sent, pass, restart, start, withdrawals, answers };
}

test("a computer keeps up with where its hub is, also after a restart", async () => {
  const lamp = await joined();
  const addresses = () => lamp.member.way!.addresses;
  lamp.ways.at(-1)!.told!([local, tailnet]);
  expect(addresses()).toEqual([local, tailnet, typed]);
  lamp.ways.at(-1)!.told!([moved]);
  expect(addresses()).toEqual([moved, tailnet, typed]);
  lamp.ways.at(-1)!.told!([]);
  expect(addresses()).toEqual([moved, tailnet, typed]);
  expect(lamp.restart().member.way!.addresses).toEqual([moved, tailnet, typed]);
  const kept = JSON.parse(String(lamp.db.prepare("SELECT way FROM hub_link").get()!.way)) as Way;
  expect(kept).toMatchObject(way);
});

test("a hub that is found at another address is asked soon where else it is", async () => {
  const lamp = await joined();
  lamp.ways.at(-1)!.told!([local, tailnet]);
  lamp.member.way!.worked!(local);
  await lamp.pass(60_000);
  expect(lamp.sent).toEqual([]);

  lamp.member.way!.worked!(tailnet);
  expect(lamp.member.way!.addresses).toEqual([tailnet, local, typed]);
  await lamp.pass();
  expect(lamp.sent.splice(0)).toEqual([[]]);
  lamp.ways.at(-1)!.told!([moved, tailnet]);
  lamp.member.way!.worked!(tailnet);
  await lamp.pass(60_000);
  expect(lamp.sent).toEqual([]);
  expect(lamp.member.way!.addresses).toEqual([tailnet, moved, typed]);

  lamp.member.way!.worked!(typed);
  expect(lamp.restart().member.way!.addresses).toEqual([typed, moved, tailnet]);
});

test("a hub cannot send a computer to itself, to the internet or to a name", async () => {
  const lamp = await joined();
  const own = Object.values(networkInterfaces()).flatMap((list) => list ?? []);
  const lies = [
    ...own.map(({ address }) => address),
    "127.0.0.1",
    "127.0.0.2",
    "::1",
    "0.0.0.0",
    "::",
    "169.254.1.1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "8.8.8.8",
    "2001:db8::1",
    "example.com",
    "-oProxyCommand=x",
  ].map((address) => at(address));
  lamp.ways.at(-1)!.told!([...lies, local]);
  expect(lamp.member.way!.addresses).toEqual([local, typed]);
  lamp.ways.at(-1)!.told!(Array.from({ length: 20 }, (_, index) => at(`10.98.6.${index + 1}`)));
  expect(lamp.member.way!.addresses).toHaveLength(5);
  expect(lamp.member.way!.addresses).toContainEqual(typed);
});

test("what a hub told is over when the computer joins again or gets another hub", async () => {
  const lamp = await joined();
  const before = lamp.ways.at(-1)!;
  before.told!([local]);
  lamp.member.join({ hub: hubId, ...way });
  expect(lamp.member.way!.addresses).toEqual([typed]);
  before.told!([moved]);
  before.worked!(moved);
  expect(lamp.member.way!.addresses).toEqual([typed]);
  lamp.member.use(thirdId, false);
  expect(lamp.member.way).toBeUndefined();
});

test.each(["taken", "gone", "refused"] as const)(
  "leaving retries until the old hub answers %s, even after a restart",
  async (answer) => {
    const lamp = await joined();
    lamp.answers.push("unreachable", "unreachable", answer);
    lamp.member.withdrawDevices();
    lamp.member.use(null, false);
    await lamp.pass(0);
    const folder = lamp.withdrawals[0]!.folder;
    await lamp.pass(retryMs[0]);
    expect(lamp.withdrawals).toHaveLength(2);
    expect(existsSync(join(folder, "key"))).toBe(true);
    lamp.member.stop();
    const again = lamp.start(null);
    await lamp.pass(1000);
    expect(lamp.withdrawals).toHaveLength(3);
    expect(lamp.withdrawals[2]).toMatchObject({ folder, addresses: [typed], user: way.user });
    expect(existsSync(folder)).toBe(false);
    again.stop();
    lamp.start(null);
    await lamp.pass(60_000);
    expect(lamp.withdrawals).toHaveLength(3);
  },
);

test("a withdrawal reaches the hub after four slow addresses", async () => {
  const clock = new TestClock();
  const tried: string[] = [];
  const lamp = await joined(async (to, signal) => {
    const result = await atEachAddress(
      to,
      async ({ address }, seconds) => {
        tried.push(address);
        if (address === typed.address) return { state: "taken" as const };
        clock.advance(seconds * 1000);
        return { state: "unreachable" as const };
      },
      signal,
    );
    return result.state;
  });
  lamp.member.way!.told!([local, moved, tailnet, at("10.98.7.3")]);
  using _timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    clock.setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  lamp.member.withdrawDevices();
  lamp.member.use(null, false);
  await lamp.pass(0);
  expect(tried).toHaveLength(5);
  expect(existsSync(lamp.withdrawals[0]!.folder)).toBe(false);
});
