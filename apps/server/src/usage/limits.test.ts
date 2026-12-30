import { plainText } from "../clean-text.ts";
import { expect, test, vi } from "vite-plus/test";
import type { Limits } from "@whaleshark/protocol";
import type { AgentAdapter, CheckOptions } from "../adapter.ts";
import { ClaudeLimits } from "../claude-code-limits.ts";
import { fakeAdapterWith } from "../fake-agent.ts";
import { TestClock, testAdapter } from "../test-sessions.ts";
import { PlanLimits, nextLimitObservation, normaliseLimits } from "./limits.ts";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const window = {
  id: "five-hour",
  label: "Five hours",
  scope: null,
  percentUsed: 10.1,
  resetsAt: 1000,
  lengthMs: 18000000,
};
const limits: Limits = { plan: "Pro", banked: 2, windows: [window] };
const minute = 60_000;

const everyAgent = () => true as boolean | undefined;
const setup = (...adapters: AgentAdapter[]) => setupWith(everyAgent, ...adapters);

function setupWith(answer: () => boolean | undefined, ...adapters: AgentAdapter[]) {
  const clock = new TestClock();
  const logs: string[] = [];
  const cache = new PlanLimits({
    answer,
    clock,
    adapters,
    environment: async () => ({ PATH: "/empty" }),
    check: (adapter) =>
      adapter.check({ clean: plainText, env: {}, signal: new AbortController().signal }),
    log: (line) => logs.push(line),
  });
  return { clock, cache, logs };
}

test("bad windows are counted, valid percentages are rounded and text is cut by code point", () => {
  const logs: string[] = [];
  const text = "🐋".repeat(101);
  const result = normaliseLimits(
    {
      plan: text,
      banked: 1001,
      windows: [
        { ...window, lengthMs: 0 },
        { ...window, id: "å" },
        { ...window, percentUsed: -1 },
        { ...window, resetsAt: -1 },
        { ...window, percentUsed: 45.37, label: text, scope: text },
        { ...window, id: "two", percentUsed: 200 },
        ...Array.from({ length: 17 }, (_, i) => ({ ...window, id: String(i) })),
      ],
    },
    (line) => logs.push(line),
  );
  expect(result.banked).toBeNull();
  for (const value of [result.plan, result.windows[0]?.label, result.windows[0]?.scope])
    expect(Array.from(value ?? "")).toHaveLength(100);
  expect(result.windows.map((w) => w.percentUsed).slice(0, 2)).toEqual([45.4, 100]);
  expect(result.windows).toHaveLength(16);
  expect(result.windows.at(-1)?.id).toBe("13");
  expect(logs).toEqual(["Dropped 4 invalid plan windows"]);
});

test.each([
  [false, 300000],
  [true, 30000],
] as const)(
  "refresh %s waits until the cached result is older than %i ms",
  async (refresh, age) => {
    let reads = 0;
    const { cache, clock } = setup({
      ...fakeAdapterWith({}),
      readLimits: async () => {
        reads++;
        return limits;
      },
    });
    expect(reads).toBe(0);
    const pair = await Promise.all([cache.list(), cache.list(true)]);
    expect(pair[0]).toEqual(pair[1]);
    clock.advance(age);
    await cache.list(refresh);
    expect(reads).toBe(1);
    clock.advance(1);
    await cache.list(refresh);
    expect(reads).toBe(2);
  },
);

test("only four agents read together, queued readers share the ten-second reply deadline and get their own thirty seconds", async () => {
  const calls: CheckOptions[] = [];
  const adapters = Array.from({ length: 5 }, (_, i) => ({
    ...fakeAdapterWith({}),
    id: "a" + i,
    readLimits: (options: CheckOptions) => {
      calls.push(options);
      return new Promise<Limits>((_, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason));
      });
    },
  }));
  const { cache, clock } = setup(...adapters);
  let finished = false;
  const reply = cache.list().then((result) => {
    finished = true;
    return result;
  });
  await tick();
  expect(calls).toHaveLength(4);
  clock.advance(9999);
  await tick();
  expect(finished).toBe(false);
  clock.advance(1);
  await tick();
  expect(finished).toBe(true);
  expect((await reply).agents.map((a) => a.state)).toEqual(Array(5).fill("waiting"));
  clock.advance(19999);
  expect(calls.every((c) => !c.signal.aborted)).toBe(true);
  clock.advance(1);
  await tick();
  expect(calls).toHaveLength(5);
  expect(calls.map((c) => c.signal.aborted)).toEqual([true, true, true, true, false]);
  clock.advance(30000);
  await tick();
  expect((await cache.list()).agents.every((a) => a.state === "failed")).toBe(true);
  expect(clock.pending).toBe(0);
});

