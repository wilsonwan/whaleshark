import { plainText } from "./clean-text.ts";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vite-plus/test";
import { sessionInstructions } from "./codex-input.ts";
import {
  CodexAnswerError,
  CodexEndedError,
  CodexRpc,
  CodexSilentError,
  elicitation,
  maxErrorLength,
  maxPendingRequests,
  maxUnreadBytes,
  unknownErrorText,
} from "./codex-rpc.ts";
import { TestClock } from "./test-sessions.ts";

function setup(unread = 0, mainThread?: () => string) {
  const clock = new TestClock();
  const written: string[] = [];
  const notifications: [string, unknown][] = [];
  const drops: string[] = [];
  const raw: string[] = [];
  const state = { unread };
  const rpc = new CodexRpc({
    clean: plainText,
    mainThread,
    write: (text) => written.push(text),
    unreadBytes: () => state.unread,
    onNotification: (method, params) => notifications.push([method, params]),
    drop: (reason) => drops.push(reason),
    rawLog: (text) => raw.push(text),
    clock,
  });
  const sent = () => written.map((text) => JSON.parse(text) as Record<string, unknown>);
  return { rpc, clock, written, notifications, drops, raw, state, sent };
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("the lines Codex writes", () => {
  test("scrubbing escaped strings preserves exact numbers in tool requests", () => {
    const received: string[] = [];
    const rpc = new CodexRpc({
      clean: plainText,
      write: () => {},
      unreadBytes: () => 0,
      onNotification: () => {},
      onRequest: (_id, _method, params) => {
        received.push(JSON.stringify(params));
        return true;
      },
      drop: () => {},
      rawLog: () => {},
      scrub: (line) => line.replaceAll("private", "[secret]"),
      clock: new TestClock(),
    });
    const params = '{"name":"pri\\u0076ate","record":9007199254740993}';
    rpc.push(`{"id":1,"method":"${elicitation}","params":${params}}\n`);
    expect(received).toEqual(['{"name":"[secret]","record":9007199254740993}']);
  });

  test("a line split across reads is one message", () => {
    const { rpc, notifications, drops } = setup();
    const line = '{"method":"turn/started","params":{"turn":{"id":"t1"}}}\n';
    for (let at = 0; at < line.length; at += 7) rpc.push(line.slice(at, at + 7));
    expect(notifications).toEqual([["turn/started", { turn: { id: "t1" } }]]);
    expect(drops).toEqual([]);
  });

  test("several lines in one read are each a message, in order", () => {
    const { rpc, notifications } = setup();
    rpc.push('{"method":"a"}\n{"method":"b","params":1}\n\n{"method":"c"}\n{"method":"d"');
    expect(notifications).toEqual([
      ["a", undefined],
      ["b", 1],
      ["c", undefined],
    ]);
    rpc.push("}\n");
    expect(notifications.at(-1)).toEqual(["d", undefined]);
  });

  test("a last line with no line feed is read when Codex's output ends", () => {
    const { rpc, notifications } = setup();
    rpc.push('{"method":"last"}');
    expect(notifications).toEqual([]);
    rpc.end();
    expect(notifications).toEqual([["last", undefined]]);
  });

  test("a line is measured in bytes: 16 MiB is read, and one more byte is skipped and dropped once, with a note in the raw log", () => {
    const character = "🐋";
    const frame = '{"method":"big","params":""}';
    const fill = (bytes: number) => {
      const size = Buffer.byteLength(character);
      const left = bytes - frame.length;
      const text = character.repeat(Math.floor(left / size)) + "p".repeat(left % size);
      return `${frame.slice(0, -2)}${text}"}`;
    };
    const { rpc, notifications, drops, raw } = setup();
    expect(Buffer.byteLength(fill(16_777_216))).toBe(16_777_216);
    rpc.push(`${fill(16_777_216)}\n`);
    expect(notifications.map(([method]) => method)).toEqual(["big"]);
    expect(drops).toEqual([]);
    raw.length = 0;
    rpc.push(`${fill(16_777_217)}\n{"method":"after"}\n`);
    expect(notifications.map(([method]) => method)).toEqual(["big", "after"]);
    expect(drops).toEqual(["a line from Codex over 16 MiB"]);
    expect(raw).toEqual(["(a line over 16 MiB was left out)", '{"method":"after"}']);
  });

  test("a line of 17 MiB that arrives in pieces is skipped to its line feed, and the lines after it are read", () => {
    const { rpc, notifications, drops, raw } = setup();
    const piece = "p".repeat(1024 * 1024);
    rpc.push('{"method":"big","params":"');
    for (let sent = 0; sent < 17; sent++) rpc.push(piece);
    rpc.push('"}\n{"method":"after"}\n');
    expect(notifications).toEqual([["after", undefined]]);
    expect(drops).toEqual(["a line from Codex over 16 MiB"]);
    expect(raw).toHaveLength(2);
  });

  describe("the memory of a long line", () => {
    setFlagsFromString("--expose-gc");
    const collect = runInNewContext("gc") as () => void;
    const heapUsed = () => {
      collect();
      return process.memoryUsage().heapUsed;
    };

    test("a line of 64 MiB that has not ended is not held: the heap grows by less than 8 MiB", () => {
      const { rpc, drops } = setup();
      const bound = 8 * 1024 * 1024;
      rpc.push('{"method":"big","params":"');
      const before = heapUsed();
      for (let sent = 0; sent < 64; sent++) {
        rpc.push(Buffer.alloc(1024 * 1024, 97 + (sent % 20)).toString("latin1"));
      }
      expect(drops).toEqual(["a line from Codex over 16 MiB"]);
      expect(heapUsed() - before).toBeLessThan(bound);
      rpc.push('"}\n');
    });
  });
});

describe("a message that is broken", () => {
  test.each([
    ["is not JSON", "this is not json", "a line from Codex that is not JSON"],
    ["is a number", "5", "a message from Codex that is not an object"],
    [
      "has no method, result or error",
      '{"params":{}}',
      "a message from Codex that is no request, response or notification",
    ],
  ])("a message that %s is dropped, and the lines after it are read", (_name, line, reason) => {
    const { rpc, notifications, drops, written } = setup();
    rpc.push(`${line}\n{"method":"after"}\n`);
    expect(drops).toEqual([reason]);
    expect(notifications).toEqual([["after", undefined]]);
    expect(written).toEqual([]);
  });

  test("a response to an id that was never sent is dropped", () => {
    const { rpc, drops, notifications } = setup();
    rpc.push('{"id":99,"result":{}}\n{"id":"x","error":{"message":"m"}}\n{"id":null,"result":1}\n');
    expect(drops).toEqual(Array(3).fill("a response from Codex to a request never sent"));
    expect(notifications).toEqual([]);
  });
});

describe("a request of the adapter's", () => {
  test("is a line with an id, a method and its parameters, and no jsonrpc field, logged as sent", () => {
    const { rpc, written, raw, sent } = setup();
    void rpc.request("thread/start", { approvalPolicy: "never" }, 1000);
    void rpc.request("turn/start", { threadId: "t" }, 1000);
    expect(written).toEqual([
      '{"id":1,"method":"thread/start","params":{"approvalPolicy":"never"}}\n',
      '{"id":2,"method":"turn/start","params":{"threadId":"t"}}\n',
    ]);
    expect(raw).toEqual(written.map((line) => `sent: ${line.trimEnd()}`));
    expect(sent().every((message) => !("jsonrpc" in message))).toBe(true);
  });

  test("account checks and changes keep the account identity out of the raw log", async () => {
    const { rpc, raw } = setup();
    const result = rpc.request("account/rateLimits/read", {}, 2500);
    rpc.push('{"id":1,"result":{"accountId":"test-account"}}\n');
    rpc.push('{"method":"account/updated","params":{"accountId":"test-account"}}\n');
    expect(await result).toEqual({ accountId: "test-account" });
    expect(raw.join(" ")).not.toContain("test-account");
  });

  test("sends session instructions to Codex and keeps their contents out of the log", async () => {
    const { rpc, raw, sent } = setup();
    const advice = sessionInstructions(undefined);
    const config = { developer_instructions: "Use the project glossary." };
    const params = { threadId: "t", developerInstructions: sessionInstructions({ config }) };
    expect(advice).toContain("check it once before promising to use it");
    expect(advice).toContain("opening the ChatGPT app on that computer may help");
    expect(params.developerInstructions).toBe("Use the project glossary.\n\n" + advice);
    expect(config).toEqual({ developer_instructions: "Use the project glossary." });
    const resumed = rpc.request("thread/resume", params, 1000);
    expect(sent()).toEqual([{ id: 1, method: "thread/resume", params }]);
    expect(raw).toEqual([
      'sent: {"id":1,"method":"thread/resume","params":{"threadId":"t","developerInstructions":"[instructions]"}}',
    ]);
    rpc.push('{"id":1,"result":{}}\n');
    await resumed;
  });

  test("resolves with the result of the response with its id, whatever order they come in", async () => {
    const { rpc } = setup();
    const first = rpc.request("a", {}, 1000);
    const second = rpc.request("b", {}, 1000);
    rpc.push('{"id":2,"result":{"n":2}}\n{"id":1,"result":{"n":1}}\n');
    expect(await second).toEqual({ n: 2 });
    expect(await first).toEqual({ n: 1 });
  });

  test("rejects with Codex's message when Codex answers with an error", async () => {
    const { rpc } = setup();
    const result = rpc.request("thread/resume", {}, 1000);
    rpc.push('{"id":1,"error":{"code":-32600,"message":"no rollout found for thread id abc"}}\n');
    const error = await failure(result);
    expect(error).toBeInstanceOf(CodexAnswerError);
    expect((error as Error).message).toBe("no rollout found for thread id abc");
  });

  test("cuts the text of an error to 2,000 characters", async () => {
    const { rpc } = setup();
    const result = rpc.request("a", {}, 1000);
    rpc.push(`${JSON.stringify({ id: 1, error: { message: "e".repeat(5000) } })}\n`);
    const error = (await failure(result)) as Error;
    expect(error.message).toHaveLength(maxErrorLength);
    expect(maxErrorLength).toBe(2000);
    expect(error.message.endsWith("…")).toBe(true);
  });

  test.each([
    ["an error with a message of spaces", { message: "  \n" }],
    ["an error that is text", "bad"],
  ])("says Codex reported an error for %s", async (_name, error) => {
    const { rpc } = setup();
    const result = rpc.request("a", {}, 1000);
    rpc.push(`${JSON.stringify({ id: 1, error })}\n`);
    expect(((await failure(result)) as Error).message).toBe(unknownErrorText);
  });
});

describe("the time limit of a request", () => {
  test("rejects as silent exactly when the limit passes, and Codex's late answer is dropped", async () => {
    const { rpc, clock, drops } = setup();
    const result = failure(rpc.request("turn/start", {}, 30_000));
    clock.advance(29_999);
    let settled = false;
    void result.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    clock.advance(1);
    const error = await result;
    expect(error).toBeInstanceOf(CodexSilentError);
    expect((error as Error).message).toContain("turn/start");
    rpc.push('{"id":1,"result":{}}\n');
    expect(drops).toEqual(["a response from Codex to a request never sent"]);
  });
});

describe("the requests left unanswered", () => {
  test("at most 16 are open, and the 17th is refused without being sent", async () => {
    const { rpc, written } = setup();
    expect(maxPendingRequests).toBe(16);
    const open = Array.from({ length: maxPendingRequests }, () => rpc.request("a", {}, 1000));
    expect(written).toHaveLength(16);
    const refused = await failure(rpc.request("b", {}, 1000));
    expect(refused).toBeInstanceOf(CodexSilentError);
    expect(written).toHaveLength(16);
    rpc.push('{"id":1,"result":"x"}\n');
    expect(await open[0]).toBe("x");
    const next = rpc.request("c", {}, 1000);
    expect(written).toHaveLength(17);
    rpc.end();
    await Promise.all([next, ...open.slice(1)].map(failure));
  });
});

describe("a request from Codex", () => {
  test("is refused with an error that says the client does not handle it, and dropped once", () => {
    const { rpc, written, drops, notifications, sent } = setup();
    rpc.push(
      '{"id":7,"method":"item/commandExecution/requestApproval","params":{"command":"rm"}}\n',
    );
    expect(sent()).toEqual([
      { id: 7, error: { code: -32601, message: "Whaleshark does not handle this request" } },
    ]);
    expect(written[0]?.endsWith("\n")).toBe(true);
    expect(drops).toEqual(["a request from Codex, which was refused"]);
    expect(notifications).toEqual([]);
  });

  test("keeps the id as it came, a number or text", () => {
    const { rpc, sent } = setup();
    rpc.push('{"id":"abc-1","method":"x"}\n{"id":0,"method":"y"}\n');
    expect(sent().map((message) => message.id)).toEqual(["abc-1", 0]);
  });

  test.each([
    ["an id that is an object", '{"id":{"a":1},"method":"x"}'],
    ["an id of 257 characters", `{"id":"${"i".repeat(257)}","method":"x"}`],
  ])("with %s is dropped and not answered", (_name, line) => {
    const { rpc, written, drops } = setup();
    rpc.push(`${line}\n`);
    expect(written).toEqual([]);
    expect(drops).toEqual(["a request from Codex without a usable id"]);
  });

  test("gets no answer while more than 1 MiB of what was written to Codex is still unread", () => {
    const { rpc, written, drops, state } = setup();
    expect(maxUnreadBytes).toBe(1024 * 1024);
    state.unread = maxUnreadBytes + 1;
    rpc.push('{"id":1,"method":"x"}\n{"id":2,"method":"y"}\n');
    expect(written).toEqual([]);
    expect(drops).toEqual(Array(2).fill("a request from Codex, which does not read its answers"));
    state.unread = maxUnreadBytes;
    rpc.push('{"id":3,"method":"z"}\n');
    expect(written).toHaveLength(1);
  });
});

describe("the end of Codex's output", () => {
  test("rejects every open request as ended, and clears their limits", async () => {
    const { rpc, clock } = setup();
    const open = [rpc.request("a", {}, 30_000), rpc.request("b", {}, 30_000)];
    rpc.end();
    const errors = await Promise.all(open.map(failure));
    expect(errors.map((error) => error instanceof CodexEndedError)).toEqual([true, true]);
    expect(clock.pending).toBe(0);
  });

  test("rejects a request made afterwards without sending it, and sends no notification", async () => {
    const { rpc, written } = setup();
    rpc.end();
    expect(await failure(rpc.request("a", {}, 1000))).toBeInstanceOf(CodexEndedError);
    rpc.notify("initialized");
    expect(written).toEqual([]);
  });
});

test("an outgoing request reaching 16 MiB is refused before it occupies a slot or is logged", async () => {
  const { rpc, written, raw, clock } = setup();
  await expect(rpc.request("turn/start", { text: "😀".repeat(4194304) }, 30000)).rejects.toThrow(
    "too large",
  );
  expect(written).toEqual([]);
  expect(raw).toEqual([]);
  expect(clock.pending).toBe(0);
});

test("an RPC error has no control characters", async () => {
  const { rpc } = setup();
  const answer = rpc.request("turn/steer", {}, 10000);
  rpc.push(JSON.stringify({ id: 1, error: { message: "bad\nvalue\0" } }) + "\n");
  await expect(answer).rejects.toThrow("bad value ");
});

test("a stopped turn releases the steer and interrupt slots without disturbing a skill read", async () => {
  const { rpc, clock } = setup();
  const skills = rpc.request("skills/list", {}, 30000);
  for (let i = 0; i < 20; i++) {
    const pending = ["turn/steer", "turn/interrupt"].map((method) =>
      failure(rpc.request(method, {}, 30000)),
    );
    rpc.interrupted();
    expect(await Promise.all(pending)).toEqual([
      expect.any(CodexEndedError),
      expect.any(CodexEndedError),
    ]);
    expect(clock.pending).toBe(1);
  }
  rpc.push('{"id":1,"result":{}}\n');
  expect(await skills).toEqual({});
});

test("a result and an error never count as an unambiguous steer refusal", async () => {
  const error = { code: -32600, message: "refusal" };
  const { rpc } = setup();
  const response = rpc.request("turn/steer", {}, 1000);
  rpc.push(JSON.stringify({ id: 1, error, result: { turnId: "t" } }) + "\n");
  const problem = await failure(response);
  expect(problem).toBeInstanceOf(Error);
  expect(problem).not.toBeInstanceOf(CodexAnswerError);
});

test("without a tool grant, direct and nested collaboration details stay out of the raw log", () => {
  const { rpc, raw, notifications } = setup(0, () => "parent");
  const items = [
    {
      type: "subAgentActivity",
      agentThreadId: "private-child",
      agentPath: "/root/child",
      kind: "started",
      id: "id",
    },
    {
      type: "collabAgentToolCall",
      receiverThreadIds: ["private-child"],
      prompt: "private prompt",
      agentsStates: { "private-child": { status: "completed", message: "private report" } },
    },
  ];
  for (const item of items)
    rpc.push(
      JSON.stringify({ method: "item/completed", params: { threadId: "parent", item } }) + "\n",
    );
  rpc.push(
    JSON.stringify({ method: "turn/completed", params: { threadId: "parent", turn: { items } } }) +
      "\n",
  );
  expect(notifications.at(-1)).toMatchObject(["turn/completed", { turn: { items } }]);
  expect(raw).toHaveLength(3);
  expect(JSON.parse(raw[0]!)).toEqual({
    method: "item/completed",
    params: { item: { type: "subAgentActivity", kind: "started" } },
  });
  expect(raw.join("")).not.toContain("private");
});

test("activity logs keep completed and discard unrecognized kinds and details", () => {
  const { rpc, raw } = setup(0, () => "parent");
  for (const kind of ["completed", "private-kind"])
    rpc.push(
      JSON.stringify({
        method: "item/started",
        params: {
          threadId: "parent",
          item: {
            type: "subAgentActivity",
            kind,
            model: "private-model",
            agentPath: "private-path",
            agentThreadId: "private-id",
          },
        },
      }) + "\n",
    );
  expect(raw.map((line) => JSON.parse(line))).toEqual([
    { method: "item/started", params: { item: { type: "subAgentActivity", kind: "completed" } } },
    { method: "item/started", params: { item: { type: "subAgentActivity" } } },
  ]);
});
