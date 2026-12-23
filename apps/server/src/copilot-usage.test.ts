import { plainText } from "./clean-text.ts";
import { copilotPlan } from "./copilot-usage.ts";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vite-plus/test";
import { acpAdapter } from "./acp.ts";
import { AcpUsage } from "./acp-usage.ts";
import { begin, chooseStartScript, standInSessions } from "./acp-server-support.ts";
import type { UsageEvent, UsageSoFar } from "./adapter.ts";
import { copilot } from "./copilot.ts";
import { copilotUsage, copilotLimits, copilotSignedIn } from "./copilot-usage.ts";
import { acpStandIn, copilotStandInVersion } from "./test-setups.ts";
import {
  connect,
  home,
  dataDir,
  isRunning,
  refusal,
  startSession,
  stop,
  turn,
  useSessionServers,
  waitForAgentItem,
  waitForState,
} from "./test-session-server.ts";

useSessionServers();
vi.setConfig({ testTimeout: 30000 });
const agent = "copilot";
const first = {
  inputTokens: 16819,
  outputTokens: 5,
  totalTokens: 16824,
  thoughtTokens: 0,
  cachedReadTokens: 0,
  cachedWriteTokens: 16816,
};
const second = {
  inputTokens: 33682,
  outputTokens: 10,
  totalTokens: 33692,
  thoughtTokens: 0,
  cachedReadTokens: 16816,
  cachedWriteTokens: 16860,
};

function tracker(reference?: string, usageSoFar?: UsageSoFar) {
  const events: UsageEvent[] = [];
  const usage = new AcpUsage(
    "id",
    {
      reference,
      usageSoFar,
      drop: () => {},
      report: (event) => {
        if (event.type === "usage") events.push(event);
      },
    },
    copilotUsage,
  );
  return (snapshot: unknown, model = "one", nextModel?: string) => {
    usage.start(model);
    usage.read({ currency: "credits", amount: 2 });
    usage.read({ currency: "premium_requests", amount: 3 });
    usage.read({ currency: "USD", amount: 123 });
    if (nextModel) usage.change(nextModel);
    usage.prompt({ usage: snapshot });
    usage.flush();
    return events.at(-1)!;
  };
}

test.each([
  ["a sign-in", {}, { isAuthenticated: true }, { known: true }],
  ["none", {}, { isAuthenticated: false }, { known: false }],
  ["none, with an empty token", { GH_TOKEN: "" }, { isAuthenticated: false }, { known: false }],
  [
    "a token that GitHub did not confirm",
    { GH_TOKEN: "x" },
    { isAuthenticated: false },
    {
      known: undefined,
      note: "There is a token in GH_TOKEN, which is not confirmed yet. Send a message to see whether it works.",
    },
  ],
  ["an answer that says nothing", { GH_TOKEN: "x" }, {}, { known: undefined }],
  ["a model provider of one's own", { COPILOT_PROVIDER_BASE_URL: "http://x" }, {}, { known: true }],
])(
  "Copilot's own status decides whether anyone is signed in: %s",
  async (_, env, result, known) => {
    const run = async () => JSON.stringify({ jsonrpc: "2.0", id: 2, result });
    expect(await copilotSignedIn(run, env)).toEqual(known);
  },
);

test("a cost update cannot attribute token counts across a model change", () => {
  expect(tracker()(first, "one", "two")).toMatchObject({ input: 3, model: null, cost: null });
});

test("only complete, consistent, safe token snapshots count", () => {
  for (const key of Object.keys(first))
    for (const value of [undefined, null, -1, 0.5, "1", Number.MAX_SAFE_INTEGER + 1]) {
      expect(copilotUsage({ usage: { ...first, [key]: value } }, null)).toBeUndefined();
    }
  for (const usage of [
    null,
    { ...first, totalTokens: 1 },
    { ...first, thoughtTokens: 6 },
    { ...first, cachedReadTokens: 4 },
  ])
    expect(copilotUsage({ usage }, null)).toBeUndefined();
  const zero = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    thoughtTokens: 0,
    cachedReadTokens: 0,
    cachedWriteTokens: 0,
  };
  expect(tracker()(zero)).toMatchObject({ input: 0, reasoning: 0, cost: null });
  const max = Number.MAX_SAFE_INTEGER;
  expect(
    tracker()({ ...zero, outputTokens: max, totalTokens: max, thoughtTokens: max }, "auto"),
  ).toMatchObject({ model: null, reasoning: max, output: max });
  expect(tracker()(first, "a".repeat(100)).model).toBe("a".repeat(100));
  expect(tracker()(first, "a".repeat(101)).model).toBeNull();
});

