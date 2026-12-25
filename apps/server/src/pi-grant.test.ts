import { plainText } from "./clean-text.ts";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Duplex } from "node:stream";
import { expect, test, vi, afterEach } from "vite-plus/test";
import { ToolsEndpoint } from "./tools/endpoint.ts";
import { catalogueOf } from "./tools/find-tools.ts";
import { firstTools } from "./tools/first-tools.ts";
import type { AdapterEvent, AdapterTools } from "./adapter.ts";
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
  servers: [],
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

test("the whole reply must be a single success byte", async () => {
  for (const reply of ["", "0", "11", "1x", "2", "1"]) {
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
  }
});

test("a blocked handover expires at 30 seconds, whether or not its write is blocked", async () => {
  for (const stalled of [false, true]) {
    const { clock, pipe, result } = channel(stalled);
    clock.advance(29999);
    expect(pipe.destroyed).toBe(false);
    clock.advance(1);
    expect(await result).toBe(false);
    expect(pipe.destroyed).toBe(true);
    expect(clock.pending).toBe(0);
  }
});

async function open(script: string, grant: AdapterTools | boolean = true) {
  const release = vi.fn();
  const events: AdapterEvent[] = [];
  const raw: string[] = [];
  const clock = new TestClock();
  const pi = await piAdapter(() => piStandIn(undefined, 0, script), clock).open({
    clean: plainText,
    sessionId: "pi",
    folder: home,
    env: { HOME: home },
    mode: "full-access",
    trusted: true,
    model: null,
    thinkingLevel: null,
    reference: undefined,
    tools: typeof grant === "boolean" ? (grant ? { ...tools, release } : undefined) : grant,
    processes: { add() {}, remove() {} },
    report: (e) => events.push(e),
    rawLog: (line) => raw.push(line),
    drop() {},
    log() {},
  });
  const wait = async (type: string) =>
    vi.waitFor(() => expect(events.some((e) => e.type === type)).toBe(true), {
      timeout: 5000,
      interval: 5,
    });
  const ready = async () =>
    vi.waitFor(
      () => expect(raw.some((line) => line.includes('"command":"get_state"'))).toBe(true),
      { timeout: 5000, interval: 5 },
    );
  const notices = () =>
    events.filter((e) => e.type === "item-added" && e.content.kind === "notice").length;
  return { pi, events, raw, clock, wait, ready, notices, release };
}

test("without the extension Pi gets no extra descriptor and the session says tools are off", async () => {
  expect(grants.extensionExists(join(home, "missing"))).toBe(false);
  expect(grants.extensionExists(home)).toBe(false);
  vi.spyOn(grants, "extensionExists").mockReturnValue(false);
  const { pi, events, wait, notices, release } = await open("normal");
  try {
    await pi.startTurn("mcp-info", []);
    await wait("turn-ended");
    expect(
      events.some((e) => e.type === "item-changed" && e.content.text === '{"pipe":false}'),
    ).toBe(true);
    expect(notices()).toBe(1);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    await pi.close();
  }
});

test.each(["prompt", "stop"])("a stalled pipe gates %s and releases cleanly", async (action) => {
  const { pi, wait, clock, ready, notices, events, release } = await open("stall");
  try {
    await pi.startTurn("history", []);
    await ready();
    clock.advance(29999);
    expect(events).toEqual([]);
    if (action === "stop") pi.interrupt();
    else clock.advance(1);
    await wait("turn-ended");
    if (action === "stop") {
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
  expect(release).toHaveBeenCalledTimes(1);
});

test.each(["exit-pipe", "tools-refused"])(
  "handing over to a child during %s does not hang",
  async (scenario) => {
    const { pi, clock, wait, notices, release } = await open(scenario);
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
    expect(release).toHaveBeenCalledTimes(1);
  },
);

test("an extension that reports itself disabled after the opening state turns tools off", async () => {
  const { pi, events, notices, wait, release } = await open("disabled");
  try {
    await pi.startTurn("mcp-info", []);
    await wait("turn-ended");
    expect(notices()).toBe(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(
      events.some(
        (event) => event.type === "item-changed" && String(event.content.text).includes('"digest"'),
      ),
    ).toBe(true);
  } finally {
    await pi.close();
  }
});

test("late registration cannot call show_message, while a neighbour and a reopened session can", async () => {
  const endpoint = await ToolsEndpoint.open({ version: "1", log() {} });
  const shown: string[] = [];
  const service = endpoint.serve({
    clock: new TestClock(),
    catalogue: catalogueOf(firstTools()),
    sessions: () => ({
      addNotice: (session, text) => shown.push(session + " " + text),
      turnRunning: () => true,
      setHold() {},
      findPage: vi.fn(),
      readPage: vi.fn(),
      showPage: vi.fn(),
      offerBuild: vi.fn(),
      showProof: vi.fn(),
      askForApproval: vi.fn(),
      askForSecret: vi.fn(),
    }),
  });
  const first = service.grant("one");
  const other = service.grant("two");
  const call = async (grant: AdapterTools, late = false) => {
    const { pi, wait, clock, ready, notices, raw } = await open(
      late ? "after-deadline" : "normal",
      grant,
    );
    try {
      await pi.startTurn("mcp-message", []);
      if (late) {
        await ready();
        clock.advance(30000);
      }
      await wait("turn-ended");
      expect(notices()).toBe(late ? 1 : 0);
      expect(
        raw.some(
          (line) =>
            line.includes("tool_execution_end") &&
            line.includes("show_message") &&
            line.includes('"isError":' + late),
        ),
      ).toBe(true);
      if (late) {
        const response = await fetch(grant.url, {
          method: "POST",
          headers: { Authorization: "Bearer " + grant.token },
        });
        expect(response.status).toBe(401);
      }
    } finally {
      await pi.close();
    }
  };
  try {
    await call(first.tools, true);
    expect(shown).toEqual([]);
    await call(other.tools);
    const reopened = service.grant("one");
    first.revoke();
    expect(reopened.tools.token === first.tools.token).toBe(false);
    await call(reopened.tools);
    expect(shown).toEqual(["two tools check", "one tools check"]);
  } finally {
    await endpoint.stop();
  }
}, 20000);

test("Pi accepts fifty addresses over its private pipe and withdraws an occupied name", async () => {
  const servers = Array.from({ length: 50 }, (_, index) => ({
    name: index === 31 ? "occupied" : ("server" + index).padEnd(32, "a"),
    url: tools.url + "/s/" + randomUUID(),
  }));
  const confirmed: string[][] = [];
  const { pi, wait, events } = await open("normal", {
    ...tools,
    servers,
    confirmServers: (names) => confirmed.push([...names]),
  });
  try {
    await pi.startTurn("mcp-info", []);
    await wait("turn-ended");
    expect(confirmed).toEqual([servers.map((s) => s.name).filter((name) => name !== "occupied")]);
    expect(
      events.some(
        (e) =>
          e.type === "item-added" &&
          e.content.kind === "notice" &&
          String(e.content.text).includes("occupied"),
      ),
    ).toBe(true);
    expect(JSON.stringify(events).includes(tools.token)).toBe(false);
  } finally {
    await pi.close();
  }
});
