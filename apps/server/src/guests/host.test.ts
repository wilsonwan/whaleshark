import { afterEach, expect, test } from "vite-plus/test";
import { connect } from "node:net";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { TestClock } from "../test-sessions.ts";
import {
  againText,
  givenUpText,
  Host,
  neverCheckedText,
  pauses,
  uncheckedText,
  unprovenText,
  type GuestAnswer,
} from "./host.ts";
import { NotKeptIn } from "./launch.ts";
import {
  playedLauncher,
  playWell,
  refusedProof,
  type PlayedLauncher,
  type PlayedProgram,
} from "./test-launcher.ts";
import { dataFrame, maxAnswerBytes, tries, type Order } from "./program/wire.ts";

const link = "AAAAAAAAAAAAAAAA";
const hosts: Host[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.end();
});

function hostOf(launcher: PlayedLauncher) {
  const clock = new TestClock();
  const answers: GuestAnswer[] = [];
  const lines: string[] = [];
  let ups = 0;
  const host = new Host({
    launcher,
    clock,
    log: (line) => lines.push(line),
    home: "/home/robin",
    port: () => 0,
    listening: () => {},
    up: () => ups++,
    answered: (answer) => answers.push(answer),
    changed: () => {},
  });
  hosts.push(host);
  return { host, clock, answers, lines, ups: () => ups };
}

const last = ({ programs }: PlayedLauncher) => programs.at(-1) as PlayedProgram;
/** Lets what was written to the pipes of a played program arrive. */
const settle = () => sleep(20);

test("the program is told nothing of a link before both proofs held", async () => {
  const launcher = playedLauncher();
  const { host, ups } = hostOf(launcher);
  expect(await host.ready()).toBeUndefined();
  expect(last(launcher).orders.map(({ kind }) => kind)).toEqual(["prove", "prove", "begin"]);
  expect(ups()).toBe(1);
});

test.each(tries)(
  "a program that finds it can %s never serves and is not tried again",
  async (name) => {
    const launcher = playedLauncher((order, program) => {
      if (order.kind === "prove")
        program.say({ kind: "proof", proof: { ...refusedProof, [name]: "worked" } });
      else playWell(order, program);
    });
    const { host, clock, ups } = hostOf(launcher);
    expect(await host.ready()).toBe(unprovenText);
    clock.advance(60 * 60_000);
    await settle();
    expect(launcher.programs).toHaveLength(1);
    expect(last(launcher).killed).toBe(true);
    expect(last(launcher).orders.map(({ kind }) => kind)).not.toContain("begin");
    expect(ups()).toBe(0);
    expect(host.port).toBeUndefined();
  },
);

test.each(["ENOENT", "unknown", "ETIMEDOUT"])(
  "a try that ended with %s shows nothing, so the program does not serve",
  async (code) => {
    const launcher = playedLauncher((order, program) => {
      if (order.kind === "prove")
        program.say({ kind: "proof", proof: { ...refusedProof, list: code } });
    });
    expect(await hostOf(launcher).host.ready()).toBe(unprovenText);
  },
);

test("a limit that does not hold stops the program", async () => {
  const unlocked = playedLauncher(playWell, {
    lock: () => Promise.reject(new NotKeptIn("The limit does not hold")),
  });
  expect(await hostOf(unlocked).host.ready()).toBe(unprovenText);
  expect(last(unlocked).killed).toBe(true);
  const elsewhere = playedLauncher(playWell, {
    check: () => Promise.reject(new NotKeptIn("The process is not the guest program")),
  });
  expect(await hostOf(elsewhere).host.ready()).toBe(unprovenText);
  expect(last(elsewhere).orders).toEqual([]);
});