test("missing baselines, regressions and duplicates never bill prior turns", () => {
  const run = tracker("id");
  expect(run(first).totalsOnly).toBe(true);
  expect(run(first).totalsOnly).toBe(true);
  expect(run({ ...second, thoughtTokens: 5 })).toMatchObject({
    input: 3,
    output: 5,
    cacheRead: 16816,
    cacheWrite: 44,
    reasoning: 5,
    cost: null,
  });
  expect(run(first).totalsOnly).toBe(true);
  for (const change of [
    { thoughtTokens: 6 },
    { cachedWriteTokens: 16864 },
    { cachedWriteTokens: 1 },
  ]) {
    const record = tracker();
    record(first);
    expect(record({ ...second, ...change }).totalsOnly).toBe(true);
  }
  const saved = tracker()(first).totals!;
  for (const fields of [
    { input: -1 },
    { cacheRead: 0.5 },
    { cacheWrite: Number.MAX_SAFE_INTEGER },
    { output: NaN },
    { reasoning: null },
    { reasoning: 6 },
  ]) {
    expect(
      tracker("id", { ...saved, models: [{ ...saved.models[0]!, ...fields }] })(second).totalsOnly,
    ).toBe(true);
  }
  expect(tracker()({ credits: 10, premiumRequests: 3 }).totalsOnly).toBe(true);
  const interrupted = tracker();
  interrupted(first);
  const gap = interrupted(undefined);
  expect(gap.totalsOnly).toBe(true);
  expect(tracker("id", gap.totals)(second).totalsOnly).toBe(true);
  expect(tracker("other", tracker()(first).totals)(second).totalsOnly).toBe(true);
});

test("matching turns survive load and replay with estimates only for a stable priced model", async () => {
  chooseStartScript("priced");
  const server = await begin("copilot-usage");
  let peer = await connect();
  const session = await startSession(peer, agent);
  const report = (by: "session" | "model") =>
    peer.client.call("usage.report", {
      by,
      agent,
      since: Date.now() - 86400000,
      until: Date.now() + 86400000,
    });
  expect(await turn(peer, session, "copilot-usage switch")).toBe("done");
  expect((await report("model")).rows).toMatchObject([
    {
      model: null,
      input: 3,
      output: 5,
      cacheRead: 0,
      cacheWrite: 16816,
      priced: "unpriced",
      unpricedTokens: 16824,
    },
  ]);
  await stop(server);
  await begin("copilot-usage");
  peer = await connect();
  for (const prompt of [
    "copilot-usage second",
    "copilot-usage second",
    "usage-cost 2",
    "usage",
    "copilot-event",
  ])
    expect(await turn(peer, session, prompt)).toBe("done");
  expect(await turn(peer, session, "limit-stop words")).toBe("error");
  expect((await report("session")).rows).toMatchObject([
    {
      session,
      turns: 2,
      input: 6,
      output: 10,
      cacheRead: 16816,
      cacheWrite: 16860,
      reportedCostMicros: 0,
    },
  ]);
  expect((await report("model")).rows).toContainEqual(
    expect.objectContaining({
      model: "gpt-5.6-sol",
      input: 3,
      output: 5,
      cacheRead: 16816,
      cacheWrite: 44,
      priced: "estimated",
      estimatedCostMicros: 7058,
    }),
  );
});

