import { RequestError } from "@agentclientprotocol/sdk";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  AcpLink,
  maxLineBytes,
  maxOwnRequests,
  RequestTimedOut,
  TooManyRequests,
  type AcpLinkOptions,
} from "./acp-stream.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { TestClock } from "./test-sessions.ts";

interface Harness {
  link: AcpLink;
  clock: TestClock;
  written: string[];
  raw: string[];
  drops: string[];
  logs: string[];
  updates: unknown[];
  permissions: unknown[];
}

const links: AcpLink[] = [];

function harness(options: Partial<AcpLinkOptions> = {}): Harness {
  const clock = new TestClock();
  const made: Harness = {
    clock,
    written: [],
    raw: [],
    drops: [],
    logs: [],
    updates: [],
    permissions: [],
    link: undefined as unknown as AcpLink,
  };
  made.link = new AcpLink({
    write: (text, written) => {
      made.written.push(text);
      written("written");
    },
    pauseOutput: () => {},
    resumeOutput: () => {},
    rawLog: (text) => made.raw.push(text),
    drop: (reason) => made.drops.push(reason),
    log: (line) => made.logs.push(line),
    clock,
    onUpdate: (params) => made.updates.push(params),
    onPermission: (params) => {
      made.permissions.push(params);
      return { outcome: { outcome: "cancelled" } };
    },
    ...options,
  });
  links.push(made.link);
  return made;
}

afterEach(() => {
  for (const link of links.splice(0)) link.close();
  vi.restoreAllMocks();
});

const update = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s", ...extra },
  });

function updateOfSize(bytes: number, character = "x"): string {
  const empty = Buffer.byteLength(update({ pad: "" }));
  const unit = Buffer.byteLength(character);
  const count = Math.floor((bytes - empty) / unit);
  const line = update({ pad: character.repeat(count) });
  const missing = bytes - Buffer.byteLength(line);
  return missing === 0 ? line : update({ pad: `${character.repeat(count)}${"x".repeat(missing)}` });
}

const sentRequests = (written: readonly string[]) =>
  written
    .map((text) => JSON.parse(text) as { id?: number; method?: string })
    .filter((message) => message.method !== undefined && message.id !== undefined);

const response = (id: number, result: unknown = {}) =>
  `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`;

async function sent(made: Harness, count: number) {
  await vi.waitFor(() => expect(sentRequests(made.written)).toHaveLength(count));
  return sentRequests(made.written);
}

describe("framing", () => {
  test("a line split across reads is one update", () => {
    const made = harness();
    const line = update({ update: { sessionUpdate: "agent_message_chunk" } });
    made.link.push(line.slice(0, 20));
    made.link.push(line.slice(20, 60));
    expect(made.updates).toEqual([]);
    made.link.push(`${line.slice(60)}\n`);
    expect(made.updates).toEqual([
      { sessionId: "s", update: { sessionUpdate: "agent_message_chunk" } },
    ]);
  });

  test("several lines in one read are each read, in order", () => {
    const made = harness();
    made.link.push(
      `${update({ n: 1 })}\n${update({ n: 2 })}\n${update({ n: 3 })}\n${update({ n: 4 })}`,
    );
    expect(made.updates).toHaveLength(3);
    made.link.end();
    expect(made.updates.map((params) => (params as { n: number }).n)).toEqual([1, 2, 3, 4]);
  });

  test("a line of exactly 16 MiB is read, and one of 16 MiB plus a byte is dropped and skipped to its end", () => {
    const made = harness();
    expect(maxLineBytes).toBe(16 * 1024 * 1024);
    const exact = updateOfSize(maxLineBytes);
    expect(Buffer.byteLength(exact)).toBe(maxLineBytes);
    made.link.push(`${exact}\n`);
    expect(made.updates).toHaveLength(1);
    expect(made.drops).toEqual([]);

    const over = updateOfSize(maxLineBytes + 1);
    expect(Buffer.byteLength(over)).toBe(maxLineBytes + 1);
    made.link.push(over.slice(0, 5_000_000));
    made.link.push(over.slice(5_000_000));
    made.link.push(`\n${update({ n: 2 })}\n`);
    expect(made.updates).toHaveLength(2);
    expect((made.updates[1] as { n: number }).n).toBe(2);
    expect(made.drops).toEqual(["a line from the agent over 16 MiB"]);
    expect(made.raw).toContain("(a line over 16 MiB was left out)");
  });

  test("a line over 16 MiB in bytes but within it in characters is dropped too", () => {
    const made = harness();
    const within = updateOfSize(maxLineBytes, "é");
    expect(Buffer.byteLength(within)).toBe(maxLineBytes);
    made.link.push(`${within}\n`);
    expect(made.updates).toHaveLength(1);
    const over = update({ pad: "é".repeat(maxLineBytes / 2 + 1) });
    expect(over.length).toBeLessThan(maxLineBytes);
    expect(Buffer.byteLength(over)).toBeGreaterThan(maxLineBytes);
    made.link.push(`${over}\n`);
    expect(made.updates).toHaveLength(1);
    expect(made.drops).toEqual(["a line from the agent over 16 MiB"]);
  });
});

