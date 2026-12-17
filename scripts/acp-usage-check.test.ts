import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { Interface } from "node:readline/promises";
import { afterAll, beforeAll, expect, test, vi } from "vite-plus/test";
import type { AgentLimits, Result } from "../packages/protocol/src/index.ts";
import { copilot as copilotHooks } from "../apps/server/src/copilot.ts";
import { antigravity } from "../apps/server/src/antigravity.ts";
import { prompts, runAcpCheck, type AcpLogged } from "./acp-check.ts";
import { judgeAcpUsage, freshAcpLimits } from "./acp-usage-check.ts";

const session = "test";
const agent = antigravity.id;
const hooks = { ...antigravity, reportsCost: true };
const entry = (
  message: AcpLogged["message"],
  direction: AcpLogged["direction"] = "from",
): AcpLogged => ({ session, direction, message });
const update = (amount: number, sessionId = "ref", currency = "USD") =>
  entry({
    method: "session/update",
    params: { sessionId, update: { sessionUpdate: "usage_update", cost: { amount, currency } } },
  });
const entries = [
  entry({ id: 1, method: "session/new" }, "to"),
  entry({
    id: 1,
    result: {
      sessionId: "ref",
      configOptions: [
        {
          id: "engine",
          type: "select",
          category: "model",
          currentValue: "one",
          options: [{ value: "one", name: "One" }],
        },
      ],
    },
  }),
  update(100),
  entry(
    {
      id: 2,
      method: "session/prompt",
      params: { sessionId: "ref", prompt: [{ type: "text", text: prompts.reply }] },
    },
    "to",
  ),
  update(0.000001),
  update(9, "child"),
  update(8, "ref", "EUR"),
  { ...update(4), session: "other" },
  update(0.0000025),
  update(0.0000025),
  update(0),
  entry({ id: 2, result: { stopReason: "end_turn", usage: { inputTokens: 6 } } }),
  update(8),
];
function report(by: "model" | "session", cost?: number): Result<"usage.report"> {
  const totals = {
    turns: cost === undefined ? 0 : 1,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reportedCostMicros: cost ?? 0,
    estimatedCostMicros: 0,
    unpricedTokens: 0,
    cacheHitRate: null,
    priced: "reported" as const,
  };
  return {
    rows:
      cost === undefined
        ? []
        : [
            {
              ...totals,
              agent,
              ...(by === "model" ? { model: "one" } : { session, title: "test" }),
            },
          ],
    totals,
    next: null,
    pricesAsOf: null,
    overridden: 0,
  };
}

test("judges a whole matching turn without trusting unrelated, late or unsupported fields", () => {
  const sessions = report("session", 3);
  const models = report("model", 3);
  expect(judgeAcpUsage(entries, hooks, session, sessions, models)).toBe(true);
  expect(judgeAcpUsage(entries, antigravity, session, report("session"), report("model"))).toBe(
    true,
  );
  expect(judgeAcpUsage(entries, antigravity, session, sessions, models)).toBe(false);
  expect(judgeAcpUsage(entries.slice(0, -2), hooks, session, sessions, models)).toBe(false);
  expect(judgeAcpUsage([...entries, ...entries], hooks, session, sessions, models)).toBe(false);
  expect(judgeAcpUsage(entries, hooks, session, report("session", 1), models)).toBe(false);
  expect(judgeAcpUsage(entries, hooks, session, sessions, report("model", 2))).toBe(false);
  expect(judgeAcpUsage(entries, hooks, session, sessions, { ...models, next: 1 })).toBe(false);
  Object.assign(models.rows[0], { model: "wrong" });
  expect(judgeAcpUsage(entries, hooks, session, sessions, models)).toBe(false);
});

function tokenCheck() {
  const sessions = report("session", 0);
  const models = report("model", 0);
  const log = [
    ...entries.slice(0, 4),
    entry({
      id: 2,
      result: {
        stopReason: "end_turn",
        usage: {
          inputTokens: 10,
          outputTokens: 2,
          totalTokens: 12,
          cachedReadTokens: 4,
          cachedWriteTokens: 3,
          thoughtTokens: 1,
        },
      },
    }),
  ];
  for (const value of [sessions, models]) {
    Object.assign(value.totals, {
      input: 3,
      output: 2,
      cacheRead: 4,
      cacheWrite: 3,
      priced: "unpriced",
      unpricedTokens: 12,
    });
    Object.assign(value.rows[0]!, value.totals, { agent: "copilot" });
  }
  const matches = (entries: typeof log) =>
    judgeAcpUsage(entries, copilotHooks, session, sessions, models);
  return { log, matches, sessions, models };
}

