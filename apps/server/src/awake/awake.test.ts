import type { AwakeProblem, SessionBackground } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import { Directory } from "../directory.ts";
import { TestClock } from "../test-sessions.ts";
import { Awake, checkMs } from "./awake.ts";

interface Block {
  released: boolean;
  /** Answers the check that waits. */
  answer: (problem?: AwakeProblem) => Promise<void>;
  checks: number;
}

let directory: Directory;
let clock: TestClock;
let blocks: Block[];
let reported: (AwakeProblem | undefined)[];
let lines: string[];
let enabled: boolean;
let awake: Awake;

beforeEach(() => {
  directory = new Directory();
  clock = new TestClock();
  blocks = [];
  reported = [];
  lines = [];
  enabled = true;
  awake = new Awake({
    block: () => {
      let settle: (problem?: AwakeProblem) => void = () => {};
      const block: Block = {
        released: false,
        checks: 0,
        answer: async (problem) => {
          settle(problem);
          await new Promise(setImmediate);
        },
      };
      blocks.push(block);
      return {
        check: () => {
          block.checks++;
          return new Promise((resolve) => (settle = resolve));
        },
        release: () => (block.released = true),
      };
    },
    enabled: () => enabled,
    report: (problem) => reported.push(problem),
    clock,
    log: (line) => lines.push(line),
  });
  awake.observe(directory);
});

function put(
  id: string,
  state: "working" | "needs-you" | "done",
  background?: SessionBackground[],
): void {
  directory.put({
    kind: "session",
    id,
    data: {
      project: "p",
      agent: "fake",
      title: "A session",
      state,
      created: 1,
      lastActivity: 1,
      ...(background && { background }),
    },
  });
}

const held = () => blocks.map((block) => !block.released);

test("sleep is blocked from the first session that works to the last", () => {
  put("a", "done");
  expect(held()).toEqual([]);
  put("a", "working");
  put("b", "working");
  put("a", "done");
  expect(held()).toEqual([true]);
  put("b", "done");
  expect(held()).toEqual([false]);
});

test("a session that waits for a person lets go", () => {
  put("a", "working");
  put("a", "needs-you");
  expect(held()).toEqual([false]);
  put("a", "working");
  expect(held()).toEqual([false, true]);
});

test("what an agent runs in the background holds on until it ended", () => {
  const work = { id: "w", kind: "command", text: "npm test", since: 1, canStop: true };
  put("a", "done", [work]);
  expect(held()).toEqual([true]);
  put("a", "done", [{ ...work, end: { at: 2, how: "done" } }]);
  expect(held()).toEqual([false]);
});

test("a session removed while it works lets go", () => {
  put("a", "working");
  directory.forgetSessions(["a"]);
  expect(held()).toEqual([false]);
});

test("a background job holds on after its session's turn", () => {
  put("a", "working");
  awake.setJobs(true);
  put("a", "done");
  expect(held()).toEqual([true]);
  awake.setJobs(false);
  expect(held()).toEqual([false]);
});

test("the switch lets go at once, forgets the problem and takes hold again", async () => {
  put("a", "working");
  await blocks[0]!.answer("unavailable");
  expect(reported).toEqual(["unavailable"]);
  enabled = false;
  awake.update();
  expect(held()).toEqual([false]);
  expect(reported.at(-1)).toBeUndefined();
  put("b", "working");
  expect(held()).toEqual([false]);
  enabled = true;
  awake.update();
  expect(held()).toEqual([false, true]);
});

test("a held block is checked every minute, and a problem is logged once", async () => {
  put("a", "working");
  const [block] = blocks;
  await block!.answer("sign-in-screen");
  clock.advance(checkMs);
  expect(block!.checks).toBe(2);
  await block!.answer("sign-in-screen");
  clock.advance(checkMs);
  await block!.answer();
  expect(reported).toEqual(["sign-in-screen", "sign-in-screen", undefined]);
  expect(lines).toHaveLength(1);
  put("a", "done");
  clock.advance(checkMs);
  expect(block!.checks).toBe(3);
});

test("a check that ends after the release reports nothing and starts no other", async () => {
  put("a", "working");
  put("a", "done");
  await blocks[0]!.answer("unavailable");
  expect(reported).toEqual([]);
  expect(clock.pending).toBe(0);
});

test("nothing is held after the stop", () => {
  put("a", "working");
  awake.stop();
  put("b", "working");
  expect(held()).toEqual([false]);
});
