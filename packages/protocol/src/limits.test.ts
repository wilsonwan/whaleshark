import { expect, test } from "vite-plus/test";
import { maxFrameLength } from "./frame.ts";
import { encodeMessage } from "./messages.ts";
import {
  agentLimitsSchema,
  limitsSchema,
  limitWindowSchema,
  usageLimitsResultSchema,
} from "./limits.ts";
import { settingsUpdateParamsSchema } from "./settings.ts";
import { itemContentSchema } from "./timeline.ts";
import { methods } from "./methods.ts";

const max = Number.MAX_SAFE_INTEGER;
const text = "🦈".repeat(100);
const window = {
  id: "a".repeat(64),
  label: text,
  scope: text,
  percentUsed: 99.9,
  resetsAt: max,
  lengthMs: 400 * 86400000,
};
const limits = { windows: [window], plan: text, banked: 1000 };

test("window bounds include both endpoints and text counts code points", () => {
  expect(limitWindowSchema.parse(window)).toEqual(window);
  expect(
    limitWindowSchema.parse({
      id: "a",
      label: "a",
      scope: "a",
      percentUsed: 0,
      resetsAt: 0,
      lengthMs: 60000,
    }),
  ).toBeDefined();
  expect(limitWindowSchema.parse({ ...window, percentUsed: 100 })).toBeDefined();
  for (const fields of [
    { id: "" },
    { id: "ä" },
    { id: window.id + "a" },
    { label: "" },
    { label: text + "a" },
    { scope: "" },
    { scope: text + "a" },
    { percentUsed: -0.1 },
    { percentUsed: 1.01 },
    { percentUsed: 101 },
    { resetsAt: -1 },
    { resetsAt: max + 1 },
    { resetsAt: 1.1 },
    { lengthMs: 59999 },
    { lengthMs: window.lengthMs + 1 },
  ])
    expect(limitWindowSchema.safeParse({ ...window, ...fields }).success).toBe(false);
  expect(limitsSchema.parse(limits)).toEqual(limits);
  expect(limitsSchema.parse({ ...limits, banked: 0 })).toBeDefined();
  for (const fields of [
    { banked: 1001 },
    { banked: -1 },
    { banked: 0.1 },
    { plan: "" },
    { plan: text + "a" },
    { windows: Array(17).fill(window) },
  ])
    expect(limitsSchema.safeParse({ ...limits, ...fields }).success).toBe(false);
});

test("the largest escaped reading and its diagnostics fit inside a single frame", () => {
  const escaped = "\u0001".repeat(100);
  const entry = {
    agent: "x".repeat(64),
    state: "failed",
    readAt: max,
    message: escaped.repeat(4),
    spendReset: false,
    limits: {
      ...limits,
      plan: escaped,
      windows: Array(16).fill({ ...window, id: '"'.repeat(64), label: escaped, scope: escaped }),
    },
  };
  const result = usageLimitsResultSchema.parse({ agents: Array(64).fill(entry) });
  expect(encodeMessage({ type: "reply", id: max, result }).length).toBeLessThan(
    Math.min(maxFrameLength, 4 * 1024 * 1024),
  );
  expect(usageLimitsResultSchema.safeParse({ agents: Array(65).fill(entry) }).success).toBe(false);
  expect(agentLimitsSchema.safeParse({ ...entry, message: entry.message + "!" }).success).toBe(
    false,
  );
});

test("only the server marks a message automatic and only a failure can have a limit", () => {
  const message = { session: "s", text: "Continue", automatic: "limit-reset" };
  expect(methods["sessions.send"].params.safeParse(message).data?.text).toBe("Continue");
  expect(methods["sessions.send"].params.parse(message)).not.toHaveProperty("automatic");
  expect(
    itemContentSchema.safeParse({ kind: "turn-end", outcome: "stopped", limit: { resetsAt: null } })
      .success,
  ).toBe(false);
  for (const key of ["continueAfterLimit", "snoozeUntilLimit"]) {
    expect(settingsUpdateParamsSchema.parse({ [key]: false })).toEqual({ [key]: false });
    expect(settingsUpdateParamsSchema.safeParse({ [key]: 1 }).success).toBe(false);
  }
});

test("an entry says when nobody answered or the answer is no", () => {
  const entry = {
    agent: "codex",
    limits: null,
    spendReset: false,
    state: "missing",
    readAt: null,
    message: null,
  };
  for (const choice of ["open", "no"])
    expect(agentLimitsSchema.parse({ ...entry, choice })).toEqual({ ...entry, choice });
  expect(agentLimitsSchema.parse(entry)).toEqual(entry);
  expect(agentLimitsSchema.safeParse({ ...entry, choice: "yes" }).success).toBe(false);
});