test("the token check uses the last matching selection before the prompt and leaves a mid-turn change unattributed", () => {
  const { log, matches, models } = tokenCheck();
  const select = (model: string, sessionId = "ref") =>
    entry({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "config_option_update",
          configOptions: [
            {
              id: "engine",
              type: "select",
              category: "model",
              currentValue: model,
              options: [{ value: model, name: model }],
            },
          ],
        },
      },
    });
  log.splice(3, 0, select("three"), select("two"), select("child", "another"));
  expect(matches(log)).toBe(false);
  Object.assign(models.rows[0]!, { model: "two" });
  expect(matches(log)).toBe(true);
  log.splice(-1, 0, select("one"));
  expect(matches(log)).toBe(false);
  Object.assign(models.rows[0]!, { model: null });
  expect(matches(log)).toBe(true);
});

test("a permission request sharing the opening id cannot replace the opening reply", () => {
  const { log, matches } = tokenCheck();
  log.splice(
    1,
    0,
    entry({ id: 1, method: "session/request_permission", params: { sessionId: "ref" } }),
  );
  expect(matches(log)).toBe(true);
});

test("the token check requires one matching result and reconciles both reports", () => {
  const { log, matches, sessions, models } = tokenCheck();
  expect(matches(log)).toBe(true);
  expect(matches(entries)).toBe(false);
  expect(matches([...log, log.at(-1)!])).toBe(false);
  for (const change of [
    { agent: "other" },
    { model: "wrong" },
    { input: 10 },
    { cacheRead: 0 },
    { turns: 2 },
    { unpricedTokens: 1 },
    { priced: "reported" },
  ]) {
    const original = models.rows[0]!;
    models.rows[0] = { ...original, ...change } as typeof original;
    expect(matches(log)).toBe(false);
    models.rows[0] = original;
  }
  sessions.totals.input = 10;
  expect(matches(log)).toBe(false);
});

test("a fresh limit check needs an isolated read and a usable window", () => {
  const limits = {
    plan: null,
    banked: null,
    windows: [{ id: "a", label: "A", percentUsed: 1, resetsAt: null, lengthMs: null, scope: null }],
  };
  const reading: AgentLimits = {
    agent,
    state: "ok",
    message: null,
    readAt: 1,
    limits,
    spendReset: false,
  };
  expect(freshAcpLimits(reading, 1, 1, true)).toBe(true);
  expect(freshAcpLimits(reading, 1, 1, false)).toBe(false);
  for (const change of [
    { state: "failed" as const },
    { readAt: 0 },
    { readAt: 3 },
    { limits: { ...limits, windows: [] } },
    { spendReset: true },
  ]) {
    expect(freshAcpLimits({ ...reading, ...change }, 1, 2, true)).toBe(false);
  }
});

test("the usage selection is separate from approvals and other agents", async () => {
  for (const options of [
    { agent: "unknown" },
    {
      approvals: true,
      answer: async () => {
        throw new Error("unexpected approval");
      },
    },
  ]) {
    expect(await runAcpCheck({ ...options, usage: true, out: () => {} })).toBe(1);
  }
});

const shownByRun = new AsyncLocalStorage<string[]>();

beforeAll(() => {
  vi.spyOn(Interface.prototype, "question").mockImplementation(async (text) => {
    shownByRun.getStore()?.push(text);
    return text.includes("Enter a choice number") ? "1" : "yes";
  });
});

afterAll(() => vi.restoreAllMocks());

