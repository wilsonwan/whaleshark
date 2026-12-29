import { createHash } from "node:crypto";
import type { SessionHold } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { TestClock } from "../test-sessions.ts";
import {
  agentClosedText,
  endCalls,
  invalidInputText,
  needsTurnText,
  tooLargeText,
  tooManyRunningText,
  ToolCalls,
  turnStoppedText,
  waitText,
  type CallRequest,
  type CallResult,
} from "./calls.ts";
import type { ToolSessions } from "./catalogue.ts";
import { catalogueOf, findMatches, maxMatches, noMatchText } from "./find-tools.ts";
import { defineTool, maxResultBytes } from "./catalogue.ts";
import { z } from "zod";
import {
  holdEndedText,
  maxNoticesPerMinute,
  shownText,
  tooManyNoticesText,
} from "./first-tools.ts";
import { largeResultBytes, lookupQuery, testTools } from "./test-catalogue.ts";
import { callsPerMinute, maxRunningCalls, TokenStore } from "./tokens.ts";

const session = "8e2d4c6a-1f3b-4a5c-9d7e-0b1c2d3e4f5a";

function setup() {
  const clock = new TestClock();
  const logs: string[] = [];
  const notices: string[] = [];
  const holds: (SessionHold | undefined)[] = [];
  const turn = { running: false };
  const sessions: ToolSessions = {
    addNotice: (_, text) => notices.push(text),
    setHold: (_, hold) => holds.push(hold),
    turnRunning: () => turn.running,
    findPage: () => {
      throw new Error("These tests have no page");
    },
    readPage: () => {
      throw new Error("These tests have no page");
    },
    showPage: () => Promise.reject(new Error("These tests show no page")),
    offerBuild: () => Promise.reject(new Error("These tests offer no build")),
    showProof: () => Promise.reject(new Error("These tests show no proof")),
    askForApproval: () => Promise.reject(new Error("Unexpected approval")),
    askForSecret: () => Promise.reject(new Error("These tests ask for no secret")),
  };
  const taken: unknown[] = [];
  const typed = defineTool({
    name: "test_typed",
    title: "Take typed fields",
    description: "Takes fields of several types. Only tests serve it.",
    area: "tests",
    input: z.strictObject({
      note: z.string().max(20).optional(),
      count: z.number().optional(),
      now: z.boolean().optional(),
      rows: z
        .array(z.strictObject({ text: z.string().max(20), count: z.number().optional() }))
        .max(4)
        .optional(),
    }),
    core: false,
    askFirst: false,
    needsTurn: false,
    run: ({ input }) => {
      taken.push(input);
      return { text: "Taken." };
    },
  });
  const calls = new ToolCalls({
    catalogue: catalogueOf([...testTools(), typed]),
    sessions: () => sessions,
    clock,
    log: (line) => logs.push(line),
  });
  const tokens = new TokenStore();
  const { grant, token } = tokens.issue(session, clock.now());
  const loads: string[][] = [];
  const call = (name: string, args: unknown = {}, signal = new AbortController().signal) => {
    const request: CallRequest = { name, args, signal, load: (names) => loads.push([...names]) };
    return calls.call(grant, request);
  };
  const callTyped = (args: object) => call("test_typed", args);
  return { clock, logs, notices, holds, turn, grant, token, tokens, call, callTyped, taken, loads };
}

const errorOf = (result: CallResult) => ("error" in result ? result.error : undefined);
const textOf = (result: CallResult) => ("text" in result ? result.text : undefined);

async function letStartedCallsRun(): Promise<void> {
  for (let index = 0; index < 5; index++) await new Promise((resolve) => setImmediate(resolve));
}