test("shutdown cancels the list, running reads and queued work", async () => {
  let calls = 0;
  const slow = fakeAdapterWith({ limits: "limits-slow" });
  const { clock, cache } = setup(
    ...Array.from({ length: 6 }, (_, i) => ({
      ...slow,
      id: "a" + i,
      readLimits: (o: CheckOptions) => {
        calls++;
        return slow.readLimits!(o);
      },
    })),
  );
  const result = cache.list();
  await tick();
  await cache.close();
  await result;
  await tick();
  expect(calls).toBe(4);
  expect(clock.pending).toBe(0);
});

test("failures retain the last reading and back off from five minutes to an hour until a success", async () => {
  let fail = false;
  let reads = 0;
  const { clock, cache } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      reads++;
      if (fail) throw new Error("Bad\n" + "🐋".repeat(400));
      return limits;
    },
  });
  const first = clock.now();
  await cache.list();
  fail = true;
  clock.advance(30001);
  for (const [i, delay] of [5, 10, 20, 40, 60, 60].entries()) {
    const entry = (await cache.list(true)).agents[0];
    expect(entry).toMatchObject({ limits, readAt: first, state: "failed" });
    expect(Array.from(entry?.message ?? "")).toHaveLength(400);
    expect(entry?.message).not.toContain("\n");
    clock.advance(delay * minute - 1);
    await cache.list(true);
    expect(reads).toBe(i + 2);
    clock.advance(1);
  }
  fail = false;
  expect((await cache.list()).agents[0]?.state).toBe("ok");
  fail = true;
  clock.advance(30001);
  await cache.list(true);
  clock.advance(5 * minute);
  await cache.list(true);
  expect(reads).toBe(10);
});

test("limits are read again after the clock was put back, also after a failure", async () => {
  let reads = 0;
  const { clock, cache } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      if (++reads === 2) throw new Error("Bad");
      return limits;
    },
  });
  await cache.list();
  for (const state of ["failed", "ok"]) {
    clock.jump(-60 * minute);
    expect((await cache.list()).agents[0]?.state).toBe(state);
  }
  expect(reads).toBe(3);
});

test("Claude Code updates only known figures and coalesces the newest reset without delaying a rejection", async () => {
  const { cache, clock } = setup({ ...fakeAdapterWith({}), readLimits: async () => limits });
  await cache.list();
  const events: Limits[] = [];
  const claude = new ClaudeLimits(
    clock,
    (value) => {
      events.push(value);
      cache.merge("fake", value);
    },
    () => cache.latest("fake"),
  );
  const send = (rateLimitType?: string, resetsAt?: number, status = "allowed") =>
    claude.message({
      type: "rate_limit_event",
      rate_limit_info: { rateLimitType, resetsAt, status, utilization: 0.85 },
    });
  send(undefined, 1);
  send("overage", 2);
  send("five_hour");
  send("five_hour", -1);
  expect(events).toHaveLength(0);
  claude.message({ type: "assistant", error: "rate_limit" });
  expect(claude.stop()).toEqual({ resetsAt: null });
  send("five_hour", 5);
  expect(claude.stop()).toEqual({ resetsAt: 5000 });
  claude.clearTurn();
  expect(cache.latest("fake")).toEqual({ ...limits, windows: [{ ...window, resetsAt: 5000 }] });
  send("five_hour", 6);
  send("five_hour", 7, "rejected");
  send("overage", 8);
  expect(claude.stop()).toEqual({ resetsAt: 7000 });
  claude.clearTurn();
  expect(claude.stop()).toBeUndefined();
  clock.advance(9999);
  expect(events).toHaveLength(1);
  clock.advance(1);
  expect(events).toHaveLength(2);
  expect((await cache.list()).agents[0]).toMatchObject({
    state: "ok",
    readAt: clock.now(),
    limits: { plan: "Pro", banked: 2, windows: [{ resetsAt: 7000, percentUsed: 10.1 }] },
  });
  cache.merge("fake", { ...limits, windows: [{ ...window, percentUsed: null, resetsAt: null }] });
  expect(cache.latest("fake")?.windows[0]).toMatchObject({ percentUsed: null, resetsAt: null });
  send("seven_day", 8);
  claude.close();
  expect(clock.pending).toBe(0);
  cache.merge("fake", {
    plan: "Max",
    banked: 0,
    windows: Array.from({ length: 16 }, (_, i) => ({ ...window, id: "w" + i })),
  });
  expect(cache.latest("fake")).toMatchObject({ plan: "Max", banked: 0 });
  expect(cache.latest("fake")?.windows).toHaveLength(16);
});

