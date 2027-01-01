import { expect, test, vi } from "vite-plus/test";
import { memoryDatabase } from "../test-connection.ts";
import { TestClock } from "../test-sessions.ts";
import { AgentReleases, day, type ReleaseSource } from "./releases.ts";
import { heldRelease, setupAdapter } from "./test-adapter.ts";

const local = {
  state: "ready",
  version: "2.9.9",
  signInUnknown: true,
  message: "Check sign-in.",
} as const;

function setup(source: ReleaseSource) {
  const clock = new TestClock();
  const removed = new Set(["pi"]);
  const options = {
    db: memoryDatabase(),
    clock,
    source,
    enabled: () => true,
    removed: (id: string) => removed.has(id),
    adapters: [
      ...["codex", "pi", "copilot", "custom"].map((id) => ({ ...setupAdapter, id })),
      { ...setupAdapter, id: "opencode", setup: undefined },
    ],
    check: async ({ id }: { id: string }) =>
      id === "copilot" ? { state: "missing" as const, version: null, message: "Absent." } : local,
  };
  const releases = new AgentReleases(options);
  const result = () => releases.result("codex", local);
  return { options, clock, releases, result };
}

test("only supported, installed agents share the daily lookup, and a restart preserves release age", async () => {
  const source = vi.fn(async () => Response.json({ version: "2.10.0" }));
  const { options, clock, releases, result } = setup(source);
  const first = clock.now();
  expect(result()).toBeUndefined();
  await Promise.all([releases.refresh(true), releases.refresh(true)]);
  expect(source).toHaveBeenCalledExactlyOnceWith(
    "https://registry.npmjs.org/@openai/codex/latest",
    expect.any(AbortSignal),
  );
  expect(result()).toEqual({ latestVersion: "2.10.0", checkedAt: first, newer: true });
  releases.close();
  const next = new AgentReleases(options);
  await next.refresh(false);
  expect(source).toHaveBeenCalledTimes(1);
  clock.advance(60_000);
  await next.refresh(true);
  expect(next.update("codex", local, true)).toEqual({ version: "2.10.0", firstSeen: first });
  expect(next.result("codex", local)?.checkedAt).toBe(clock.now());
  next.close();
});

test("a pending release survives a restart without lending its age to the next one", async () => {
  let version = "2.10.0";
  const { options, clock, releases } = setup(async () => Response.json({ version }));
  const firstSeen = clock.now();
  await releases.refresh(true);
  clock.advance(day - 1);
  version = "2.11.0";
  await releases.refresh(true);
  releases.close();
  const next = new AgentReleases(options);
  const latest = { version, firstSeen: clock.now() };
  clock.advance(1);
  expect(next.update("codex", local, true)).toEqual({ version: "2.10.0", firstSeen });
  expect(next.update("codex", local, false)).toEqual(latest);
  expect(next.update("codex", { ...local, version: "2.10.0" }, true)).toEqual(latest);
  clock.advance(day - 1);
  expect(next.update("codex", local, true)).toEqual(latest);
  next.close();
});

test("a publisher behind the installed version reports a successful check without an update", async () => {
  const { releases, result, clock } = setup(async () => Response.json({ version: "2.9.8" }));
  await releases.refresh(true);
  expect(result()).toEqual({ latestVersion: "2.9.8", checkedAt: clock.now(), newer: false });
  releases.close();
});

test.each(["2.10.0-rc.1", "version 3.0.0", "1.2.3.4", "03.0.0", "9999999999.0.0"])(
  "ignores %s",
  async (version) => {
    const { releases, result } = setup(async () => Response.json({ version }));
    await releases.refresh(true);
    expect(result()).toMatchObject({ latestVersion: null, newer: false });
    releases.close();
  },
);

test("an oversized body and a publisher that does not stop both yield completed unavailable checks", async () => {
  const held = heldRelease();
  const source = vi.fn(async () => held.promise);
  source.mockResolvedValueOnce(Response.json({ version: "2.10.0", notes: "x".repeat(256 * 1024) }));
  const { clock, releases, result } = setup(source);
  await releases.refresh(true);
  expect(result()).toEqual({ latestVersion: null, newer: false, checkedAt: clock.now() });
  const waiting = releases.refresh(true);
  await Promise.resolve();
  clock.advance(5000);
  await waiting;
  expect(result()).toEqual({ latestVersion: null, newer: false, checkedAt: clock.now() });
  held.resolve(Response.json({ version: "2.10.0" }));
  releases.close();
});

test("disabling checks discards a pending answer even after enabling again", async () => {
  const held = heldRelease();
  const { options, releases, result } = setup(async () => held.promise);
  const waiting = releases.refresh(true);
  await Promise.resolve();
  options.enabled = () => false;
  releases.schedule();
  options.enabled = () => true;
  releases.schedule();
  held.resolve(Response.json({ version: "2.10.0" }));
  await waiting;
  expect(result()).toBeUndefined();
  releases.close();
});
