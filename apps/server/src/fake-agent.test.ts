import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { AdapterEvent, AdapterSession } from "./adapter.ts";
import { fakeAdapter, fakeAdapterWith } from "./fake-agent.ts";
import { MemoryProcesses, TestClock } from "./test-sessions.ts";

let folder: string;
let session: AdapterSession | undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "ws-fake-"));
});

afterEach(async () => {
  await session?.close();
  session = undefined;
  rmSync(folder, { recursive: true, force: true });
});

async function open(
  report: (event: AdapterEvent) => void,
  adapter = fakeAdapter,
): Promise<AdapterSession> {
  session = await adapter.open({
    sessionId: "session-1",
    folder,
    mode: "full-access",
    model: null,
    thinkingLevel: null,
    trusted: true,
    reference: undefined,
    report,
    drop: () => {},
    rawLog: () => {},
    log: () => {},
    env: { PATH: process.env.PATH ?? "", LANG: "en_GB.UTF-8" },
    processes: new MemoryProcesses(),
  });
  return session;
}

function waitFor(events: AdapterEvent[], match: (event: AdapterEvent) => boolean) {
  return vi.waitFor(() => {
    if (!events.some(match)) throw new Error("The event has not come yet");
  });
}

const turnEnded = (event: AdapterEvent) => event.type === "turn-ended";

test("three quick progress reports give one running change and the newest counts at the end", async () => {
  const clock = new TestClock();
  const events: AdapterEvent[] = [];
  const adapter = await open((event) => events.push(event), fakeAdapterWith({ clock }));
  await adapter.startTurn("own-subagent", []);
  await vi.waitFor(() => expect(events.some(turnEnded)).toBe(true), { timeout: 10_000 });
  clock.advance(2000);
  expect(events.filter((event) => event.type === "item-changed")).toMatchObject([
    { content: { status: "running", progress: { tokens: 1 } } },
    { content: { status: "done", progress: { tokens: 3 } } },
  ]);
});

describe("the fake agent's steering", () => {
  test("it takes a message at the end of the turn, and replies before it ends", async () => {
    const events: AdapterEvent[] = [];
    const adapter = await open((event) => events.push(event));
    await adapter.startTurn("late-steer", []);
    adapter.steer("one", "go left", []);
    await waitFor(events, turnEnded);
    const taken = events.findIndex((event) => event.type === "message-taken");
    const reply = events.findIndex(
      (event) =>
        event.type === "item-added" &&
        event.content.kind === "agent" &&
        event.content.text === "Steered: go left",
    );
    const end = events.findIndex(turnEnded);
    expect(events[taken]).toEqual({ type: "message-taken", key: "one" });
    expect(taken).toBeLessThan(reply);
    expect(reply).toBeLessThan(end);
    expect(events[end]).toEqual({ type: "turn-ended", outcome: "done" });
  });

  test("a message kept when the turn is interrupted is never taken later", async () => {
    const events: AdapterEvent[] = [];
    const adapter = await open((event) => events.push(event));
    await adapter.startTurn("slow", []);
    adapter.steer("one", "too late", []);
    adapter.interrupt();
    await waitFor(events, turnEnded);
    await adapter.startTurn("settings", []);
    await vi.waitFor(() => {
      if (events.filter(turnEnded).length < 2) throw new Error("The turn has not ended yet");
    });
    expect(events.some((event) => event.type === "message-taken")).toBe(false);
  });

  test("a message that arrives while no script runs is ignored", async () => {
    const events: AdapterEvent[] = [];
    const adapter = await open((event) => events.push(event));
    adapter.steer("one", "nobody listens", []);
    await adapter.startTurn("settings", []);
    await waitFor(events, turnEnded);
    expect(events.some((event) => event.type === "message-taken")).toBe(false);
  });
});

describe("the fake agent's mode switch", () => {
  test("a program that exits while the switch is pending gives failed, not refused", async () => {
    const events: AdapterEvent[] = [];
    const adapter = await open((event) => events.push(event));
    await adapter.startTurn("switch-exit", []);
    expect(await adapter.setMode("ask")).toEqual({
      outcome: "failed",
      text: "The fake agent ended before it switched",
    });
    expect(events.some((event) => event.type === "exited")).toBe(true);
  });

  test("a mode the fake offers is switched to, and one it does not is refused", async () => {
    const adapter = await open(() => {});
    expect(await adapter.setMode("ask")).toEqual({ outcome: "switched" });
    expect(await adapter.setMode("auto")).toEqual({
      outcome: "refused",
      text: "The fake agent has no mode auto",
    });
  });
});