describe("the session token", () => {
  test("is 43 characters of base64url, and two tokens differ", () => {
    const tokens = new TokenStore();
    const one = tokens.issue("a", 0).token;
    const two = tokens.issue("b", 0).token;
    expect(one).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(two).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(one).not.toBe(two);
  });

  test("finds only live grants at every position in a longer value", () => {
    const store = new TokenStore();
    const { token, grant } = store.issue("a", 0);
    for (const text of [token, token + "x", "x" + token, "a/" + token + "/b", "x" + token + "x"])
      expect(store.contains(text)).toBe(true);
    expect(store.contains(token.slice(1))).toBe(false);
    expect(store.contains("a".repeat(100))).toBe(false);
    store.remove(grant);
    expect(store.contains(token)).toBe(false);
  });

  test("the store holds only the SHA-256 hashes of its tokens", () => {
    const tokens = new TokenStore();
    const issued = [tokens.issue("a", 0).token, tokens.issue("b", 0).token];
    const contents = tokens.contents();
    expect(contents).toEqual(
      issued.map((token) => createHash("sha256").update(token).digest("hex")),
    );
    for (const token of issued) expect(JSON.stringify(contents)).not.toContain(token);
  });

  test("finds a live token's session, and nothing for a wrong, short, other or revoked one", () => {
    const tokens = new TokenStore();
    const { token, grant } = tokens.issue("a", 0);
    const other = tokens.issue("b", 0);
    expect(tokens.find(token)).toBe(grant);
    expect(tokens.find(other.token)).toBe(other.grant);
    expect(tokens.find(token.slice(1))).toBeUndefined();
    expect(tokens.find(`${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`)).toBeUndefined();
    expect(tokens.find("")).toBeUndefined();
    tokens.remove(grant);
    expect(tokens.find(token)).toBeUndefined();
    expect(tokens.ofSession("a")).toBeUndefined();
    expect(tokens.contents()).toHaveLength(1);
    expect(grant.revoked).toBe(true);
  });
});

describe("the limits of a token", () => {
  test(`the bucket lets ${callsPerMinute} calls through, refuses the next with the wait, and refills one a second`, async () => {
    const { call, clock } = setup();
    expect(callsPerMinute).toBe(60);
    for (let index = 0; index < 60; index++) {
      expect(textOf(await call("test_lookup")), `call ${index + 1}`).toBeDefined();
    }
    expect(errorOf(await call("test_lookup"))).toBe(waitText(1));
    clock.advance(999);
    expect(errorOf(await call("test_lookup"))).toBe(waitText(1));
    clock.advance(1);
    expect(textOf(await call("test_lookup"))).toBeDefined();
    expect(errorOf(await call("test_lookup"))).toBe(waitText(1));
  });

  test(`${maxRunningCalls} calls run at once, and the fifth is refused`, async () => {
    const { call, grant } = setup();
    expect(maxRunningCalls).toBe(4);
    const running = Array.from({ length: 4 }, () => call("test_wait"));
    await letStartedCallsRun();
    expect(errorOf(await call("test_wait"))).toBe(tooManyRunningText);
    expect(errorOf(await call("show_message", { text: "Hi" }))).toBe(tooManyRunningText);
    endCalls(grant, agentClosedText);
    await Promise.all(running);
  });

  test("refused and revoked calls log one code each without changing the reply", async () => {
    const { call, grant, logs, tokens, clock } = setup();
    const pending = Array.from({ length: 4 }, () => call("test_wait"));
    await letStartedCallsRun();
    expect(errorOf(await call("terminal_wait", {}))).toBe(tooManyRunningText);
    for (let i = 5; i < callsPerMinute; i++) grant.bucket.take(clock.now());
    expect(errorOf(await call("terminal_wait", {}))).toBe(waitText(1));
    tokens.remove(grant);
    endCalls(grant, agentClosedText);
    expect((await Promise.all(pending)).map(errorOf)).toEqual(Array(4).fill(agentClosedText));
    expect(errorOf(await call("terminal_list"))).toBe(agentClosedText);
    expect(logs.map((line) => line.split(": ").at(-1))).toEqual([
      "too_many_running",
      "rate_limited",
      ...Array(5).fill("agent_closed"),
    ]);
  });

  test("a call that ends frees its place", async () => {
    const { call, grant } = setup();
    const running = Array.from({ length: 4 }, () => call("test_wait"));
    await letStartedCallsRun();
    endCalls(grant, agentClosedText);
    expect((await Promise.all(running)).map(errorOf)).toEqual(Array(4).fill(agentClosedText));
    expect(textOf(await call("test_lookup"))).toBeDefined();
  });

  test(`show_message shows at most ${maxNoticesPerMinute} messages a session a minute`, async () => {
    const { call, notices, clock } = setup();
    for (let index = 0; index < 20; index++) {
      expect(textOf(await call("show_message", { text: `M${index}` }))).toBe(shownText);
    }
    expect(errorOf(await call("show_message", { text: "One more" }))).toBe(tooManyNoticesText);
    expect(notices).toHaveLength(20);
    clock.advance(60_000);
    expect(textOf(await call("show_message", { text: "Later" }))).toBe(shownText);
    expect(notices.at(-1)).toBe("Later");
  });
});

