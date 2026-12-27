import { isDeepStrictEqual } from "node:util";
import { afterEach, expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import { DeviceBusy, DeviceUses } from "./device-use.ts";

const phone = "emulator-5554";
const settled = () => new Promise((resolve) => setImmediate(resolve));
let uses: DeviceUses | undefined;
afterEach(() => uses?.stop());

function setup() {
  const clock = new TestClock();
  const working = new Set(["one", "two"]);
  let isHeld = false;
  const shown: unknown[] = [];
  const own = new DeviceUses({
    clock,
    isWorking: (session) => working.has(session),
    isHeld: () => isHeld,
    changed: () => {
      const use = own.of(phone);
      if (!isDeepStrictEqual(use, shown.at(-1))) shown.push(use);
    },
  });
  uses = own;
  const done: string[] = [];
  return {
    uses: own,
    clock,
    working,
    shown,
    done,
    hold: (value: boolean) => (isHeld = value),
    act: (session: string, name = session, signal = new AbortController().signal) => {
      const outcome = own.run(phone, session, "tap", signal, async () => {
        done.push(name);
        return name;
      });
      outcome.catch(() => {});
      return outcome;
    },
    /** Lets what waits look again each second, as it does with a real clock. */
    pass: async (seconds: number) => {
      for (let second = 0; second < seconds; second++) {
        clock.advance(1_000);
        await settled();
      }
    },
  };
}

test("an agent acts at once on a device that nobody uses, and is shown while its turn goes on", async () => {
  const { uses, act, pass, working } = setup();
  expect(uses.of(phone)).toBeUndefined();
  expect(await act("one")).toBe("one");
  expect(uses.of(phone)).toEqual({ session: "one", act: "tap" });
  await pass(3);
  expect(uses.of(phone)).toEqual({ session: "one" });
  working.delete("one");
  await pass(1);
  expect(uses.of(phone)).toBeUndefined();
});

test("the agent of another session waits until the first one is done, and is told after a minute", async () => {
  const { act, pass, working, done } = setup();
  await act("one");
  const refused = act("two");
  await pass(59);
  expect(done).toEqual(["one"]);
  await pass(1);
  await expect(refused).rejects.toMatchObject({ session: "one" });
  const allowed = act("two");
  await pass(1);
  working.delete("one");
  await pass(1);
  expect(await allowed).toBe("two");
  expect(done).toEqual(["one", "two"]);
});

test("an agent that did nothing for three minutes no longer keeps the device", async () => {
  const { act, pass } = setup();
  await act("one");
  await pass(130);
  const other = act("two");
  await pass(49);
  await pass(1);
  expect(await other).toBe("two");
});

test("two actions of one session follow one another", async () => {
  const { uses, act, pass } = setup();
  let finish = () => {};
  const first = uses.run(phone, "one", "type", new AbortController().signal, async () => {
    await new Promise<void>((resolve) => (finish = resolve));
    return "first";
  });
  await settled();
  const second = act("one", "second");
  await pass(5);
  expect(uses.of(phone)).toEqual({ session: "one", act: "type" });
  finish();
  expect(await first).toBe("first");
  expect(await second).toBe("second");
});

test("the agent waits from the first touch, until 30 seconds after the last one", async () => {
  const { uses, act, pass, done, shown } = setup();
  await act("one");
  uses.touched(phone);
  expect(uses.of(phone)).toEqual({ session: "one", person: {} });
  const waiting = act("one", "later");
  await pass(15);
  uses.touched(phone);
  await pass(19);
  expect(uses.of(phone)).toEqual({ session: "one", person: {} });
  shown.length = 0;
  await pass(10);
  expect(shown.filter(Boolean)).toEqual(
    [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((goesOnIn) => ({ session: "one", person: { goesOnIn } })),
  );
  expect(done).toEqual(["one"]);
  await pass(1);
  expect(await waiting).toBe("later");
});

test("a touch while the seconds count down stops the count", async () => {
  const { uses, act, pass } = setup();
  await act("one");
  uses.touched(phone);
  await pass(25);
  expect(uses.of(phone)).toMatchObject({ person: { goesOnIn: 5 } });
  uses.touched(phone);
  expect(uses.of(phone)).toEqual({ session: "one", person: {} });
});

test("a finger that rests on the screen keeps the agent waiting", async () => {
  const { uses, act, pass, hold, done } = setup();
  hold(true);
  uses.touched(phone);
  const waiting = act("one");
  await pass(45);
  expect(done).toEqual([]);
  hold(false);
  await pass(15);
  await expect(waiting).rejects.toBeInstanceOf(DeviceBusy);
  await expect(waiting).rejects.toMatchObject({ session: undefined });
});

test("a desktop call resumes after a person keeps control for more than a minute", async () => {
  const { uses, pass } = setup();
  const desktop = "desktop/one";
  uses.touched(desktop);
  const waiting = uses.run(desktop, "one", "tap", new AbortController().signal, async () => "done");
  waiting.catch(() => {});
  for (let i = 0; i < 5; i++) {
    await pass(15);
    uses.touched(desktop);
  }
  expect(uses.of(desktop)).toMatchObject({ person: {} });
  uses.giveBack(desktop);
  await expect(waiting).resolves.toBe("done");
});

test("the agent goes on when the person gives the device back", async () => {
  const { uses, act, done } = setup();
  uses.touched(phone);
  const waiting = act("one");
  await settled();
  expect(done).toEqual([]);
  uses.giveBack(phone);
  expect(await waiting).toBe("one");
});

test("looking never waits, and is shown only for the agent that uses the device", async () => {
  const { uses, act } = setup();
  uses.touched(phone);
  expect(await uses.look(phone, "two", "look", async () => "seen")).toBe("seen");
  expect(uses.of(phone)).toBeUndefined();
  uses.giveBack(phone);
  await act("one");
  await uses.look(phone, "two", "look", async () => {
    expect(uses.of(phone)).toEqual({ session: "one", act: "tap" });
  });
  await uses.look(phone, "one", "look", async () => {
    expect(uses.of(phone)).toEqual({ session: "one", act: "look" });
  });
});

test("a call that is cancelled stops waiting", async () => {
  const { uses, act, clock } = setup();
  uses.touched(phone);
  const stop = new AbortController();
  const waiting = act("one", "one", stop.signal);
  await settled();
  stop.abort(new Error("The turn ended"));
  await expect(waiting).rejects.toThrow("The turn ended");
  uses.stop();
  expect(clock.pending).toBe(0);
});