test("a spend method alone does not offer a banked reset", async () => {
  const adapter = testAdapter("other").adapter;
  let attempts = 0;
  adapter.spendReset = async () => {
    attempts++;
  };
  const { cache } = setup(adapter);
  await expect(cache.spend(adapter.id)).rejects.toMatchObject({ code: "unsupported" });
  expect(attempts).toBe(0);
});

test("spend checks support and availability, and a second spend cannot race or cancel the first", async () => {
  const unsupported = testAdapter("other").adapter;
  const unavailable: AgentAdapter = {
    ...fakeAdapterWith({}),
    id: "offline",
    check: async () => ({ state: "missing", version: null, message: "Gone" }),
  };
  let signal: AbortSignal | undefined;
  const { cache, clock, logs } = setup(unsupported, unavailable, {
    ...fakeAdapterWith({}),
    spendReset(options) {
      signal = options.signal;
      return new Promise<void>(() => {});
    },
  });
  await expect(cache.spend("absent")).rejects.toMatchObject({ code: "unknown_agent" });
  await expect(cache.spend("other")).rejects.toMatchObject({ code: "unsupported" });
  await expect(cache.spend("offline")).rejects.toMatchObject({ code: "agent_unavailable" });
  const first = cache.spend("fake");
  await expect(cache.spend("fake")).rejects.toMatchObject({ code: "session_busy" });
  clock.advance(29999);
  cache.forget("fake");
  expect(signal?.aborted).toBe(false);
  await expect(cache.spend("fake")).rejects.toMatchObject({ code: "session_busy" });
  clock.advance(1);
  await expect(first).rejects.toMatchObject({ code: "timed_out" });
  expect(signal?.aborted).toBe(true);
  expect(logs.at(-1)).toContain("fake: timed_out");
});

test("a spend forces a new reading even after a failure, with no second spend when the refresh fails", async () => {
  let spends = 0;
  const { cache, logs } = setup({
    ...fakeAdapterWith({ limits: "limits-fail" }),
    async spendReset() {
      if (++spends === 3) throw new Error("🦈".repeat(401));
    },
    async readLimits() {
      if (spends === 1) throw new Error("No plan");
      return { ...limits, banked: 2 - spends };
    },
  });
  await cache.list();
  expect(await cache.spend("fake")).toMatchObject({ state: "failed", message: "No plan", limits });
  expect(spends).toBe(1);
  expect(logs).toEqual(["Spending a banked reset for fake: spent"]);
  expect(await cache.spend("fake")).toMatchObject({ state: "ok", limits: { banked: 0 } });
  await expect(cache.spend("fake")).rejects.toMatchObject({
    code: "failed",
    message: "🦈".repeat(399) + "…",
  });
  expect(logs.join(" ")).not.toContain("🦈");
});