test.each(["check", "lock"] as const)(
  "a %s that fails or is late is tried again, and nothing is served until it passed",
  async (step) => {
    let isLate = true;
    const act = () => (isLate ? Promise.reject(new Error("ETIMEDOUT")) : Promise.resolve());
    const launcher = playedLauncher(playWell, { [step]: act });
    const { host, clock, ups } = hostOf(launcher);
    expect(await host.ready()).toBe(uncheckedText);
    expect(host.problem).toBe(uncheckedText);
    expect(last(launcher).killed).toBe(true);
    expect(last(launcher).orders.map(({ kind }) => kind)).not.toContain("begin");
    expect(ups()).toBe(0);
    isLate = false;
    clock.advance(pauses[0] as number);
    await settle();
    expect(host.up).toBe(true);
    expect(host.problem).toBeUndefined();
    isLate = true;
    last(launcher).end();
    await settle();
    for (const pause of pauses.slice(1)) {
      clock.advance(pause);
      await settle();
    }
    expect(host.problem).toBe(neverCheckedText);
    expect(host.port).toBeUndefined();
  },
);

test("a computer that cannot keep the program in says so and starts nothing", async () => {
  const launcher = playedLauncher();
  launcher.missing = "Guest links need systemd.";
  const { host } = hostOf(launcher);
  expect(await host.ready()).toBe("Guest links need systemd.");
  expect(host.problem).toBe("Guest links need systemd.");
  expect(launcher.programs).toEqual([]);
});

const rubbish: [string, (program: PlayedProgram) => void][] = [
  ["rubbish", (program) => program.stdout.write(Buffer.alloc(64, 0xff))],
  ["a message that nobody knows", (program) => program.say({ kind: "run" } as never)],
  ["a message with more in it", (program) => program.say({ kind: "up", path: "/" } as never)],
  ["a message out of turn", (program) => program.say({ kind: "ready", pid: 4242 })],
  [
    "a message that is too large",
    (program) => program.say({ kind: "suggestion", link, text: "a".repeat(maxAnswerBytes) }),
  ],
  [
    "bytes for a connection that never was",
    (program) => program.stdout.write(dataFrame(9, Buffer.from("a"))),
  ],
  [
    "the end of a connection that never was",
    (program) => program.say({ kind: "close", connection: 9 }),
  ],
  ["the end of a link that was not stopped", (program) => program.say({ kind: "stopped", link })],
  ["an answer to no question", (program) => program.say({ kind: "pong", n: 5 })],
  [
    "too many messages",
    (program) => {
      for (let n = 0; n < 500; n++) program.say({ kind: "watching", link, count: 1 });
    },
  ],
];

test.each(rubbish)(
  "a program that sends %s is ended, and another one starts",
  async (_name, say) => {
    const launcher = playedLauncher();
    const { host, clock, lines } = hostOf(launcher);
    await host.ready();
    const first = last(launcher);
    say(first);
    await settle();
    expect(first.killed).toBe(true);
    expect(host.up).toBe(false);
    expect(host.problem).toBe(againText);
    expect(lines.join("\n")).not.toContain("aaaa");
    clock.advance(pauses[0] as number);
    await settle();
    expect(launcher.programs).toHaveLength(2);
    expect(host.up).toBe(true);
    expect(host.problem).toBeUndefined();
  },
);

test("bytes before the proof end the program", async () => {
  const launcher = playedLauncher((_order, program) =>
    program.stdout.write(dataFrame(1, Buffer.from("a"))),
  );
  const { host } = hostOf(launcher);
  void host.ready();
  await settle();
  expect(last(launcher).killed).toBe(true);
});

test("a program that keeps dying starts with growing pauses, and is given up with the reason", async () => {
  const launcher = playedLauncher();
  const { host, clock } = hostOf(launcher);
  await host.ready();
  for (const [index, pause] of pauses.entries()) {
    last(launcher).end();
    await settle();
    clock.advance(pause - 1);
    await settle();
    expect(launcher.programs).toHaveLength(index + 1);
    clock.advance(1);
    await settle();
    expect(launcher.programs).toHaveLength(index + 2);
  }
  last(launcher).end();
  await settle();
  clock.advance(24 * 60 * 60_000);
  await settle();
  expect(launcher.programs).toHaveLength(pauses.length + 1);
  expect(host.problem).toBe(givenUpText);
  expect(host.port).toBeUndefined();
  expect(await host.ready()).toBeUndefined();
});

