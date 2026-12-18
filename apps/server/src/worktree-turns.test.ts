import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { MethodError } from "./method-error.ts";
import { TestClock } from "./test-sessions.ts";
import { maxWaitingWorktreeChanges, WorktreeTurns, worktreeBusyMessage } from "./worktree-turns.ts";

const limitMs = 1000;
const timedOut = () => new MethodError(errorCode.timedOut, "too late");

interface Held {
  release(): void;
  fail(error: Error): void;
  started: boolean;
}

function holder(): { held: Held; work: () => Promise<string> } {
  let release = () => {};
  let fail: (error: Error) => void = () => {};
  const held: Held = {
    started: false,
    release: () => release(),
    fail: (error) => fail(error),
  };
  return {
    held,
    work: () => {
      held.started = true;
      return new Promise<string>((resolve, reject) => {
        release = () => resolve("done");
        fail = reject;
      });
    },
  };
}

async function settled(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: error instanceof MethodError ? error.code : String(error) }),
  );
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("WorktreeTurns", () => {
  test("a change in a repository waits for the one before it, and one in another repository does not", async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const first = holder();
    const second = holder();
    const other = holder();
    const running = turns.take("/a/.git", clock.now() + limitMs, timedOut, first.work);
    const waiting = turns.take("/a/.git", clock.now() + limitMs, timedOut, second.work);
    const elsewhere = turns.take("/b/.git", clock.now() + limitMs, timedOut, other.work);
    await tick();
    expect([first.held.started, second.held.started, other.held.started]).toEqual([
      true,
      false,
      true,
    ]);
    first.held.release();
    await running;
    await tick();
    expect(second.held.started).toBe(true);
    second.held.release();
    other.held.release();
    expect(await waiting).toBe("done");
    expect(await elsewhere).toBe("done");
  });

  test("turns are given in arrival order", async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const order: number[] = [];
    const first = holder();
    const running = turns.take("/a/.git", clock.now() + limitMs, timedOut, first.work);
    const later = [1, 2, 3].map((index) =>
      turns.take("/a/.git", clock.now() + limitMs, timedOut, async () => {
        order.push(index);
      }),
    );
    first.held.release();
    await running;
    await Promise.all(later);
    expect(order).toEqual([1, 2, 3]);
  });

  test(`the change after ${maxWaitingWorktreeChanges} waiting ones fails at once with git_busy, across repositories`, async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const holders = ["/a/.git", "/b/.git"].map((repository) => {
      const held = holder();
      return { held, done: turns.take(repository, clock.now() + limitMs, timedOut, held.work) };
    });
    const waiting = Array.from({ length: maxWaitingWorktreeChanges }, (_, index) =>
      turns.take(index % 2 === 0 ? "/a/.git" : "/b/.git", clock.now() + limitMs, timedOut, () =>
        Promise.resolve("ran"),
      ),
    );
    const refused = turns.take("/a/.git", clock.now() + limitMs, timedOut, () =>
      Promise.resolve("ran"),
    );
    await expect(refused).rejects.toEqual(new MethodError(errorCode.gitBusy, worktreeBusyMessage));
    for (const { held } of holders) held.held.release();
    await Promise.all(holders.map(({ done }) => done));
    expect(await Promise.all(waiting)).toEqual(Array(maxWaitingWorktreeChanges).fill("ran"));
  });

  test("a change whose deadline passes while it waits fails and never runs, and its place is freed", async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const first = holder();
    const running = turns.take("/a/.git", clock.now() + 10 * limitMs, timedOut, first.work);
    let ran = false;
    const late = settled(
      turns.take("/a/.git", clock.now() + limitMs, timedOut, async () => {
        ran = true;
      }),
    );
    clock.advance(limitMs - 1);
    await tick();
    expect(ran).toBe(false);
    clock.advance(1);
    expect(await late).toEqual({ error: errorCode.timedOut });
    const fill = Array.from({ length: maxWaitingWorktreeChanges }, () =>
      turns.take("/a/.git", clock.now() + limitMs, timedOut, () => Promise.resolve("ran")),
    );
    first.held.release();
    await running;
    expect(await Promise.all(fill)).toEqual(Array(maxWaitingWorktreeChanges).fill("ran"));
    expect(ran).toBe(false);
  });

  test("a change whose deadline has already passed fails without waiting", async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const first = holder();
    const running = turns.take("/a/.git", clock.now() + limitMs, timedOut, first.work);
    expect(await settled(turns.take("/a/.git", clock.now(), timedOut, first.work))).toEqual({
      error: errorCode.timedOut,
    });
    first.held.release();
    await running;
  });

  test("a turn is passed on once after its work fails, and after a waiting change timed out", async () => {
    const clock = new TestClock();
    const turns = new WorktreeTurns(clock);
    const first = holder();
    const failing = settled(turns.take("/a/.git", clock.now() + limitMs, timedOut, first.work));
    const gone = settled(turns.take("/a/.git", clock.now() + 1, timedOut, first.work));
    const second = holder();
    const next = turns.take("/a/.git", clock.now() + limitMs, timedOut, second.work);
    const third = holder();
    const last = turns.take("/a/.git", clock.now() + limitMs, timedOut, third.work);
    clock.advance(1);
    expect(await gone).toEqual({ error: errorCode.timedOut });
    first.held.fail(new Error("work failed"));
    expect(await failing).toEqual({ error: "Error: work failed" });
    await tick();
    expect([second.held.started, third.held.started]).toEqual([true, false]);
    second.held.release();
    await next;
    await tick();
    expect(third.held.started).toBe(true);
    third.held.release();
    await last;
    let free = false;
    await turns.take("/a/.git", clock.now() + limitMs, timedOut, async () => {
      free = true;
    });
    expect(free).toBe(true);
  });
});

test("a cleanup cancelled while waiting for the repository never takes its turn", async () => {
  const clock = new TestClock();
  const turns = new WorktreeTurns(clock);
  const first = holder();
  const running = turns.take("repository", clock.now() + limitMs, timedOut, first.work);
  const stop = new AbortController();
  const second = holder();
  const waiting = settled(
    turns.take("repository", clock.now() + limitMs, timedOut, second.work, stop.signal),
  );
  stop.abort();
  expect(await waiting).toEqual({ error: errorCode.timedOut });
  expect(clock.pending).toBe(0);
  first.held.release();
  await running;
  expect(second.held.started).toBe(false);
});
