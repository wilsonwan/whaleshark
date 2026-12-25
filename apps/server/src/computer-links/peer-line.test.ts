import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import type { startSsh } from "../hub/courier.ts";
import { hubTakeLine } from "../hub/program.ts";
import { TestClock } from "../test-sessions.ts";
import { lookMs, PeerLine } from "./peer-line.ts";
import { linkVersion, written, type Said } from "./wire.ts";

const minute = 60_000;
const settle = async () => {
  for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
};

/** Stands in for `ssh`, with a computer on the other side that the test plays. */
class PlayedSsh extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();

  says(message: Said): void {
    this.stdout.write(written(message));
  }
  end(): void {
    this.emit("close", 255);
  }
}

let clock: TestClock;
let started: PlayedSsh[];
let askedHub: number;
let ended: number;
let network: string;
let line: PeerLine;

beforeEach(() => {
  clock = new TestClock();
  started = [];
  askedHub = 0;
  ended = 0;
  network = "home";
  line = new PeerLine({
    computer: "desk",
    clock,
    log: () => {},
    way: { user: "sam", folder: "/", addresses: [{ address: "192.0.2.1", port: 22 }] },
    hubWay: {
      open: async () => {
        askedHub++;
        return undefined;
      },
    },
    network: () => network,
    changed: () => {},
    said: () => {},
    ended: () => {
      ended++;
      line.stop({ saysGoodbye: true });
    },
    random: () => 0.5,
    start: ((...[, , , , options]: Parameters<typeof startSsh>) => {
      const ssh = new PlayedSsh();
      started.push(ssh);
      options?.signal?.addEventListener("abort", () => ssh.end(), { once: true });
      return ssh;
    }) as unknown as typeof startSsh,
  });
});
afterEach(() => line.stop());

async function opens(): Promise<PlayedSsh> {
  clock.advance(0);
  await settle();
  const ssh = started.at(-1)!;
  ssh.stdout.write(hubTakeLine("open"));
  ssh.says({ is: "open", link: linkVersion });
  await settle();
  expect(line.state).toBe("open");
  return ssh;
}

async function anHourPasses(): Promise<void> {
  for (let passed = 0; passed < 60; passed++) {
    clock.advance(minute);
    await settle();
  }
}

test("a line that said goodbye never tries again", async () => {
  const ssh = await opens();
  line.stop({ saysGoodbye: true });
  ssh.end();
  await settle();
  await anHourPasses();
  expect(started).toHaveLength(1);
  expect(askedHub).toBe(0);
});

test("a line that the other computer ended never tries again", async () => {
  const ssh = await opens();
  ssh.says({ is: "ended" });
  await settle();
  expect(ended).toBe(1);
  await anHourPasses();
  expect(started).toHaveLength(1);
  expect(askedHub).toBe(0);
});

test("a line that broke tries again", async () => {
  const ssh = await opens();
  ssh.end();
  await settle();
  clock.advance(minute);
  await settle();
  expect(started).toHaveLength(2);
});

test.each<[string, boolean, () => void]>([
  ["while nothing changed here", false, () => {}],
  ["right after this computer slept", true, () => clock.jump(10 * minute)],
  ["right after the network here changed", true, () => (network = "train")],
  [
    "soon after this computer noticed that it slept",
    true,
    () => {
      clock.jump(10 * minute);
      clock.advance(lookMs);
    },
  ],
  [
    "soon after this computer noticed another network",
    true,
    () => {
      network = "train";
      clock.advance(lookMs);
    },
  ],
  [
    "long after this computer slept",
    false,
    () => {
      clock.jump(10 * minute);
      clock.advance(5 * minute);
    },
  ],
])("tells whether a break %s may come from here", async (_when, mayBe, happens) => {
  const ssh = await opens();
  clock.advance(5 * minute);
  happens();
  ssh.end();
  await settle();
  expect(line.state).toBe("unreachable");
  expect(line.hasMoved).toBe(mayBe);
});