describe("a call", () => {
  test("whose input fails its schema names at most three paths, and never a value", async () => {
    const { call, notices } = setup();
    expect(errorOf(await call("show_message", {}))).toBe(invalidInputText([{ path: ["text"] }]));
    const long = await call("show_message", { text: "secret-value ".repeat(400) });
    expect(errorOf(long)).toBe("The input does not fit the tool's schema at: text.");
    expect(errorOf(await call("keep_working", { reason: 5, minutes: "a" }))).toBe(
      "The input does not fit the tool's schema at: reason, minutes.",
    );
    expect(notices).toEqual([]);
    expect(invalidInputText(["a", "b", "c", "d"].map((key) => ({ path: [key.repeat(200)] })))).toBe(
      `The input does not fit the tool's schema at: ${["a", "b", "c"].map((key) => `${key.repeat(99)}…`).join(", ")}.`,
    );
  });

  test("takes a number, a yes or no and a list that came as text", async () => {
    const { callTyped, taken } = setup();
    expect(await callTyped({ count: "3", now: "true", rows: '[{"text":"One"}]' })).toEqual({
      text: "Taken.",
    });
    expect(taken).toEqual([{ count: 3, now: true, rows: [{ text: "One" }] }]);
  });

  test("keeps a text that looks like JSON where the schema takes text", async () => {
    const { callTyped, taken } = setup();
    for (const note of ["[1]", "true"])
      expect(textOf(await callTyped({ note, count: "3" }))).toBe("Taken.");
    expect(taken).toEqual([
      { note: "[1]", count: 3 },
      { note: "true", count: 3 },
    ]);
  });

  test("whose text for another type does not fit is refused, by its paths alone", async () => {
    const { callTyped, taken, logs } = setup();
    const refusal = async (args: object) => errorOf(await callTyped(args));
    const at = (...paths: string[][]) => invalidInputText(paths.map((path) => ({ path })));
    expect(await refusal({ count: "three", rows: "[{" })).toBe(at(["count"], ["rows"]));
    expect(await refusal({ rows: '[{"text":"One"},{"text":"private"},{"text":5}]' })).toBe(
      at(["rows", "2", "text"]),
    );
    expect(await refusal({ count: '"3"' })).toBe(at(["count"]));
    expect(await refusal({ rows: [{ text: "One", count: "3" }] })).toBe(at(["rows", "0", "count"]));
    expect(await refusal({ count: "3", other: "4" })).toBe(at([]));
    expect(taken).toEqual([]);
    expect(logs.join("\n")).not.toContain("private");
  });

  test("of an unknown tool gets MCP's error for an unknown tool, with the name cut to 64 characters", async () => {
    const { call, logs } = setup();
    expect(await call("n".repeat(100))).toEqual({ unknownTool: `${"n".repeat(63)}…` });
    expect(logs.at(-1)).toMatch(/an unknown tool, refused in/);
    expect(logs.at(-1)).not.toContain("nnn");
  });

  test("of a tool that needs a turn is refused while no turn runs", async () => {
    const { call, turn, grant } = setup();
    expect(errorOf(await call("test_turn_wait"))).toBe(needsTurnText);
    turn.running = true;
    const during = call("test_turn_wait");
    await letStartedCallsRun();
    endCalls(grant, turnStoppedText);
    expect(errorOf(await during)).toBe(turnStoppedText);
  });

  test("whose result is over 8 KiB fails with a tool error and one log line", async () => {
    const { call, logs } = setup();
    expect(largeResultBytes).toBe(9 * 1024);
    expect(errorOf(await call("test_large"))).toBe(tooLargeText);
    expect(logs).toEqual([
      expect.stringMatching(
        new RegExp(
          `^Tool call in session ${session}: test_large, error in \\d+ ms: result_too_large: its result was 9216 bytes, over 8192$`,
        ),
      ),
    ]);
  });

  test("is logged in one line, with no input, result or token", async () => {
    const { call, logs, token } = setup();
    await call("show_message", { text: "private words" });
    expect(logs).toEqual([`Tool call in session ${session}: show_message, ok in 0 ms`]);
    expect(logs.join("\n")).not.toContain("private");
    expect(logs.join("\n")).not.toContain(token);
  });

  test("ended by a revoked token, a stopped turn or a closed connection", async () => {
    const { call, grant, turn } = setup();
    turn.running = true;
    const connection = new AbortController();
    const waiting = call("test_wait");
    const duringTurn = call("test_turn_wait");
    const dropped = call("test_wait", {}, connection.signal);
    await letStartedCallsRun();
    endCalls(grant, turnStoppedText, (running) => running.needsTurn);
    expect(errorOf(await duringTurn)).toBe(turnStoppedText);
    connection.abort();
    expect(errorOf(await dropped)).toBe("The tool call was cancelled.");
    endCalls(grant, agentClosedText);
    expect(errorOf(await waiting)).toBe(agentClosedText);
    expect(errorOf(await call("test_lookup"))).toBeUndefined();
  });

  test("with a token revoked before it runs is refused", async () => {
    const { call, grant, tokens } = setup();
    tokens.remove(grant);
    expect(errorOf(await call("test_lookup"))).toBe(agentClosedText);
  });

  test("of a tool that is not listed still runs", async () => {
    const { call } = setup();
    expect(textOf(await call("test_lookup"))).toBe("The record says 42.");
  });
});