test("a cancelled Copilot turn and manual compaction each count only their own tokens", async () => {
  await begin("copilot-usage", { STAND_IN_USAGE: "1" });
  const peer = await connect();
  const session = await startSession(peer, agent);
  const report = async () =>
    (
      await peer.client.call("usage.report", {
        by: "session",
        agent,
        since: Date.now() - 86400000,
        until: Date.now() + 86400000,
      })
    ).totals;
  const from = peer.events.length;
  await peer.client.call("sessions.send", { session, text: "copilot-usage wait" });
  await waitForAgentItem(peer, session);
  await peer.client.call("sessions.stop", { session });
  await waitForState(peer, session, "stopped", from);
  expect(await report()).toMatchObject({
    turns: 1,
    input: 3,
    output: 5,
    cacheRead: 0,
    cacheWrite: 16816,
  });
  const next = peer.events.length;
  await peer.client.call("sessions.compact", { session });
  await waitForState(peer, session, "done", next);
  expect(await report()).toMatchObject({
    turns: 2,
    input: 6,
    output: 10,
    cacheRead: 16816,
    cacheWrite: 16860,
    reportedCostMicros: 0,
  });
});

const resetDate = "2027-02-01T00:00:00.000Z";
const finite = {
  isUnlimitedEntitlement: false,
  entitlementRequests: 1000,
  usedRequests: 125,
  remainingPercentage: 87.5,
  resetDate,
  hasQuota: true,
  tokenBasedBilling: true,
};
const unlimited = {
  ...finite,
  isUnlimitedEntitlement: true,
  entitlementRequests: 0,
  resetDate: undefined,
};
const result = {
  quotaSnapshots: {
    chat: unlimited,
    completions: unlimited,
    premium_interactions: finite,
    other: finite,
  },
};
const reads = () => join(home, "quota-reads");
function reply(options: object = {}) {
  writeFileSync(join(home, "quota"), JSON.stringify({ result, ...options }));
}
function cleaned() {
  const records = readFileSync(reads(), "utf8").trim().split("\n");
  for (const line of records) {
    const { folder, pid } = JSON.parse(line) as { folder: string; pid: number };
    expect(existsSync(folder)).toBe(false);
    expect(isRunning(pid)).toBe(false);
  }
  return records.length;
}
const adapter = (version = copilotStandInVersion) =>
  acpAdapter(copilot, { locate: () => acpStandIn({ version }) });
const read = (signal = new AbortController().signal) =>
  adapter().readLimits!({ clean: plainText, env: { HOME: home }, signal });

test.each([
  ["a non-finite entitlement", '"entitlementRequests":1e400,"remainingPercentage":40'],
  ["an overflowing usage ratio", '"entitlementRequests":1,"usedRequests":1e308'],
])("%s leaves the percentage unknown", async (_, fields) => {
  const limits = await copilotLimits(
    async () =>
      `{"result":{"quotaSnapshots":{"chat":{"isUnlimitedEntitlement":false,"hasQuota":true,${fields}}}}}`,
    new AbortController().signal,
  );
  expect(limits.windows).toMatchObject([{ id: "chat", percentUsed: null }]);
});

test("only verified quota kinds and units give windows", async () => {
  const mixed = await copilotLimits(
    async () =>
      JSON.stringify({
        result: {
          quotaSnapshots: {
            chat: { ...finite, tokenBasedBilling: false, remainingPercentage: 50 },
            completions: { ...unlimited, resetDate },
            premium_interactions: finite,
            unknown: finite,
          },
        },
      }),
    new AbortController().signal,
  );
  expect(mixed.windows).toMatchObject([
    { id: "chat", percentUsed: 50 },
    { id: "completions", percentUsed: null, resetsAt: Date.parse(resetDate) },
    { id: "premium_interactions", percentUsed: 12.5 },
  ]);
  const map = async (change: object) =>
    (
      await copilotLimits(
        async () =>
          JSON.stringify({ result: { quotaSnapshots: { chat: { ...finite, ...change } } } }),
        new AbortController().signal,
      )
    ).windows[0]!;
  for (const change of [
    { isUnlimitedEntitlement: true },
    { isUnlimitedEntitlement: undefined },
    { entitlementRequests: 0 },
    { entitlementRequests: -1 },
    { entitlementRequests: undefined },
    { hasQuota: false },
    { remainingPercentage: 101, usedRequests: -1 },
    { remainingPercentage: -1, usedRequests: null },
  ])
    expect(await map(change)).toMatchObject({ percentUsed: null, resetsAt: Date.parse(resetDate) });
  for (const remainingPercentage of [0, 100])
    expect((await map({ remainingPercentage })).percentUsed).toBe(100 - remainingPercentage);
  expect((await map({ remainingPercentage: undefined, usedRequests: 1250 })).percentUsed).toBe(125);
  for (const resetDate of [undefined, "invalid", "2027-02-31T00:00:00Z", "1969-12-31T23:59:59Z"])
    expect((await map({ resetDate })).resetsAt).toBeNull();
  expect((await map({ resetDate: "1970-01-01T00:00:00Z" })).resetsAt).toBe(0);
});