test("a refresh after spending waits for an older read and runs again", async () => {
  let finish!: (value: Limits) => void;
  let reads = 0;
  const { cache } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () =>
      ++reads === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : { ...limits, banked: 1 },
  });
  const old = cache.list();
  const spent = cache.spend("fake");
  await tick();
  expect(reads).toBe(1);
  finish(limits);
  await old;
  expect((await spent).limits?.banked).toBe(1);
  expect(reads).toBe(2);
});

test("session secrets are scrubbed before a reading reaches any client or log", async () => {
  const { cache, logs } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () => ({ ...limits, windows: [] }),
  });
  await cache.list();
  const secret = "made-up-value";
  cache.merge(
    "fake",
    {
      plan: secret,
      banked: null,
      windows: [{ ...window, id: secret, label: secret, scope: secret }],
    },
    (text) => text.replace(secret, "[secret]"),
  );
  const result = await cache.list();
  expect(JSON.stringify([result, logs])).not.toContain(secret);
  expect(result.agents[0]?.limits?.windows[0]?.scope).toBe("[secret]");
});

test("timed out readers retain their slots through cleanup and release them in queue order", async () => {
  const started: number[] = [];
  const releases: (() => void)[] = [];
  const { cache, clock } = setup(
    ...Array.from({ length: 6 }, (_, i) => ({
      ...fakeAdapterWith({}),
      id: "a" + i,
      async readLimits({ signal }: CheckOptions) {
        started.push(i);
        await new Promise<void>((resolve) => {
          releases[i] = resolve;
        });
        signal.throwIfAborted();
        return limits;
      },
    })),
  );
  const result = cache.list();
  await tick();
  clock.advance(30_000);
  await result;
  await tick();
  expect(started).toEqual([0, 1, 2, 3]);
  releases[2]!();
  await tick();
  expect(started).toEqual([0, 1, 2, 3, 4]);
  releases[1]!();
  await tick();
  expect(started).toEqual([0, 1, 2, 3, 4, 5]);
  for (const release of releases) release();
  await tick();
  expect((await cache.list()).agents.map((a) => a.state)).toEqual([
    "failed",
    "failed",
    "failed",
    "failed",
    "ok",
    "ok",
  ]);
});

test("shutdown waits even for a reader already cleaning up after a timeout", async () => {
  let release!: () => void;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return limits;
    },
  });
  const result = cache.list();
  await tick();
  clock.advance(30000);
  await result;
  await tick();
  expect((await cache.list()).agents[0]?.state).toBe("failed");
  let closed = false;
  const closing = cache.close().then(() => {
    closed = true;
  });
  await tick();
  expect(closed).toBe(false);
  release();
  await closing;
  expect(cache.latest("fake")).toBeNull();
});

test("a refusal without a reset cannot borrow another window's reset", () => {
  const claude = new ClaudeLimits(new TestClock(), () => {});
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "seven_day", status: "allowed", resetsAt: 100 },
  });
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "five_hour", status: "rejected" },
  });
  expect(claude.stop()).toEqual({ resetsAt: null });
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "seven_day", status: "allowed", resetsAt: 200 },
  });
  expect(claude.stop()).toEqual({ resetsAt: null });
});

test.each(["before", "after"])(
  "a retry %s a rejection fills in only its own window's reset",
  (when) => {
    const claude = new ClaudeLimits(new TestClock(), () => {});
    const retry = (rate_limit_type: string, resets_at: number) =>
      claude.message({
        type: "system",
        subtype: "api_retry",
        usage_limit: { rate_limit_type, resets_at },
      });
    const reject = (resetsAt?: number) =>
      claude.message({
        type: "rate_limit_event",
        rate_limit_info: { rateLimitType: "seven_day", status: "rejected", resetsAt },
      });
    if (when === "before") retry("seven_day", 50);
    reject();
    if (when === "after") retry("seven_day", 50);
    retry("five_hour", 10);
    expect(claude.stop()).toEqual({ resetsAt: 50000 });
    reject(60);
    retry("seven_day", 70);
    expect(claude.stop()).toEqual({ resetsAt: 60000 });
    claude.clearTurn();
    retry("five_hour", 10);
    reject();
    expect(claude.stop()).toEqual({ resetsAt: null });
  },
);

