import { setTimeout as pause } from "node:timers/promises";
import { expect, onTestFinished, test } from "vite-plus/test";
import { lookAgainMs } from "./line-up.ts";
import { oftenAway } from "./sharing.ts";
import { twoComputers } from "./test-two-computers.ts";

type Started = { session: { id: string }; computer: string };
const any = { computer: "any", text: "Build it" };
const refusal = (words: string) => ({ error: expect.stringContaining(words) });
const isHeldUp = Symbol("held up");

function world(options?: Parameters<typeof twoComputers>[0]) {
  const both = twoComputers(options);
  const { lamp, desk } = both;
  onTestFinished(() => {
    expect(lamp.failed).toEqual([]);
    expect(desk.failed).toEqual([]);
  });
  const start = (tool = "subagent_start", input: object = {}) =>
    lamp.result<Started>(tool, { ...any, ...input });
  /** Lets the time pass until the call ends. */
  const inTime = async <T>(call: Promise<T>): Promise<T> => {
    while (await isWaiting(call)) lamp.clock.advance(lookAgainMs);
    return call;
  };
  return { ...both, start, inTime };
}

const isWaiting = async (call: Promise<unknown>) =>
  (await Promise.race([call, pause(50, isHeldUp)])) === isHeldUp;

test.each(["session_start", "subagent_start"])(
  "%s goes to the computer with the most room",
  async (tool) => {
    const h = world();
    h.link.lampIs = { cpuPercent: 90 };
    const away = await h.start(tool);
    expect(away.computer).toBe("Desk");
    expect(h.desk.data(away.session.id).state).toBe("working");

    h.link.lampIs = {};
    h.link.deskIs = { cpuPercent: 90 };
    const here = await h.start(tool);
    expect(here.computer).toBe("this one");
    expect(h.lamp.data(here.session.id).state).toBe("working");
  },
);

test("several that start at once are spread", async () => {
  const h = world();
  h.link.lampIs = { turn: "never" };
  h.link.deskIs = { atOnce: 2 };
  const calls = [1, 2, 3].map(() => h.start("session_start"));
  await Promise.all(calls.slice(0, 2));
  expect(await isWaiting(calls[2]!)).toBe(true);
  h.link.deskIs = { atOnce: 3 };
  expect((await h.inTime(calls[2]!)).computer).toBe("Desk");
});

test("when all are full, the call waits, says so and keeps its place", async () => {
  const h = world();
  h.link.lampIs = h.link.deskIs = { working: 4 };
  for (const _ of ["the first time", "when it asks again"])
    expect(await h.inTime(h.lamp.result("session_start", any))).toMatchObject({
      started: false,
      waiting: true,
      place: 1,
    });
  const again = h.start("session_start");
  expect(await isWaiting(again)).toBe(true);
  h.link.deskIs = {};
  expect((await h.inTime(again)).computer).toBe("Desk");
});

test("nothing is chosen before the person switched it on", async () => {
  const h = world();
  h.link.shares = false;
  expect(await h.lamp.call("session_start", any)).toEqual(refusal("did not let this computer"));
  expect(await h.lamp.call("session_list", { computer: "any" })).toEqual(
    refusal("Give the name of one computer"),
  );
});

test("work that cannot leave this computer stays here", async () => {
  const h = world();
  h.link.lampIs = { cpuPercent: 90 };
  h.link.repository = {
    branch: "local-only",
    upstream: null,
    counts: { conflicted: 0, staged: 0, unstaged: 0, untracked: 0 },
  } as never;
  expect((await h.start()).computer).toBe("this one");
});

test("the agent hears why no computer can take the work", async () => {
  const h = world();
  h.link.lampIs = { turn: "never" };
  h.breaks();
  expect(await h.lamp.call("session_start", any)).toEqual(
    refusal("Lamp is never chosen by itself. Desk cannot be reached now"),
  );
});

test("a computer that is often away comes last", async () => {
  const h = world();
  h.link.lampIs = { cpuPercent: 90 };
  h.away.lineChanged("elsewhere", true);
  for (let time = 0; time < oftenAway; time++) {
    h.comesBack();
    h.breaks();
  }
  h.comesBack();
  expect((await h.start("session_start")).computer).toBe("this one");
});

test("a computer does not count as away when this one slept or changed its network", async () => {
  const h = world();
  h.link.lampIs = { cpuPercent: 90 };
  for (let time = 0; time < oftenAway; time++) {
    h.comesBack();
    h.breaks(true);
  }
  h.comesBack();
  expect((await h.start("session_start")).computer).toBe("Desk");
});
