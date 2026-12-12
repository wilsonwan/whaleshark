import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { expect, test, vi, afterEach } from "vite-plus/test";
import type { AdapterEvent } from "./adapter.ts";
import { piAdapter } from "./pi.ts";
import * as grants from "./pi-grant.ts";
import { TestClock } from "./test-sessions.ts";
import { piStandIn } from "./test-setups.ts";
import { home, useSessionServers } from "./test-session-server.ts";

useSessionServers();
afterEach(() => vi.restoreAllMocks());
const tools = {
  url: "http://127.0.0.1:1/mcp",
  token: randomBytes(32).toString("base64url"),
  preAllowed: ["read"],
};
function channel(stall = false) {
  const clock = new TestClock();
  const sent: Buffer[] = [];
  const pipe = new Duplex({
    read() {},
    write(chunk: Buffer, _, callback) {
      sent.push(chunk);
      if (!stall) callback();
    },
  });
  const result = grants.giveTools(pipe, tools, clock);
  return { clock, pipe, result, sent };
}

test.each(["", "0", "11", "1x", "2", "1"])(
  "the whole reply must be a single success byte (%s)",
  async (reply) => {
    const { clock, pipe, result, sent } = channel();
    expect(sent.length).toBe(1);
    expect(sent[0]!.toString() === JSON.stringify({ url: tools.url, token: tools.token })).toBe(
      true,
    );
    for (const byte of reply) pipe.push(byte);
    pipe.push(null);
    expect(await result).toBe(reply === "1");
    expect(pipe.destroyed).toBe(true);
    expect(clock.pending).toBe(0);
  },
);
test.each([false, true])(
  "a blocked handover expires at 30 seconds, blocked write %s",
  async (stalled) => {
    const { clock, pipe, result } = channel(stalled);
    clock.advance(29999);
    expect(pipe.destroyed).toBe(false);
    clock.advance(1);
    expect(await result).toBe(false);
    expect(pipe.destroyed).toBe(true);
    expect(clock.pending).toBe(0);
  },
);

async function open(script: string, grant = true) {
  const events: AdapterEvent[] = [];
  const raw: string[] = [];
  const clock = new TestClock();
  const pi = await piAdapter(() => piStandIn(undefined, 0, script), clock).open({
    sessionId: "pi",
    folder: home,
    env: { HOME: home },
    mode: "full-access",
    trusted: true,
    model: null,
    thinkingLevel: null,
    reference: undefined,
    tools: grant ? tools : undefined,
    processes: { add() {}, remove() {} },
    report: (e) => events.push(e),
    rawLog: (line) => raw.push(line),
    drop() {},
    log() {},
  });
  const wait = async (type: string) =>
    vi.waitFor(() => expect(events.some((e) => e.type === type)).toBe(true), { timeout: 5000 });
  const ready = async () =>
    vi.waitFor(
      () => expect(raw.some((line) => line.includes('"command":"get_state"'))).toBe(true),
      { timeout: 5000 },
    );
  const notices = () =>
    events.filter((e) => e.type === "item-added" && e.content.kind === "notice").length;
  return { pi, events, raw, clock, wait, ready, notices };
}

test.each([false, true])(
  "no extension or extra descriptor when missing, grant %s",
  async (grant) => {
    expect(grants.extensionExists(join(home, "missing"))).toBe(false);
    expect(grants.extensionExists(home)).toBe(false);
    if (grant) vi.spyOn(grants, "extensionExists").mockReturnValue(false);
    const { pi, events, wait, notices } = await open("normal", grant);
    try {
      await pi.startTurn("mcp-info", []);
      await wait("turn-ended");
      expect(
        events.some((e) => e.type === "item-changed" && e.content.text === '{"pipe":false}'),
      ).toBe(true);
      expect(notices()).toBe(grant ? 1 : 0);
    } finally {
      await pi.close();
    }
  },
);

test.each(["prompt", "compact", "stop", "close"])(
  "a stalled pipe gates %s and releases cleanly",
  async (action) => {
    const { pi, wait, clock, ready, notices, events } = await open("stall");
    try {
      if (action === "compact") await pi.compact!();
      else await pi.startTurn("history", []);
      await ready();
      clock.advance(29999);
      expect(events).toEqual([]);
      if (action === "stop") pi.interrupt();
      else if (action === "close") await pi.close();
      else clock.advance(1);
      if (action !== "close") await wait("turn-ended");
      if (action === "stop" || action === "close") {
        await wait("exited");
        expect(readdirSync(join(home, "pi-sessions"))).toEqual([]);
        expect(notices()).toBe(0);
      } else {
        expect(notices()).toBe(1);
        expect(events).toContainEqual({ type: "turn-ended", outcome: "done" });
      }
    } finally {
      await pi.close();
    }
    expect(clock.pending).toBe(0);
  },
);

test.each(["early-close", "exit-pipe"])(
  "handing over to a child during %s does not hang",
  async (scenario) => {
    const { pi, clock, wait, notices } = await open(scenario);
    try {
      await pi.startTurn("history", []);
      if (scenario === "exit-pipe") {
        await wait("exited");
        expect(existsSync(join(home, "pi-sessions"))).toBe(false);
      } else {
        await wait("turn-ended");
        expect(notices()).toBe(1);
      }
    } finally {
      await pi.close();
    }
    expect(clock.pending).toBe(0);
  },
);

test.each(["late-read", "disabled"])(
  "the extension reports %s after the opening state",
  async (scenario) => {
    const { pi, events, notices, wait } = await open(scenario);
    try {
      await pi.startTurn("mcp-info", []);
      await wait("turn-ended");
      expect(notices()).toBe(scenario === "disabled" ? 1 : 0);
      expect(
        events.some(
          (event) =>
            event.type === "item-changed" && String(event.content.text).includes('"digest"'),
        ),
      ).toBe(true);
    } finally {
      await pi.close();
    }
  },
);