test("a rejected overage is neither a window nor a limit stop", () => {
  const events: Limits[] = [];
  const claude = new ClaudeLimits(new TestClock(), (event) => events.push(event));
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "overage", status: "rejected", resetsAt: 100 },
  });
  expect(claude.stop()).toBeUndefined();
  expect(events).toEqual([]);
});

test("a fresh reading supersedes a queued event, even on the same clock tick", async () => {
  const { cache, clock } = setup({ ...fakeAdapterWith({}), readLimits: async () => limits });
  const claude = new ClaudeLimits(
    clock,
    (event) => cache.merge("fake", event),
    () => cache.latest("fake"),
  );
  const send = (resetsAt: number) =>
    claude.message({
      type: "rate_limit_event",
      rate_limit_info: { rateLimitType: "five_hour", status: "allowed", resetsAt },
    });
  send(5);
  send(6);
  await cache.spend("fake");
  const readAt = clock.now();
  clock.advance(10_000);
  expect((await cache.list()).agents[0]).toMatchObject({ limits, readAt });
});

test("an event observed while the full reader cleans up keeps its newer reset", async () => {
  let finish!: () => void;
  const { cache } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      const observed = nextLimitObservation();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { ...limits, observed };
    },
  });
  const result = cache.list();
  await tick();
  const updated = { ...window, resetsAt: 500 };
  cache.merge("fake", { plan: null, banked: null, windows: [updated] });
  finish();
  expect((await result).agents[0]?.limits).toEqual({ ...limits, windows: [updated] });
});

test("a weekly reset expires its cached reading without repeatedly polling an old timestamp", async () => {
  let reads = 0;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () => {
      reads++;
      return {
        ...limits,
        windows: [{ ...window, id: "weekly", lengthMs: 604800000, resetsAt: reset }],
      };
    },
  });
  const reset = clock.now() + minute;
  await cache.list();
  clock.advance(minute - 1);
  await cache.list();
  expect(reads).toBe(1);
  clock.advance(1);
  await cache.list();
  expect(reads).toBe(2);
  await cache.list();
  expect(reads).toBe(2);
});

test("a reset confirmation for a previous account cannot spend the new account's credit", async () => {
  let attempts = 0;
  const { cache } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () => ({ ...limits, account: { key: "b".repeat(64) } }),
    spendReset: async () => {
      attempts++;
    },
  });
  await cache.list();
  await expect(cache.spend("fake", "a".repeat(64))).rejects.toThrow(
    "account or reset balance changed",
  );
  expect(attempts).toBe(0);
});

test("a spend by handle needs that handle in the current reading and passes it to the adapter", async () => {
  const handle = "h".repeat(32);
  const spent: (string | undefined)[] = [];
  const credit = { kind: "weekly" as const, count: 1, expiresAt: null, handle };
  const account = { key: "a".repeat(64) };
  const { cache } = setup({
    ...fakeAdapterWith({}),
    async spendReset(_options, _accountKey, chosen) {
      spent.push(chosen);
    },
    async readLimits() {
      return { ...limits, banked: null, account, credits: [credit] };
    },
  });
  await cache.list();
  await expect(cache.spend("fake", account.key, "x".repeat(32))).rejects.toMatchObject({
    code: "failed",
    message: "The account or reset balance changed. Refresh usage.",
  });
  await expect(cache.spend("fake", "b".repeat(64), handle)).rejects.toMatchObject({
    code: "failed",
  });
  expect(await cache.spend("fake", account.key, handle)).toMatchObject({ state: "ok" });
  expect(spent).toEqual([handle]);
});

test("an agent reads its limits with its variables over the inherited ones, and a failure hides its secret values", async () => {
  const reading: AgentAdapter = {
    ...fakeAdapterWith({}),
    async readLimits({ env }: CheckOptions) {
      return { ...limits, plan: `${env.PATH} ${env.TOKEN}` };
    },
  };
  const failing: AgentAdapter = {
    ...reading,
    id: "failing",
    async readLimits({ env }: CheckOptions) {
      throw new Error(`The token ${env.TOKEN} has no plan`);
    },
  };
  const cache = new PlanLimits({
    answer: () => true,
    clock: new TestClock(),
    adapters: [reading, failing],
    environment: async () => ({ PATH: "/empty" }),
    variables: () => ({ env: { TOKEN: "secret-value" }, secrets: ["secret-value"] }),
    check: async () => ({ state: "ready", version: null }),
    log: () => {},
  });
  const [read, failed] = (await cache.list()).agents;
  expect(read?.limits?.plan).toBe("/empty [secret]");
  expect(failed).toMatchObject({ state: "failed", message: "The token [secret] has no plan" });
});