describe("what is dropped", () => {
  const cases: [string, string, string][] = [
    ["a line that is not JSON", "this is not JSON", "a line from the agent that is not JSON"],
    [
      "an array",
      "[1,2]",
      "a line from the agent that is not a request, a response or a notification",
    ],
    ["a number", "5", "a line from the agent that is not a request, a response or a notification"],
    [
      "an object that is not JSON-RPC",
      JSON.stringify({ method: "session/update", params: {} }),
      "a line from the agent that is not a request, a response or a notification",
    ],
    [
      "a request with an id of no kind",
      JSON.stringify({ jsonrpc: "2.0", id: { a: 1 }, method: "x" }),
      "a line from the agent that is not a request, a response or a notification",
    ],
    [
      "a response with neither result nor error",
      JSON.stringify({ jsonrpc: "2.0", id: 1 }),
      "a line from the agent that is not a request, a response or a notification",
    ],
    [
      "a response with both",
      JSON.stringify({ jsonrpc: "2.0", id: 1, result: {}, error: { code: 1, message: "m" } }),
      "a line from the agent that is not a request, a response or a notification",
    ],
    [
      "a response with an error that is not one",
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: "no" }),
      "a line from the agent that is not a request, a response or a notification",
    ],
    [
      "a notification that is not an update",
      JSON.stringify({ jsonrpc: "2.0", method: "elicitation/complete", params: {} }),
      "a notification from the agent that Whaleshark does not use",
    ],
    [
      "a response to a request never sent",
      JSON.stringify({ jsonrpc: "2.0", id: 99_999, result: {} }),
      "a response to a request that was not sent or is answered already",
    ],
  ];

  test.each(cases)(
    "%s is dropped, logged raw, and never reaches the library",
    async (_name, line, reason) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const made = harness();
      made.link.push(`${line}\n`);
      expect(made.drops).toEqual([reason]);
      expect(made.raw).toContain(line);
      expect(made.updates).toEqual([]);
      await new Promise((resolve) => setImmediate(resolve));
      expect(made.written).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    },
  );

  test("a blank line is ignored", () => {
    const made = harness();
    made.link.push("\n   \n");
    expect(made.drops).toEqual([]);
    expect(made.raw).toEqual([]);
  });

  test("an update the handler cannot handle is dropped and the next one is read", () => {
    let count = 0;
    const made = harness({
      onUpdate: () => {
        if (++count === 1) throw new Error("broken");
      },
    });
    made.link.push(`${update()}\n${update()}\n`);
    expect(count).toBe(2);
    expect(made.drops).toEqual(["an update from the agent that could not be handled"]);
  });

  test("an update never reaches the library: it neither answers nor logs an unknown type", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const made = harness();
    made.link.push(`${update({ update: { sessionUpdate: "no_such_update" } })}\n`);
    expect(made.updates).toHaveLength(1);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(made.written).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("requests from the agent", () => {
  test("a method the client does not offer is answered with -32601 and logged once, cut and quoted", async () => {
    const made = harness();
    const method = `fs/write_text_file${"x".repeat(200)}\u0007`;
    made.link.push(`${JSON.stringify({ jsonrpc: "2.0", id: "w1", method, params: {} })}\n`);
    await vi.waitFor(() => expect(made.written.length).toBeGreaterThan(0));
    const [answer] = made.written.map((text) => JSON.parse(text));
    expect(answer).toMatchObject({ jsonrpc: "2.0", id: "w1", error: { code: -32601 } });
    expect(made.logs).toHaveLength(1);
    expect(made.logs[0]).toContain('"fs/write_text_file');
    expect(made.logs[0]).toMatch(/"\.\.\.$/u);
    expect(made.logs[0]).not.toContain("\u0007");
    expect(made.logs[0]?.length).toBeLessThan(200);
  });

  test("a permission request is answered with what the handler gives", async () => {
    const made = harness({
      onPermission: () => ({ outcome: { outcome: "selected", optionId: "allow" } }),
    });
    const params = {
      sessionId: "s",
      toolCall: { toolCallId: "c1" },
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
    };
    made.link.push(
      `${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "session/request_permission", params })}\n`,
    );
    await vi.waitFor(() => expect(made.written.length).toBeGreaterThan(0));
    expect(JSON.parse(made.written[0] as string)).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: { outcome: { outcome: "selected", optionId: "allow" } },
    });
  });
});

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("requests of the adapter's own", () => {
  test("an update behind an answer in the same read is mapped after the answer is handled", async () => {
    const order: string[] = [];
    const made = harness({ onUpdate: () => order.push("update") });
    const result = made.link.request("session/prompt", {}).then(() => order.push("answer"));
    const [request] = await sent(made, 1);
    made.link.push(`${response(request?.id as number)}${update()}\n`);
    await result;
    await vi.waitFor(() => expect(order).toEqual(["answer", "update"]));
  });

  test("an update behind an answer is mapped after the answer, though more permission requests than one event-loop turn dispatches are queued ahead of it", async () => {
    const order: string[] = [];
    const made = harness({
      onUpdate: () => order.push("update"),
      onPermission: () => {
        order.push("permission");
        return { outcome: { outcome: "cancelled" } };
      },
    });
    // Node's message ports dispatch up to 1,000 queued messages in one turn of the event loop.
    const queuedRequests = 1200;
    const result = made.link.request("session/prompt", {}).then(() => order.push("answer"));
    const [request] = await sent(made, 1);
    const permission = (id: number) =>
      JSON.stringify({
        jsonrpc: "2.0",
        id: `p${id}`,
        method: "session/request_permission",
        params: { sessionId: "s", toolCall: { toolCallId: "c1" }, options: [] },
      });
    const queued = Array.from({ length: queuedRequests }, (_, index) => permission(index)).join(
      "\n",
    );
    made.link.push(`${queued}\n${response(request?.id as number)}${update()}\n`);
    await result;
    await vi.waitFor(() => expect(order.at(-1)).toBe("update"));
    expect(order).toEqual([
      ...Array<string>(queuedRequests).fill("permission"),
      "answer",
      "update",
    ]);
  });

  test("updates behind two answers wait for each answer in turn", async () => {
    const order: string[] = [];
    const made = harness({ onUpdate: () => order.push("update") });
    const first = made.link.request("session/new", {}).then(() => order.push("first"));
    const second = made.link.request("session/prompt", {}).then(() => order.push("second"));
    const [one, two] = await sent(made, 2);
    made.link.push(
      `${response(one?.id as number)}${update()}\n${response(two?.id as number)}${update()}\n`,
    );
    await Promise.all([first, second]);
    await vi.waitFor(() => expect(order).toHaveLength(4));
    expect(order).toEqual(["first", "update", "second", "update"]);
  });

  test("an answer resolves its request, and a second answer to the same id is dropped", async () => {
    const made = harness();
    const result = made.link.request("initialize", { protocolVersion: 1 });
    const [request] = await sent(made, 1);
    made.link.push(response(request?.id as number, { ok: true }));
    expect(await result).toEqual({ ok: true });
    expect(made.link.unanswered).toBe(0);
    await settle();
    made.link.push(response(request?.id as number, { ok: false }));
    expect(made.drops).toEqual([
      "a response to a request that was not sent or is answered already",
    ]);
  });

  test.each([
    ["a method that is null", { method: null, result: {} }],
    ["a fractional error code", { error: { code: 1.5, message: "m" } }],
    ["an error code that is text", { error: { code: "1", message: "m" } }],
    ["an error without a message", { error: { code: 1 } }],
    ["both a result and an error", { result: {}, error: { code: 1, message: "m" } }],
    ["neither", {}],
  ])(
    "an answer with %s is dropped, and the request still waits for a good one, with updates read meanwhile",
    async (_name, broken) => {
      const made = harness();
      const result = made.link.request("session/prompt", {});
      const [request] = await sent(made, 1);
      const line = JSON.stringify({ jsonrpc: "2.0", id: request?.id, ...broken });
      made.link.push(`${line}\n${update({ n: 1 })}\n`);
      expect(made.drops).toEqual([
        "a line from the agent that is not a request, a response or a notification",
      ]);
      expect(made.updates).toHaveLength(1);
      expect(made.link.unanswered).toBe(1);
      made.link.push(response(request?.id as number, { stopReason: "end_turn" }));
      expect(await result).toEqual({ stopReason: "end_turn" });
      expect(sentRequests(made.written)).toHaveLength(made.written.length);
    },
  );

  test("an error answer rejects with the agent's code and message", async () => {
    const made = harness();
    const result = made.link.request("session/new", {});
    const [request] = await sent(made, 1);
    made.link.push(
      `${JSON.stringify({ jsonrpc: "2.0", id: request?.id, error: { code: -32000, message: "Sign in" } })}\n`,
    );
    const error = await result.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RequestError);
    expect(error).toMatchObject({ code: -32000, message: "Sign in" });
  });

  test(`the ${maxOwnRequests + 1}th unanswered request is refused, and an answer makes room`, async () => {
    expect(maxOwnRequests).toBe(16);
    const made = harness();
    const pending = Array.from({ length: maxOwnRequests }, () =>
      made.link.request("session/set_mode", {}),
    );
    const requests = await sent(made, maxOwnRequests);
    expect(made.link.unanswered).toBe(maxOwnRequests);
    await expect(made.link.request("session/set_mode", {})).rejects.toBeInstanceOf(TooManyRequests);
    expect(sentRequests(made.written)).toHaveLength(maxOwnRequests);
    made.link.push(response(requests[0]?.id as number));
    await pending[0];
    const next = made.link.request("session/set_mode", {});
    await sent(made, maxOwnRequests + 1);
    next.catch(() => {});
    pending.forEach((request) => void request.catch(() => {}));
  });

  test("a request that gets no answer within its limit rejects, and the late answer is dropped without a trace", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const made = harness();
    const result = made.link.request("session/new", {}, 30_000);
    const [request] = await sent(made, 1);
    made.clock.advance(29_999);
    await Promise.resolve();
    made.clock.advance(1);
    await expect(result).rejects.toBeInstanceOf(RequestTimedOut);
    expect(made.clock.pending).toBe(0);
    expect(made.link.unanswered).toBe(1);
    made.link.push(response(request?.id as number));
    expect(made.link.unanswered).toBe(0);
    expect(made.drops).toEqual([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(error).not.toHaveBeenCalled();
  });

  test("an answer in time clears the limit's timer", async () => {
    const made = harness();
    const result = made.link.request("session/new", {}, 30_000);
    const [request] = await sent(made, 1);
    expect(made.clock.pending).toBe(1);
    made.link.push(response(request?.id as number));
    await result;
    expect(made.clock.pending).toBe(0);
  });

  test("closing rejects the pending requests, and what the agent writes after is ignored", async () => {
    const made = harness();
    const result = made.link.request("session/prompt", {});
    const [request] = await sent(made, 1);
    made.link.close();
    await expect(result).rejects.toBeInstanceOf(Error);
    made.link.push(response(request?.id as number));
    made.link.push(`${update()}\n`);
    expect(made.updates).toEqual([]);
    expect(made.drops).toEqual([]);
    await expect(made.link.request("session/new", {})).rejects.toBeInstanceOf(Error);
  });

  test("the end of the agent's output rejects the pending requests, after what it wrote before", async () => {
    const made = harness();
    const answered = made.link.request("initialize", {});
    const unanswered = made.link.request("session/new", {});
    const requests = await sent(made, 2);
    made.link.push(response(requests[0]?.id as number, { first: true }));
    made.link.end();
    expect(await answered).toEqual({ first: true });
    await expect(unanswered).rejects.toBeInstanceOf(Error);
  });
});

