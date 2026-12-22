import { plainText } from "./clean-text.ts";
import { setImmediate } from "node:timers/promises";
import { describe, expect, test, vi } from "vite-plus/test";
import { contextCallMs, ContextReader, type ContextUsage } from "./claude-code-context.ts";
import type { SessionClock } from "./timeline.ts";

class ManualClock implements SessionClock {
  #now = 0;
  #timers = new Map<number, { at: number; callback: () => void }>();
  #next = 0;

  now(): number {
    return this.#now;
  }

  setTimeout(callback: () => void, ms: number): unknown {
    const id = ++this.#next;
    this.#timers.set(id, { at: this.#now + ms, callback });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  get pending(): number {
    return this.#timers.size;
  }

  advance(ms: number): void {
    this.#now += ms;
    for (const [id, timer] of this.#timers) {
      if (timer.at > this.#now) continue;
      this.#timers.delete(id);
      timer.callback();
    }
  }
}

interface Call {
  resolve: (usage: ContextUsage) => void;
  reject: (error: Error) => void;
}

function reader(alive = () => true) {
  const clock = new ManualClock();
  const calls: Call[] = [];
  const figures: [number, number][] = [];
  const logs: string[] = [];
  const context = new ContextReader({
    read: () => new Promise((resolve, reject) => calls.push({ resolve, reject })),
    alive,
    report: (used, limit) => figures.push([used, limit]),
    log: (line) => logs.push(line),
    quote: (text) => plainText.quote(text),
    clock,
  });
  return { context, clock, calls, figures, logs };
}

const usage = (totalTokens: unknown, rawMaxTokens: unknown) =>
  ({ totalTokens, rawMaxTokens }) as ContextUsage;

describe("ContextReader", () => {
  test("reports the tokens in use against the raw window", async () => {
    const run = reader();
    run.context.ask();
    run.calls[0]?.resolve(usage(1200, 200_000));
    await vi.waitFor(() => expect(run.figures).toEqual([[1200, 200_000]]));
    expect(run.logs).toEqual([]);
    expect(run.clock.pending).toBe(0);
  });

  test("one call at a time: asks during a call run once more after it, however many", async () => {
    const run = reader();
    run.context.ask();
    run.context.ask();
    run.context.ask();
    expect(run.calls).toHaveLength(1);
    run.calls[0]?.resolve(usage(1, 10));
    await vi.waitFor(() => expect(run.calls).toHaveLength(2));
    run.calls[1]?.resolve(usage(2, 10));
    await vi.waitFor(() =>
      expect(run.figures).toEqual([
        [1, 10],
        [2, 10],
      ]),
    );
    expect(run.calls).toHaveLength(2);
  });

  test(`a call that passes ${contextCallMs / 1000} seconds reports nothing, logs one line, and still holds back the next until it settles`, async () => {
    const run = reader();
    run.context.ask();
    run.clock.advance(contextCallMs - 1);
    await Promise.resolve();
    expect(run.logs).toEqual([]);
    run.clock.advance(1);
    await vi.waitFor(() =>
      expect(run.logs).toEqual([
        `Claude Code did not report its context usage within ${contextCallMs / 1000} seconds`,
      ]),
    );
    run.context.ask();
    await setImmediate();
    expect(run.calls).toHaveLength(1);
    run.calls[0]?.resolve(usage(5, 10));
    await vi.waitFor(() => expect(run.calls).toHaveLength(2));
    expect(run.figures).toEqual([]);
    run.calls[1]?.resolve(usage(6, 10));
    await vi.waitFor(() => expect(run.figures).toEqual([[6, 10]]));
    expect(run.logs).toHaveLength(1);
  });

  test("a call that fails after its time adds no line, and the next runs", async () => {
    const run = reader();
    run.context.ask();
    run.clock.advance(contextCallMs);
    await vi.waitFor(() => expect(run.logs).toHaveLength(1));
    run.calls[0]?.reject(new Error("too late"));
    await setImmediate();
    expect(run.logs).toHaveLength(1);
    run.context.ask();
    expect(run.calls).toHaveLength(2);
  });

  test("a call that fails reports nothing and logs one line with the reason, quoted and cut", async () => {
    const run = reader();
    run.context.ask();
    run.calls[0]?.reject(new Error(`Not now ${"x".repeat(500)}`));
    await vi.waitFor(() => expect(run.logs).toHaveLength(1));
    expect(run.logs[0]).toMatch(
      /^Claude Code could not report its context usage: "Not now x+"\.\.\.$/u,
    );
    expect(run.logs[0]!.length).toBeLessThan(300);
    expect(run.figures).toEqual([]);
  });

  test.each([
    [Number.NaN, 10],
    [1.5, 10],
    [-1, 10],
    [1, Number.MAX_SAFE_INTEGER + 1],
    ["1", 10],
    [1, undefined],
  ])("figures %s of %s are not reported", async (used, limit) => {
    const run = reader();
    run.context.ask();
    run.calls[0]?.resolve(usage(used, limit));
    await vi.waitFor(() => expect(run.logs).toHaveLength(1));
    expect(run.figures).toEqual([]);
  });

  test("nothing is asked of a process that is not alive, and its failure is not logged", async () => {
    let alive = false;
    const run = reader(() => alive);
    run.context.ask();
    expect(run.calls).toHaveLength(0);
    alive = true;
    run.context.ask();
    alive = false;
    run.calls[0]?.reject(new Error("closed"));
    await Promise.resolve();
    await Promise.resolve();
    expect(run.logs).toEqual([]);
  });
});