test("an allowed Claude turn after a reset needs a new percentage immediately", async () => {
  let reads = 0;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () => ({
      ...limits,
      windows: [
        { ...window, resetsAt: clock.now() + minute, percentUsed: ++reads === 1 ? 100 : 2 },
      ],
    }),
  });
  await cache.list();
  clock.advance(minute);
  const claude = new ClaudeLimits(
    clock,
    (event) => cache.merge("fake", event),
    () => cache.latest("fake"),
  );
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: {
      rateLimitType: "five_hour",
      status: "allowed",
      resetsAt: (clock.now() + minute) / 1000,
    },
  });
  expect(cache.latest("fake")?.windows[0]?.percentUsed).toBeNull();
  expect((await cache.list(true)).agents[0]?.limits?.windows[0]?.percentUsed).toBe(2);
  claude.close();
});

test("a Claude turn after sign-in still lets Usage read the new account", async () => {
  const { cache, clock } = setup({ ...fakeAdapterWith({}), readLimits: async () => limits });
  cache.forget("fake");
  const claude = new ClaudeLimits(
    clock,
    (event) => cache.merge("fake", event),
    () => cache.latest("fake"),
  );
  claude.message({
    type: "rate_limit_event",
    rate_limit_info: {
      rateLimitType: "five_hour",
      status: "allowed",
      resetsAt: (clock.now() + minute) / 1000,
    },
  });
  expect((await cache.list(true)).agents[0]?.limits).toEqual(limits);
  claude.close();
});

test.each([false, true])(
  "one reading authorizes one reset across clients, lost answer %s",
  async (lost) => {
    const key = "b".repeat(64);
    let spends = 0;
    let reads = 0;
    const { cache } = setup({
      ...fakeAdapterWith({}),
      async readLimits() {
        reads++;
        return { ...limits, account: { key } };
      },
      async spendReset() {
        spends++;
        if (lost) throw new Error("Answer lost");
      },
    });
    const read = async () => (await cache.list()).agents[0]!.resetId;
    const id = await read();
    expect(id).toBeTruthy();
    expect(await read()).toBe(id);
    const spend = () => cache.spend("fake", key, undefined, id);
    const first = spend();
    await expect(spend()).rejects.toMatchObject({ code: "session_busy" });
    if (lost) await expect(first).rejects.toThrow("Answer lost");
    else await expect(first).resolves.toMatchObject({ state: "ok" });
    expect(reads).toBe(3);
    expect(await read()).not.toBe(id);
    await expect(spend()).rejects.toThrow("balance changed");
    expect(spends).toBe(1);
  },
);

test("a reset cannot use an expired handle or a reading from another server", async () => {
  const account = { key: "a".repeat(64) };
  const handle = "h".repeat(32);
  let spends = 0;
  const adapter = {
    ...fakeAdapterWith({}),
    async readLimits() {
      return {
        ...limits,
        account,
        credits: [{ kind: "weekly" as const, count: 1, handle, expiresAt: 1 }],
      };
    },
    async spendReset() {
      spends++;
    },
  };
  const { cache, clock } = setup(adapter);
  const id = (await cache.list()).agents[0]!.resetId!;
  const other = setup(adapter).cache;
  await other.list();
  await expect(other.spend("fake", account.key, undefined, id)).rejects.toThrow("balance changed");
  clock.advance(2);
  await expect(cache.spend("fake", account.key, handle, id)).rejects.toThrow("balance changed");
  expect(spends).toBe(0);
});