describe("keep_working", () => {
  test("holds for 1 to 60 whole minutes, with the reason as given", async () => {
    const { call, holds, clock } = setup();
    const result = await call("keep_working", { reason: "build\tand\ntest", minutes: 60 });
    expect(textOf(result)).toMatch(/^The session is held working until \d\d:\d\d, local time\.$/);
    expect(holds).toEqual([{ reason: "build\tand\ntest", until: clock.now() + 60 * 60_000 }]);
    expect(errorOf(await call("keep_working", { reason: "x", minutes: 61 }))).toMatch(/minutes/);
    expect(errorOf(await call("keep_working", { reason: "x", minutes: 1.5 }))).toMatch(/minutes/);
    expect(errorOf(await call("keep_working", { reason: "x".repeat(81), minutes: 1 }))).toMatch(
      /reason/,
    );
    expect(holds).toHaveLength(1);
  });

  test("with 0 minutes ends the hold", async () => {
    const { call, holds } = setup();
    expect(textOf(await call("keep_working", { reason: "done", minutes: 0 }))).toBe(holdEndedText);
    expect(holds).toEqual([undefined]);
  });
});

describe("find_tools", () => {
  test("loads the matches, best first, and loads nothing for a query that matches nothing", async () => {
    const { call, loads } = setup();
    const found = await call("find_tools", { query: lookupQuery });
    expect(textOf(found)?.split("\n")[0]).toBe(
      "test_lookup: Look up a test record. Looks up a record of the test catalogue. Only tests serve it.",
    );
    expect(loads[0]?.[0]).toBe("test_lookup");
    expect(textOf(await call("find_tools", { query: "zebra quantum harmonica" }))).toBe(
      noMatchText,
    );
    expect(loads).toHaveLength(1);
  });

  test("names the catalogue's areas in its description", () => {
    expect(catalogueOf(testTools()).entries.get("find_tools")?.description).toContain(
      "The catalogue has tools for: secrets, messages, browser, terminals, devices, proof, sessions, schedules, projects, subagents, settings, forge, tests.",
    );
    expect(catalogueOf(testTools()).entries.get("find_tools")?.description).toContain(
      `Returns up to ${maxMatches} matches`,
    );
  });

  test("returns at most 8 matches, within 8 KiB, even for the largest entries", () => {
    const largest = Array.from({ length: 12 }, (_, index) =>
      defineTool({
        name: `wide_${String(index).padStart(2, "0")}_${"w".repeat(32)}`,
        title: "🐋".repeat(60),
        description: `whale ${"🐋".repeat(1018)}`,
        area: "whales",
        input: z.object({}),
        core: false,
        askFirst: false,
        needsTurn: false,
        run: () => ({ text: "" }),
      }),
    );
    const { names, text } = findMatches("whale", largest);
    expect(names.length).toBeGreaterThan(0);
    expect(names.length).toBeLessThanOrEqual(maxMatches);
    expect(text.split("\n")).toHaveLength(names.length);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(maxResultBytes);
    const small = largest.map((each) => ({ ...each, title: "Whale", description: "whale" }));
    expect(findMatches("whale", small).names).toHaveLength(maxMatches);
  });

  test("takes a query of 1 to 200 characters", async () => {
    const { call } = setup();
    expect(errorOf(await call("find_tools", { query: "🐋".repeat(200) }))).toBeUndefined();
    expect(errorOf(await call("find_tools", { query: "🐋".repeat(201) }))).toMatch(/query/);
    expect(errorOf(await call("find_tools", { query: "" }))).toMatch(/query/);
  });
});