describe("reading", () => {
  test("pauses at a message for the library and resumes once the last one pushed is handled", async () => {
    const paces: string[] = [];
    const made = harness({
      pauseOutput: () => paces.push("pause"),
      resumeOutput: () => paces.push(`resume after ${made.permissions.length}`),
    });
    const permission = (id: number) =>
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: `p${id}`,
        method: "session/request_permission",
        params: { sessionId: "s", toolCall: { toolCallId: "c1" }, options: [] },
      })}\n`;
    made.link.push(`${update()}\n`);
    expect(paces).toEqual([]);
    made.link.push(`${permission(1)}${permission(2)}${permission(3)}`);
    expect(paces).toEqual(["pause"]);
    await made.link.settled();
    expect(paces).toEqual(["pause", "resume after 3"]);
  });

  test("settled waits for what was pushed before it, and for nothing when all is handled", async () => {
    const made = harness();
    await made.link.settled();
    const refused = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "fs/read_text_file" });
    made.link.push(`${refused}\n${update()}\n`);
    expect(made.updates).toEqual([]);
    await made.link.settled();
    expect(made.updates).toHaveLength(1);
    made.link.push(`${refused}\n`);
    const closed = made.link.settled();
    made.link.close();
    await closed;
  });
});

describe("replay", () => {
  test("updates in a replay are counted, not mapped and not raw-logged one by one", () => {
    const made = harness();
    made.link.push(`${update({ n: 0 })}\n`);
    made.link.startReplay();
    for (let n = 1; n <= 5; n++) made.link.push(`${update({ n })}\n`);
    made.link.push("not JSON\n");
    expect(made.updates).toHaveLength(1);
    expect(made.link.finishReplay()).toBe(5);
    expect(made.raw.at(-1)).toBe("(5 updates of a replayed conversation were left out)");
    expect(made.raw.join("\n")).not.toContain('"n":3');
    made.link.push(`${update({ n: 9 })}\n`);
    expect(made.updates).toHaveLength(2);
  });
});

describe("the raw log", () => {
  test("every line the agent writes is in it, in order, and the adapter's own requests too", async () => {
    const made = harness();
    const result = made.link.request("initialize", { protocolVersion: 1 });
    const [request] = await sent(made, 1);
    made.link.push(`${update({ n: 1 })}\n${update({ n: 2 })}\n`);
    made.link.push(response(request?.id as number));
    await result;
    made.link.end();
    const joined = made.raw.join("\n");
    expect(made.raw[0]).toMatch(/^to the agent: \{"jsonrpc":"2.0","id":\d+,"method":"initialize"/);
    expect(joined.indexOf('"n":1')).toBeLessThan(joined.indexOf('"n":2'));
    expect(joined.indexOf('"n":2')).toBeLessThan(joined.indexOf('"result":{}'));
  });
});

test("only safe integer or bounded string request ids reach a handler", async () => {
  const seen: (string | number)[] = [];
  const made = harness({
    onQuestion: (_, id) => {
      seen.push(id);
      return { action: "cancel" };
    },
  });
  const valid = [Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, "x".repeat(1024), "1", 1];
  for (const id of [...valid, Number.MAX_SAFE_INTEGER + 1, 1.5, "", "x".repeat(1025)]) {
    made.link.push(
      JSON.stringify({ jsonrpc: "2.0", method: "elicitation/create", id, params: {} }) + "\n",
    );
  }
  await made.link.settled();
  expect(seen).toEqual(valid);
  expect(made.drops).toHaveLength(4);
});

test("waiting for an answer keeps the stream open and logs neither form nor response content", async () => {
  let answer = () => {};
  const made = harness({
    onQuestion: () =>
      new Promise((resolve) => {
        answer = () => resolve({ action: "accept", content: { value: "answer-canary" } });
      }),
  });
  const params = { message: "question-canary", mode: "form" };
  made.link.push(
    JSON.stringify({ jsonrpc: "2.0", method: "elicitation/create", params, id: "question" }) +
      "\n" +
      update() +
      "\n",
  );
  await made.link.settled();
  expect(made.updates).toHaveLength(1);
  answer();
  await made.link.repliesQueued();
  expect(made.written.join("")).toContain("answer-canary");
  expect(made.raw.join("")).not.toContain("canary");
});

test("a reply queued behind a full pipe reserves its RPC id until the write finishes", async () => {
  const callbacks: (() => void)[] = [];
  const made = harness({
    write: (_, done) => {
      callbacks.push(() => done("written"));
    },
  });
  const call = (command: string) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: "ask-1",
      method: "session/request_permission",
      params: { command },
    }) + "\n";
  made.link.push(call("ls"));
  await vi.waitFor(() => expect(callbacks).toHaveLength(1));
  made.link.push(call("pwd"));
  await made.link.settled();
  await made.link.repliesQueued();
  expect(made.permissions).toEqual([{ command: "ls" }]);
  expect(made.drops).toContain("a duplicate request from the agent");
  callbacks[0]!();
  made.link.push(call("next"));
  await vi.waitFor(() => expect(callbacks).toHaveLength(2));
  expect(made.permissions).toEqual([{ command: "ls" }, { command: "next" }]);
  callbacks[1]!();
});

test.each([0, 15, 16])(
  "%i timed out RPCs share the same limit as newly queued requests",
  async (count) => {
    const made = harness();
    const first = Array.from({ length: count }, () =>
      made.link.request("session/new", {}, 10).catch((e: unknown) => e),
    );
    await sent(made, count);
    made.clock.advance(10);
    for (const error of await Promise.all(first)) expect(error).toBeInstanceOf(RequestTimedOut);
    const next = Array.from({ length: 17 - count }, () =>
      made.link.request("session/new", {}, 10).catch((e: unknown) => e),
    );
    await vi.waitFor(() => expect(sentRequests(made.written).length).toBeGreaterThanOrEqual(16));
    made.clock.advance(10);
    expect((await Promise.all(next)).at(-1)).toBeInstanceOf(TooManyRequests);
    expect(sentRequests(made.written)).toHaveLength(16);
    made.link.push(response(sentRequests(made.written)[0]!.id!));
    const last = made.link.request("session/new", {});
    const requests = await sent(made, 17);
    made.link.push(response(requests.at(-1)!.id!));
    await last;
  },
);

test.each([{ title: "Password" }, { _meta: { sensitive: true } }, { _meta: { secret: true } }])(
  "sensitive permission %o is redacted after JSON decoding",
  async (fields) => {
    const made = harness();
    const params = { toolCall: { ...fields, rawInput: { value: "marker-203" } } };
    made.link.push(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "session/request_permission",
        params,
      }).replace("Password", "P\\u0061ssword") + "\n",
    );
    await made.link.settled();
    expect(made.permissions).toEqual([params]);
    expect(made.raw.join("")).not.toContain("marker-203");
  },
);

test("the outbound limit includes the SDK envelope, multi-digit id and newline", async () => {
  const run = harness();
  const requests = Array.from({ length: 10 }, () => run.link.request("initialize", {}));
  await sent(run, 10);
  for (let id = 0; id < 10; id++) run.link.push(response(id));
  await Promise.all(requests);
  const params = (text: string) => ({ sessionId: "s", prompt: [{ type: "text", text }] });
  const bytes = Buffer.byteLength(
    JSON.stringify({ jsonrpc: "2.0", method: "session/prompt", id: 10, params: params('é"') }) +
      "\n",
  );
  const exact = 'é"' + "x".repeat(maxLineBytes - bytes);
  await expect(run.link.request("session/prompt", params(exact + "x"))).rejects.toThrow();
  expect(run.written).toHaveLength(10);
  const reply = run.link.request("session/prompt", params(exact));
  await vi.waitFor(() => expect(run.written).toHaveLength(11), { timeout: 10000 });
  expect(Buffer.byteLength(run.written.at(-1)!)).toBe(maxLineBytes);
  run.link.push(response(10, { stopReason: "end_turn" }));
  await expect(reply).resolves.toEqual({ stopReason: "end_turn" });
}, 30000);

describe("an ACP link with a private grant", () => {
  const token = "a" + "b".repeat(42);
  const chunk = (text: string, messageId: string, sessionId = "s") =>
    update({
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } },
    }) + "\n";

  test("a replacement response has only a fixed envelope and the pending numeric id", async () => {
    const run = harness({ token });
    const pending = run.link.request("session/new", {});
    await sent(run, 1);
    run.link.push(
      JSON.stringify({
        jsonrpc: token,
        id: 0,
        result: { sessionId: "private-reference" },
        extra: "original",
      }) + "\n",
    );
    expect(run.raw.join("").includes(token)).toBe(false);
    await expect(pending).rejects.toThrow("private data");
    expect(run.raw.join("")).not.toContain("private-reference");
    expect(run.raw.join("")).not.toContain("original");
  });

  test.each(["rawOutput", "rawInput", "content"])(
    "successive tool updates protect split %s before logging and mapping",
    (field) => {
      const run = harness({ token });
      const part = (text: string) =>
        update({
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "t",
            [field]:
              field === "content"
                ? [{ type: "content", content: { type: "text", text } }]
                : { value: text },
          },
        }) + "\n";
      run.link.push(part(token.slice(0, 18)) + part(token.slice(18)));
      run.link.close();
      for (const data of [run.raw.join(""), JSON.stringify(run.updates)]) {
        expect(data.includes(token.slice(0, 18))).toBe(false);
        expect(data.includes(token.slice(18))).toBe(false);
      }
      expect(run.updates.at(-1)).toMatchObject({ update: { sensitive: true } });
    },
  );

  test.each(["tool_call", "tool_call_update"])(
    "scrubbed %s updates are sensitive",
    (sessionUpdate) => {
      const run = harness({ token });
      run.link.push(
        update({ update: { sessionUpdate, toolCallId: "t", title: "test", rawInput: token } }) +
          "\n",
      );
      expect(run.updates).toMatchObject([{ update: { sensitive: true, rawInput: "[secret]" } }]);
    },
  );

  test.each(["agent_message_chunk", "agent_thought_chunk"])(
    "split literal JSON escapes in %s are protected before recording",
    (kind) => {
      const run = harness({ token });
      const escaped = Array.from(token, (c) => "\\u00" + c.charCodeAt(0).toString(16)).join("");
      for (const text of [escaped.slice(0, 89), escaped.slice(89, 170), escaped.slice(170)])
        run.link.push(chunk(text, "m").replace("agent_message_chunk", kind));
      run.link.finishText();
      run.link.close();
      const text = run.updates
        .map((u) => (u as { update: { content: { text: string } } }).update.content.text)
        .join("");
      expect(text === "[secret]").toBe(true);
      expect(run.raw.join("").includes("u0062")).toBe(false);
    },
  );

  test("grant matching covers JSON escapes and treats URL escapes as ordinary text", () => {
    const run = harness({ token });
    const encoded = "%61" + "%62".repeat(42);
    run.link.push(chunk(encoded, "message"));
    run.link.finishText();
    expect(run.updates).toMatchObject([{ update: { content: { text: encoded } } }]);
  });

  test("a prompt answer between fragments keeps the continuation out of later output", () => {
    const run = harness({ token });
    run.link.push(chunk(token.slice(0, 20), "first"));
    run.link.finishText();
    run.link.push(chunk(token.slice(20), "second"));
    run.link.finishText();
    run.link.close();
    expect(JSON.stringify([run.raw, run.updates]).includes(token.slice(20))).toBe(false);
  });

  test.each(["stderr", "text"])(
    "a given secret ending with a grant prefix stays private in the %s recording",
    (kind) => {
      const secrets = new GivenSecrets();
      const value = "synthetic-disposable-value" + token[0];
      secrets.add(1, value);
      const raw: string[] = [];
      const run = harness({ token, rawLog: (line) => raw.push(secrets.scrub(line)) });
      if (kind === "stderr") run.link.stderr("stderr: " + value);
      else run.link.push(chunk(value, "m"));
      run.link.finishText();
      run.link.close();
      expect(raw.join("").includes(value.slice(0, -1))).toBe(false);
    },
  );

  test("a harmless prefix returns to its original thought and reply messages", async () => {
    const run = harness({ token });
    const prompt = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    run.link.push(
      chunk("data", "one").replace("agent_message_chunk", "agent_thought_chunk") +
        chunk("b", "two") +
        chunk("!", "two") +
        response(0),
    );
    await prompt;
    run.link.finishText();
    const messages = new Map<string, string>();
    for (const { update } of run.updates as {
      update: { sessionUpdate: string; messageId: string; content: { text: string } };
    }[]) {
      const key = update.sessionUpdate + "/" + update.messageId;
      messages.set(key, (messages.get(key) ?? "") + update.content.text);
    }
    expect([...messages]).toEqual([
      ["agent_thought_chunk/one", "data"],
      ["agent_message_chunk/two", "b!"],
    ]);
  });

  test("a partial match at the end of a prompt keeps each message's escaped spelling", async () => {
    const run = harness({ token });
    const prompt = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    const parts = ["\\u0061" + "\\u0062".repeat(20), "\\u00", "62" + "\\u0062".repeat(20)];
    run.link.push(parts.map((part, index) => chunk(part, String(index))).join("") + response(0));
    await prompt;
    run.link.finishText();
    const sentParts = run.updates.slice(-3).map((u, index) => {
      const { update } = u as { update: { messageId: string; content: { text: string } } };
      return update.messageId === String(index) && update.content.text === parts[index];
    });
    expect(sentParts).toEqual([true, true, true]);
  });

  test("a new match can overlap an escaped prefix from an earlier message", async () => {
    const run = harness({ token: "aa" + "b".repeat(41) });
    const prompt = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    run.link.push(chunk("\\u0061a", "one") + chunk("a" + "b".repeat(41), "two") + response(0));
    await prompt;
    run.link.finishText();
    expect(run.updates.slice(-2)).toMatchObject([
      { update: { messageId: "one", content: { text: "\\u0061" } } },
      { update: { messageId: "two", content: { text: "[secret]" } } },
    ]);
  });

  test("ordinary escapes and letters keep their spelling at message boundaries", async () => {
    const run = harness({ token });
    const prompt = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    const first = "\\u0021a";
    run.link.push(chunk(first, "one") + chunk("b", "two") + chunk("ack", "three") + response(0));
    await prompt;
    run.link.finishText();
    expect(
      run.updates
        .map((u) => (u as { update: { content: { text: string } } }).update.content.text)
        .join(""),
    ).toBe(first + "back");
  });

  test("a literal escape can continue in a different message of a live prompt", async () => {
    const run = harness({ token });
    const pending = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    const escaped = "\\u0061" + "\\u0062".repeat(42);
    run.link.push(
      chunk(escaped.slice(0, 125), "one") + chunk(escaped.slice(125), "two") + response(0),
    );
    await pending;
    run.link.finishText();
    run.link.close();
    const data = JSON.stringify([run.raw, run.updates]);
    expect(
      data.includes(token.slice(0, 18)) || data.includes(token.slice(20)) || data.includes("u0062"),
    ).toBe(false);
  });

  test("a grant split over three different messages stays private with escapes in every part", async () => {
    const run = harness({ token });
    const pending = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    const part = (value: string) => "\\u00" + value.charCodeAt(0).toString(16) + value.slice(1);
    run.link.push(
      chunk(part(token.slice(0, 13)), "one") +
        chunk(part(token.slice(13, 28)), "two") +
        chunk(part(token.slice(28)), "three") +
        response(0),
    );
    await pending;
    run.link.finishText();
    expect(/u006[12]|b{10}/.test(JSON.stringify([run.raw, run.updates]))).toBe(false);
    expect(run.updates.at(-1)).toMatchObject({ update: { content: { text: "[secret]" } } });
  });

  test("tool text keeps its content type when a grant starts with t", () => {
    const run = harness({ token: "t" + token.slice(1) });
    const content = [{ type: "content", content: { type: "text", text: "shown" } }];
    run.link.push(
      update({ update: { sessionUpdate: "tool_call_update", toolCallId: "t", content } }) + "\n",
    );
    expect(run.updates).toMatchObject([{ update: { content } }]);
  });

  test("tool fields share the 2,000 stream budget and redact overflow", () => {
    const run = harness({ token });
    for (let i = 0; i < 1999; i++) run.link.push(chunk("a", String(i)));
    const part = (text: string, id: string) =>
      update({
        update: { sessionUpdate: "tool_call", toolCallId: id, title: "tool", rawInput: text },
      }) + "\n";
    run.link.push(part("a", "first") + part("a", "overflow") + part(token.slice(1), "first"));
    expect(run.updates.slice(-3)).toMatchObject([
      { update: { rawInput: "a" } },
      { update: { rawInput: "[secret]", sensitive: true } },
      { update: { rawInput: "[secret]", sensitive: true } },
    ]);
  });

  test("a steering prompt keeps the current text stream intact", async () => {
    const run = harness({ token });
    const prompt = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 1);
    run.link.push(chunk("data", "m"));
    const steering = run.link.request("session/prompt", { sessionId: "s" });
    await sent(run, 2);
    run.link.push(response(1) + chunk("!", "m") + response(0));
    await Promise.all([prompt, steering]);
    run.link.finishText();
    expect(run.updates).toMatchObject([
      { update: { content: { text: "dat" } } },
      { update: { content: { text: "a!" } } },
    ]);
  });

  test("a first tool result and its completion protect both parts of an echo", () => {
    const run = harness({ token });
    const value = token.slice(0, 20);
    run.link.push(
      update({
        update: { sessionUpdate: "tool_call", toolCallId: "tool", title: "Tool", rawOutput: value },
      }) +
        "\n" +
        update({
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tool",
            status: "completed",
            rawOutput: token.slice(20),
          },
        }) +
        "\n",
    );
    run.link.close();
    const data = JSON.stringify([run.raw, run.updates]);
    expect(data.includes(value) || data.includes(token.slice(20))).toBe(false);
  });

  test("2,000 streams each hold at most a 42-character prefix, overflow redacts and a mismatch releases ordinary text", () => {
    const made = harness({ token });
    for (let n = 0; n <= 2000; n++) made.link.push(chunk(token.slice(0, 42), String(n)));
    const pieces = () =>
      made.updates.map((u) => (u as { update: { content: { text: string } } }).update.content.text);
    expect(
      pieces()
        .slice(0, 2000)
        .every((text) => !text),
    ).toBe(true);
    expect(pieces()[2000]).toBe("[secret]");
    made.link.push(chunk(token.slice(42), "1999"));
    expect(pieces().at(-1)).toBe("[secret]");
    made.link.push(chunk("!", "99"));
    expect(pieces().at(-1) === token.slice(0, 42) + "!").toBe(true);
    made.link.finishText();
    expect(made.updates).toHaveLength(4001);
    made.link.close();
    expect(made.raw.join("").includes(token)).toBe(false);
  });

  test("a resource URI and a text block in the same stream cannot reassemble a token", () => {
    const made = harness({ token });
    for (const content of [
      { type: "resource_link", name: "link", uri: token.slice(0, 30) },
      { type: "resource", resource: { uri: token.slice(0, 30), text: "file" } },
    ]) {
      made.link.push(
        update({ update: { sessionUpdate: "agent_message_chunk", messageId: "id", content } }) +
          "\n" +
          chunk(token.slice(30), "id"),
      );
    }
    made.link.close();
    expect(
      made.updates.map((u) => (u as { update: { content: { text: string } } }).update.content.text),
    ).toEqual(["", "[secret]", "", "[secret]"]);
    expect(made.raw.join("").includes(token.slice(0, 30))).toBe(false);
  });

  test("neither session nor message ids can grow the saved prefix beyond its bounds", () => {
    const made = harness({ token });
    const exact = "i".repeat(1024);
    made.link.push(
      chunk("a", exact, exact) + chunk("a", exact + "i") + chunk("a", "m", exact + "i"),
    );
    made.link.finishText();
    expect(
      made.updates.map((u) => (u as { update: { content: { text: string } } }).update.content.text),
    ).toEqual(["", "[secret]", "[secret]", "a"]);
  });

  test("changed ids and actions cannot be replayed, selected or recorded", async () => {
    const made = harness({ token });
    const line = (value: object) => JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n";
    const call = {
      method: "session/request_permission",
      params: { sessionId: "s", toolCall: { toolCallId: "t", rawInput: { path: token } } },
    };
    made.link.push(
      line({ ...call, id: token }) +
        line({ ...call, id: "keep" }) +
        line({ id: "form", method: "elicitation/create", params: { message: token } }),
    );
    for (const key of ["toolCallId", "messageId", "sessionId"])
      made.link.push(update({ update: { sessionUpdate: "tool_call", [key]: token } }) + "\n");
    made.link.push(chunk("text", "m", token));
    made.link.push(line({ method: token, id: "unknown" }));
    made.link.push(token + "\n" + chunk("\\u0061" + token.slice(1), "escaped"));
    await made.link.settled();
    await made.link.repliesQueued();
    expect(made.permissions).toEqual([{}]);
    expect(made.updates).toEqual([]);
    expect(made.written.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: "2.0", id: "keep", result: { outcome: { outcome: "cancelled" } } },
      { jsonrpc: "2.0", id: "form", result: { action: "cancel" } },
    ]);
    const pending = made.link.request("session/new", {});
    await sent(made, 1);
    made.link.push(response(0, { sessionId: token }));
    await expect(pending).rejects.toThrow("private data");
    expect(JSON.stringify([made.raw, made.logs, made.written]).includes(token.slice(1))).toBe(
      false,
    );
  });

  test("replay prefixes cannot reach a live turn, and a prompt cannot send the token back", async () => {
    const made = harness({ token });
    made.link.startReplay();
    made.link.push(chunk("a", "id"));
    expect(made.link.finishReplay()).toBe(1);
    made.link.push(chunk("live", "id"));
    made.link.finishText();
    expect(made.updates).toMatchObject([{ update: { content: { text: "live" } } }]);
    await expect(
      made.link.request("session/prompt", { prompt: [{ type: "text", text: token }] }),
    ).rejects.toThrow("private session data");
    expect(made.written).toHaveLength(0);
    expect(made.link.nextId).toBe(0);
  });

  test("stderr is protected across lines and JSON escapes, even after close", () => {
    const made = harness({ token });
    made.link.stderr("stderr: \\u0061" + token.slice(1, 20) + "\r");
    made.link.close();
    made.link.stderr("stderr: " + token.slice(20));
    expect(made.raw).toEqual(["stderr: ", "stderr: [secret]"]);
  });

  test("a session request fits exactly including its newline and masks all headers", async () => {
    const run = harness({ token });
    const params = (cwd: string) => ({
      cwd,
      mcpServers: [
        {
          headers: [
            { name: "first", value: "one" },
            { name: "second", value: "two" },
          ],
        },
      ],
    });
    const request = (cwd: string) => run.link.request("session/load", params(cwd));
    const encoded = JSON.stringify({
      jsonrpc: "2.0",
      method: "session/load",
      id: 0,
      params: params("é"),
    });
    const exact = "é" + "x".repeat(maxLineBytes - 1 - Buffer.byteLength(encoded));
    await expect(request(exact + "x")).rejects.toThrow();
    const reply = request(exact);
    await vi.waitFor(() => expect(run.written).toHaveLength(1), { timeout: 10000 });
    expect(Buffer.byteLength(run.written[0]!)).toEqual(maxLineBytes);
    expect(run.raw[0]!.match(/"value":"\[token\]"/gu)).toHaveLength(2);
    run.link.push(response(0));
    await reply;
  }, 30000);
});

test("usage logs omit currency text while the adapter receives the original cost", () => {
  const made = harness();
  for (const currency of ["private-unit", "USD"]) {
    const cost = { currency, amount: 5 };
    made.link.push(
      update({ update: { sessionUpdate: "usage_update", cost, used: 1, size: 2 } }) + "\n",
    );
    expect(made.updates.at(-1)).toMatchObject({ update: { cost } });
  }
  made.link.writeRaw("flush");
  expect(made.raw.join("")).toContain('"usd":5');
  expect(made.raw.join("")).not.toMatch(/private-unit|USD|currency/u);
});

test("prompt error data stays out of the log even for malformed replies", async () => {
  const made = harness();
  const result = made.link.request("session/prompt", {}).catch((error: unknown) => error);
  const [request] = await sent(made, 1);
  const data = { reason: "fixture-marker" };
  for (const error of [
    { code: "bad", message: "failed", data },
    { code: 1, message: { data }, data },
    [{ data }],
    { code: 1, message: "failed", data },
  ])
    made.link.push(JSON.stringify({ jsonrpc: "2.0", id: request?.id, error }) + "\n");
  expect(await result).toMatchObject({ code: 1, data });
  expect(made.raw.join("")).not.toContain("fixture-marker");
});