test("a second server checks the shared balance before spending, even with a local confirmation", async () => {
  const account = { key: "a".repeat(64) };
  let banked = 5;
  const adapter = {
    ...fakeAdapterWith({}),
    async readLimits() {
      return { ...limits, account, banked };
    },
    async spendReset() {
      banked--;
    },
  };
  const first = setup(adapter).cache;
  const second = setup(adapter).cache;
  const a = (await first.list()).agents[0]!.resetId!;
  const b = (await second.list()).agents[0]!.resetId!;
  await first.spend("fake", account.key, undefined, a);
  await expect(second.spend("fake", account.key, undefined, b)).rejects.toThrow("balance changed");
  expect(banked).toBe(4);
  expect(second.latest("fake")?.banked).toBe(4);
});

test("a refresh keeps an unchanged offer and a legacy client must see the next balance", async () => {
  const account = { key: "e".repeat(64) };
  let banked = 5;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      return { ...limits, account, banked };
    },
    async spendReset() {
      banked--;
    },
  });
  const legacy = {};
  const id = (await cache.list()).agents[0]!.resetId!;
  clock.advance(31000);
  expect((await cache.list(true, legacy)).agents[0]?.resetId).toBe(id);
  await cache.spend("fake", account.key, undefined, id);
  await expect(cache.spend("fake", account.key, undefined, undefined, legacy)).rejects.toThrow(
    "balance changed",
  );
  expect(banked).toBe(4);
  await cache.list(false, legacy);
  await cache.spend("fake", account.key, undefined, undefined, legacy);
  expect(banked).toBe(3);
});

test("readers see a pending reset until the updated balance arrives", async () => {
  const account = { key: "c".repeat(64) };
  let banked = 5;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { cache } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      return { ...limits, account, banked };
    },
    async spendReset() {
      await gate;
      banked--;
    },
  });
  const id = (await cache.list()).agents[0]!.resetId!;
  const spend = cache.spend("fake", account.key, undefined, id);
  await tick();
  expect((await cache.list(true)).agents[0]).toMatchObject({ state: "waiting", spendReset: false });
  release();
  await spend;
  expect((await cache.list(true)).agents[0]).toMatchObject({
    state: "ok",
    spendReset: true,
    limits: { banked: 4 },
  });
});

test("independent servers give the provider the same request ID for the same balance", async () => {
  const account = { key: "f".repeat(64) };
  const requests = new Set<string>();
  for (const banked of [5, 5, 4]) {
    const { cache } = setup({
      ...fakeAdapterWith({}),
      async readLimits() {
        return { ...limits, account, banked };
      },
      async spendReset(_options, _account, _handle, id) {
        requests.add(id!);
      },
    });
    const id = (await cache.list()).agents[0]!.resetId!;
    await cache.spend("fake", account.key, undefined, id);
    expect(requests.size).toBe(6 - banked);
  }
});

test("live percentages never postpone the first or next full reading", async () => {
  let reads = 0;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    readLimits: async () => ({ ...limits, banked: ++reads }),
  });
  const live = () => cache.merge("fake", { plan: null, banked: null, windows: [window] });
  live();
  expect((await cache.list()).agents[0]?.limits?.banked).toBe(1);
  for (let i = 0; i < 4; i++) {
    clock.advance(10_000);
    live();
    await cache.list(true);
  }
  expect(reads).toBe(2);
});

test("live percentages leave a slow full reading waiting until the balance arrives", async () => {
  let finish!: () => void;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      const observed = nextLimitObservation();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { ...limits, observed };
    },
  });
  const first = cache.list();
  await tick();
  clock.advance(5000);
  cache.merge("fake", { plan: null, banked: null, windows: [{ ...window, percentUsed: 55 }] });
  clock.advance(5000);
  expect((await first).agents[0]).toMatchObject({
    state: "waiting",
    limits: { banked: null, windows: [{ percentUsed: 55 }] },
  });
  clock.advance(5000);
  finish();
  expect((await cache.list()).agents[0]).toMatchObject({
    state: "ok",
    limits: { banked: 2, windows: [{ percentUsed: 55 }] },
  });
});