test("one isolated account read, no stop or reset capability, no private data", async () => {
  reply();
  const server = await begin("copilot-usage", { TMPDIR: home });
  const { client } = await connect();
  expect((await client.call("agents.list", {})).agents[0]?.capabilities).toMatchObject({
    limits: true,
    limitStop: false,
    spendReset: false,
  });
  expect((await refusal(client.call("usage.spendReset", { agent }))).code).toBe("unsupported");
  expect(existsSync(reads())).toBe(false);
  const readings = await Promise.all([
    client.call("usage.limits", {}),
    client.call("usage.limits", {}),
  ]);
  expect(readings[0]).toEqual(readings[1]);
  expect(readings[0].agents[0]).toMatchObject({
    state: "ok",
    limits: {
      plan: null,
      banked: null,
      windows: [
        {
          id: "premium_interactions",
          label: "Premium interactions",
          percentUsed: 12.5,
          resetsAt: Date.parse(resetDate),
          lengthMs: null,
          scope: null,
        },
      ],
    },
  });
  expect(standInSessions()).toEqual([]);
  expect(cleaned()).toBe(1);
  expect(server.stderr() + JSON.stringify(readings)).not.toMatch(
    /private-account|private-selection/u,
  );
  await stop(server);
  for (const entry of readdirSync(dataDir, { recursive: true, withFileTypes: true }))
    if (entry.isFile())
      expect(readFileSync(join(entry.parentPath, entry.name), "utf8")).not.toMatch(
        /private-account|private-selection/u,
      );
});

test("the exchange enforces version, stream bounds, EOF, status and abort", async () => {
  const failed = "Could not read the plan limits.";
  reply({ stdout: 262144, stderr: 65536 });
  await expect(
    adapter("1.0.124").readLimits!({
      clean: plainText,
      env: { HOME: home },
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow(failed);
  expect(existsSync(reads())).toBe(false);
  expect((await read()).windows).toHaveLength(1);
  for (const options of [{ stdout: 262145 }, { mode: "duplicate" }, { mode: "eof" }]) {
    reply(options);
    await expect(read()).rejects.toThrow(failed);
  }
  expect(cleaned()).toBe(4);
  reply({ mode: "hold" });
  const controller = new AbortController();
  const pending = expect(read(controller.signal)).rejects.toThrow(failed);
  await vi.waitFor(() => expect(readFileSync(reads(), "utf8").trim().split("\n")).toHaveLength(5), {
    timeout: 10000,
    interval: 1,
  });
  controller.abort();
  await pending;
  expect(cleaned()).toBe(5);
});

test("Copilot tiers use only recognized metered AI credit allowances", () => {
  const quota = {
    tokenBasedBilling: true,
    hasQuota: true,
    isUnlimitedEntitlement: false,
    entitlementRequests: 1500,
  };
  expect(
    [1500, 7000, 20000, 300].map((entitlementRequests) =>
      copilotPlan({ ...quota, entitlementRequests }),
    ),
  ).toEqual(["Pro", "Pro+", "Max", null]);
  expect(copilotPlan({ ...quota, tokenBasedBilling: false })).toBeNull();
});