test.concurrent.for([agent, "copilot", "refused"])(
  "the %s usage check keeps terminal prompts and summaries bounded and private",
  { timeout: 30000 },
  async (chosen, { expect }) => {
    const copilot = chosen !== agent;
    const shown: string[] = [];
    const home = await mkdtemp(join(tmpdir(), "quota-"));
    try {
      const shell = join(home, "shell");
      const standIn = fileURLToPath(new URL("../apps/server/src/acp-stand-in.ts", import.meta.url));
      await symlink("/usr/bin/env", join(home, "env"));
      await writeFile(shell, '#!/bin/sh\nexec /bin/sh -c "$3"\n', { mode: 0o700 });
      await writeFile(
        join(home, copilot ? "copilot" : "agy"),
        `#!/bin/sh
${copilot ? "" : `if [ "$*" = "usage --json" ]; then echo '{"status":"SUCCESS","command":{"data":{"groups":[{"name":"Gemini","buckets":[{"window":"5h","remaining_fraction":0.4}]}]}}}'; exit 0; fi`}
${chosen === "refused" ? 'if [ "$1" = "--acp" ]; then printf no-on > stand-in-script; fi' : ""}
exec "${process.execPath}" --disable-sigusr1 "${standIn}" ${copilot ? "1.0.125 0 resume,close,check" : "1.5.29 0 resume,close"} "$@"
`,
        { mode: 0o700 },
      );
      if (copilot)
        await writeFile(
          join(home, "quota"),
          JSON.stringify({
            result: {
              quotaSnapshots: {
                chat: {
                  hasQuota: true,
                  isUnlimitedEntitlement: false,
                  entitlementRequests: 10,
                  usedRequests: 1,
                },
              },
            },
          }),
        );
      const lines: string[] = [];
      const code = await shownByRun.run(shown, () =>
        runAcpCheck({
          agent: copilot ? "copilot" : agent,
          usage: true,
          root: home,
          env: {
            HOME: home,
            PATH: home,
            SHELL: shell,
            TMPDIR: home,
            STAND_IN_USAGE: "1",
            ...(copilot && { CHECK_MODEL: "one" }),
          },
          out: (line) => lines.push(line),
        }),
      );
      expect(code, lines.join("\n")).toBe(0);
      if (chosen === "refused") {
        expect(lines.join("\n")).toContain(
          "refused at opening: asked for full-access, reported off. GitHub Copilot CLI does not offer this mode now.",
        );
        expect(lines.join("\n")).not.toMatch(/FAIL|Session 1 model/);
        expect(lines.filter((line) => line.startsWith("unverified  "))).toHaveLength(2);
        return;
      }
      if (copilot) expect(lines).toContain("Session 1 model: one");
      expect(lines.join("\n")).toContain("pass  Session and model reports");
      if (copilot) expect(lines[0]).toBe("CHECK_MODEL one");
      expect(shown).toHaveLength(copilot ? 2 : 1);
      expect(shown[0]).toContain("Did the plan read leave conversations unchanged");
      const texts = [...shown, ...lines];
      expect(texts.every((text) => text.length <= 600)).toBe(true);
      expect(
        texts.some(
          (text) =>
            /stand-in|@|jsonrpc|private-account|private-selection|account.authChanged|made-up-login|private-option/u.test(
              text,
            ) || text.includes(home),
        ),
      ).toBe(false);
      if (copilot) expect(shown[1]).toMatch(/trust/iu);
      expect(await readdir(join(home, ".acp-stand-in"))).toHaveLength(1);
      expect((await readdir(home)).some((name) => name.startsWith("ws-acp-"))).toBe(false);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

test("the usage check compares all 33 models through 32 folded rows", () => {
  const log = entries.slice(0, 4);
  const models = report("model", 33);
  models.rows = [];
  for (let i = 1; i <= 33; i++) {
    const model = i === 1 ? "one" : String(i);
    if (i > 1)
      log.push(
        entry({
          method: "session/update",
          params: {
            sessionId: "ref",
            update: {
              sessionUpdate: "config_option_update",
              configOptions: [
                {
                  id: "engine",
                  type: "select",
                  category: "model",
                  currentValue: model,
                  options: [{ value: model, name: model }],
                },
              ],
            },
          },
        }),
      );
    log.push(
      entry({
        method: "session/update",
        params: {
          sessionId: "ref",
          update: { sessionUpdate: "usage_update", cost: { usd: i / 1e6 } },
        },
      }),
    );
    if (i <= 32)
      models.rows.push({
        ...models.totals,
        agent,
        model: i === 32 ? null : model,
        reportedCostMicros: i === 32 ? 2 : 1,
      });
  }
  log.push(entries.at(-2)!);
  expect(judgeAcpUsage(log, hooks, session, report("session", 33), models)).toBe(true);
  models.rows[31].reportedCostMicros = 1;
  expect(judgeAcpUsage(log, hooks, session, report("session", 33), models)).toBe(false);
});

test("prompt token checks require matching counts, attribution and totals without reported cost", () => {
  const tokenHooks = {
    ...antigravity,
    promptTokens: (result: unknown, id: string) =>
      id === "ref" && result === entries.at(-2)!.message.result
        ? { model: "one", input: 10, output: 2, cacheRead: 3, cacheWrite: 0, reasoning: 1 }
        : undefined,
  };
  const sessions = report("session", 0);
  const models = report("model", 0);
  const rows = [sessions.totals, models.totals, sessions.rows[0], models.rows[0]];
  for (const row of rows)
    Object.assign(row, { input: 10, output: 2, cacheRead: 3, priced: "estimated" });
  const judge = (log = entries) => judgeAcpUsage(log, tokenHooks, session, sessions, models);
  expect(judge()).toBe(true);
  const wrong = entry({ id: 2, result: { stopReason: "end_turn" } });
  expect(judge([...entries.slice(0, -2), wrong, ...entries.slice(-2)])).toBe(false);
  expect(judge([wrong, ...entries, wrong])).toBe(true);
  for (const row of rows) {
    const original = { ...row };
    Object.assign(row, { input: 11 });
    expect(judge()).toBe(false);
    Object.assign(row, original);
  }
  for (const change of [{ cacheWrite: 1 }, { reportedCostMicros: 1 }, { priced: "reported" }]) {
    const original = { ...models.rows[0] };
    Object.assign(models.rows[0], change);
    expect(judge()).toBe(false);
    Object.assign(models.rows[0], original);
  }
  Object.assign(models.rows[0], { model: "other" });
  expect(judge()).toBe(false);
  Object.assign(models.rows[0], { model: "one" });
  Object.assign(sessions.rows[0], { session: "other" });
  expect(judge()).toBe(false);
});