test("a program that ran for long starts over with the shortest pause", async () => {
  const launcher = playedLauncher();
  const { host, clock } = hostOf(launcher);
  await host.ready();
  for (let round = 0; round < pauses.length + 2; round++) {
    for (let minute = 0; minute < 11 * 6; minute++) {
      clock.advance(10_000);
      await new Promise(setImmediate);
      await new Promise(setImmediate);
    }
    expect(host.up).toBe(true);
    last(launcher).end();
    await settle();
    clock.advance(pauses[0] as number);
    await settle();
    expect(host.up).toBe(true);
  }
});

test("a program that does not say that a link ended is ended within a second", async () => {
  const launcher = playedLauncher((order, program) => {
    if (order.kind !== "stop") playWell(order, program);
  });
  const { host, clock } = hostOf(launcher);
  await host.ready();
  host.stop(link);
  await settle();
  expect(last(launcher).killed).toBe(false);
  clock.advance(1000);
  expect(last(launcher).killed).toBe(true);
});

test("a program that is ended with a link starts again at once, however often", async () => {
  const launcher = playedLauncher((order, program) => {
    if (order.kind !== "stop") playWell(order, program);
  });
  const { host, clock } = hostOf(launcher);
  await host.ready();
  for (let round = 1; round <= pauses.length + 2; round++) {
    host.stop(link);
    clock.advance(1000);
    await settle();
    expect(launcher.programs).toHaveLength(round + 1);
    expect(host.up).toBe(true);
    expect(host.problem).toBeUndefined();
  }
});

test("a program that does not answer is ended", async () => {
  const launcher = playedLauncher((order, program) => {
    if (order.kind !== "ping") playWell(order, program);
  });
  const { host, clock } = hostOf(launcher);
  await host.ready();
  clock.advance(10_000);
  await settle();
  clock.advance(10_000);
  expect(last(launcher).killed).toBe(true);
});

test("a program that does not start in time is ended", async () => {
  const launcher = playedLauncher(() => {});
  const { host, clock } = hostOf(launcher);
  const ready = host.ready();
  await settle();
  clock.advance(10_000);
  expect(await ready).toBeDefined();
  expect(last(launcher).killed).toBe(true);
});

test("a program that never reads costs the server a bounded amount of memory", async () => {
  let deaf = false;
  const launcher = playedLauncher((order, program) => {
    playWell(order, program);
    if (order.kind === "begin") {
      deaf = true;
      program.stdin.pause();
    }
  });
  const { host } = hostOf(launcher);
  await host.ready();
  expect(deaf).toBe(true);
  const program = last(launcher);
  const order: Order = {
    kind: "items",
    link,
    first: 1,
    items: [{ n: 1, rev: 1, kind: "answer", text: "a".repeat(512 * 1024), state: "done" }],
  };
  for (let n = 0; n < 100 && !program.killed; n++) {
    program.stdin.pause();
    host.send(order);
    expect(program.stdin.writableLength + program.stdin.readableLength).toBeLessThan(
      10 * 1024 * 1024,
    );
  }
  expect(program.killed).toBe(true);
});

test("the pages of the guests lose their connection with the program", async () => {
  const launcher = playedLauncher();
  const { host } = hostOf(launcher);
  await host.ready();
  const socket = connect(host.port as number, "127.0.0.1");
  socket.on("error", () => {});
  await once(socket, "connect");
  await settle();
  expect(host.connections).toBe(1);
  last(launcher).end();
  if (!socket.destroyed) await once(socket, "close");
  expect(host.connections).toBe(0);
});

test("nothing starts again once no link is left", async () => {
  const launcher = playedLauncher();
  const { host, clock } = hostOf(launcher);
  await host.ready();
  last(launcher).end();
  await settle();
  host.end();
  clock.advance(24 * 60 * 60_000);
  await settle();
  expect(launcher.programs).toHaveLength(1);
  expect(host.port).toBeUndefined();
});