test("live percentages do not shorten the retry delay after a failed full reading", async () => {
  let reads = 0;
  const { cache, clock } = setup({
    ...fakeAdapterWith({}),
    async readLimits() {
      reads++;
      throw new Error("Unavailable");
    },
  });
  await cache.list();
  for (let i = 1; i <= 6; i++) {
    clock.advance(10_000);
    cache.merge("fake", { plan: null, banked: null, windows: [{ ...window, percentUsed: i }] });
    await cache.list(true);
  }
  expect(reads).toBe(1);
  expect(cache.latest("fake")?.windows[0]?.percentUsed).toBe(6);
  clock.advance(4 * minute);
  await cache.list(true);
  expect(reads).toBe(2);
});

test.each([
  [undefined, "open"],
  [false, "no"],
] as const)(
  "with the answer %s no program is started, also with refresh, and a reset is not spent",
  async (answer, choice) => {
    const readLimits = vi.fn(async () => limits);
    const spendReset = vi.fn(async () => {});
    const { cache } = setupWith(() => answer, {
      ...fakeAdapterWith({}),
      readLimits,
      spendReset,
    });
    const entry = {
      agent: "fake",
      state: "missing",
      limits: null,
      spendReset: false,
      message: null,
      readAt: null,
      choice,
    };
    for (const refresh of [false, true]) {
      const { agents } = await cache.list(refresh);
      expect(agents).toEqual([entry]);
      expect(agents[0]).not.toHaveProperty("resetId", expect.anything());
    }
    await expect(cache.spend("fake")).rejects.toMatchObject({
      code: "not_allowed",
      message: expect.stringContaining("Usage outside Whaleshark"),
    });
    expect(readLimits).not.toHaveBeenCalled();
    expect(spendReset).not.toHaveBeenCalled();
  },
);

test("what a running session reports is shown without a yes, and a no leaves only that", async () => {
  let answer: boolean | undefined;
  const { cache, clock } = setupWith(() => answer, {
    ...fakeAdapterWith({}),
    readLimits: async () => ({
      ...limits,
      windows: [window, { ...window, id: "weekly", percentUsed: 30 }],
    }),
  });
  const reported = { ...window, percentUsed: 60 };
  cache.merge("fake", { plan: null, banked: null, windows: [reported] });
  const own = { plan: null, banked: null, windows: [reported] };
  expect((await cache.list()).agents).toMatchObject([{ state: "ok", choice: "open", limits: own }]);
  expect(cache.latest("fake")).toEqual(own);

  answer = true;
  clock.advance(5 * minute + 1);
  const { agents } = await cache.list(true);
  expect(agents).toMatchObject([{ state: "ok", limits: { plan: "Pro", banked: 2 } }]);
  expect(agents[0]).not.toHaveProperty("choice");

  answer = false;
  cache.refuse("fake");
  expect((await cache.list()).agents).toMatchObject([
    { state: "ok", choice: "no", spendReset: false, limits: own },
  ]);
  cache.merge("fake", { ...own, windows: [{ ...window, percentUsed: 70 }] });
  expect(cache.latest("fake")?.windows).toMatchObject([{ percentUsed: 70 }]);
});

test("a no while a request runs stops it and keeps nothing of its answer", async () => {
  let answer = true;
  let finish = (_: Limits) => {};
  let signal: AbortSignal | undefined;
  const { cache, clock } = setupWith(() => answer, {
    ...fakeAdapterWith({}),
    readLimits: (options) => {
      signal = options.signal;
      return new Promise<Limits>((resolve) => {
        finish = resolve;
      });
    },
  });
  const reading = cache.list();
  await tick();
  answer = false;
  cache.refuse("fake");
  expect(signal?.aborted).toBe(true);
  finish(limits);
  expect((await reading).agents).toMatchObject([{ state: "missing", limits: null, choice: "no" }]);
  await tick();
  expect((await cache.list(true)).agents).toMatchObject([{ state: "missing", limits: null }]);
  expect(cache.latest("fake")).toBeNull();

  answer = true;
  const again = cache.list();
  await tick();
  finish(limits);
  expect((await again).agents).toMatchObject([{ state: "ok", limits }]);
  expect(clock.pending).toBe(0);
});
