import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { expect, test } from "vite-plus/test";
import { begin } from "./acp-server-support.ts";
import { grok } from "./grok.ts";
import {
  connect,
  dataDir,
  entityData,
  refusal,
  startSession,
  stop,
  turn,
  useSessionServers,
} from "./test-session-server.ts";

useSessionServers();

const usage = {
  inputTokens: 19316,
  outputTokens: 31,
  totalTokens: 19347,
  cachedReadTokens: 2560,
  cacheCreationTokens: 0,
  reasoningTokens: 30,
  modelCalls: 1,
  numTurns: 1,
};
const meta = { modelId: "grok-4.7", usage };
const read = (changes: object = {}) =>
  grok.promptTokens!({ stopReason: "end_turn", _meta: { ...meta, ...changes } }, "ref");
const first = {
  model: "grok-4.7",
  input: 16756,
  output: 31,
  cacheRead: 2560,
  cacheWrite: 0,
  reasoning: 30,
};

test("only the matching single-call aggregate supplies counts", () => {
  expect(
    read({ sessionId: "ref", ...usage, usage: { ...usage, modelUsage: { "grok-4.7": usage } } }),
  ).toEqual(first);
  expect(read({ sessionId: "other" })).toBeUndefined();
  expect(read({ ...usage, usage: undefined })).toBeUndefined();
  expect(grok.promptTokens!(null, "ref")).toBeUndefined();
  expect(grok.promptTokens!({ stopReason: "cancelled", _meta: meta }, "ref")).toBeUndefined();
  expect(grok.promptTokens!({ stopReason: "end_turn", usage }, "ref")).toBeUndefined();
  for (const change of [
    { modelCalls: 2 },
    { numTurns: 2 },
    { cacheCreationTokens: 1 },
    { totalTokens: 19346 },
    { cachedReadTokens: 19317 },
    { reasoningTokens: 32 },
    { inputTokens: "19316" },
    { cachedReadTokens: -1 },
    { reasoningTokens: 0.5 },
    { outputTokens: undefined },
  ])
    expect(read({ usage: { ...usage, ...change } })).toBeUndefined();
  for (const modelId of [undefined, "", "a".repeat(101), "bad\nname"])
    expect(read({ modelId })).toEqual({ ...first, model: null });
  const modelId = "a".repeat(100);
  expect(read({ modelId })).toEqual({ ...first, model: modelId });
});

test("zero, inclusive cache and reasoning bounds and safe token totals", () => {
  for (const n of [0, Number.MAX_SAFE_INTEGER]) {
    for (const input of [0, n]) {
      const output = n - input;
      expect(
        read({
          usage: {
            ...usage,
            inputTokens: input,
            cachedReadTokens: input,
            outputTokens: output,
            reasoningTokens: output,
            totalTokens: n,
          },
        }),
      ).toEqual({
        ...first,
        input: 0,
        cacheRead: input,
        output,
        reasoning: output,
      });
    }
  }
  const unsafe = Number.MAX_SAFE_INTEGER + 1;
  expect(
    read({
      usage: {
        ...usage,
        inputTokens: unsafe,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: unsafe,
      },
    }),
  ).toBeUndefined();
});

test("Grok estimates each turn once across resume without plan, stop or spending capabilities", async () => {
  const agent = "grok";
  const server = await begin(agent);
  let peer = await connect();
  const { client } = peer;
  expect(
    (await client.call("agents.list", {})).agents.find((a) => a.id === agent)?.capabilities,
  ).toMatchObject({
    limits: false,
    limitStop: false,
    spendReset: false,
  });
  expect((await client.call("usage.limits", {})).agents).toContainEqual(
    expect.objectContaining({ agent, state: "missing", spendReset: false }),
  );
  expect((await refusal(client.call("usage.spendReset", { agent }))).code).toBe("unsupported");
  const session = await startSession(peer, agent, undefined, "auto");
  const report = (by: "model" | "session") =>
    peer.client.call("usage.report", {
      agent,
      by,
      since: Date.now() - 86400000,
      until: Date.now() + 1000,
    });
  expect(await turn(peer, session, "grok-usage throttled")).toBe("error");
  expect((await entityData(peer, "session", session)).limitWait).toBeNull();
  for (const text of ["usage-cost 1", "usage", "grok-usage context", "grok-usage other"])
    expect(await turn(peer, session, text)).toBe("done");
  expect((await report("session")).rows).toEqual([]);
  expect(await turn(peer, session, "grok-usage")).toBe("done");
  expect((await report("session")).rows).toMatchObject([
    {
      session,
      turns: 1,
      input: 16756,
      output: 31,
      cacheRead: 2560,
      cacheWrite: 0,
      priced: "estimated",
      estimatedCostMicros: 34978,
    },
  ]);
  await stop(server);
  await begin(agent);
  peer = await connect();
  expect(await turn(peer, session, "grok-usage second")).toBe("done");
  const totals = {
    turns: 2,
    input: 16954,
    output: 57,
    cacheRead: 21760,
    cacheWrite: 0,
    priced: "estimated",
    reportedCostMicros: 0,
    estimatedCostMicros: 45130,
  };
  expect((await report("session")).rows).toMatchObject([{ session, ...totals }]);
  expect((await report("model")).rows).toMatchObject([{ model: first.model, ...totals }]);
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(db.prepare("SELECT reasoning,cost_micros FROM usage ORDER BY id").all()).toEqual([
      { reasoning: 30, cost_micros: null },
      { reasoning: 25, cost_micros: null },
    ]);
  } finally {
    db.close();
  }
}, 30000);
