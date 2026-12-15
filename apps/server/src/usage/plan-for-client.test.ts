import { expect, test } from "vite-plus/test";
import { planForClient } from "./plan-for-client.ts";

test("clients receive only reported credits and older clients can still read Fable plans", () => {
  const key = "a".repeat(64);
  const limits = { account: { key }, plan: "Ultra", banked: null, windows: [] };
  const entry = {
    agent: "claudecode",
    limits,
    spendReset: false,
    state: "ok" as const,
    readAt: 20,
    message: null,
  };
  expect(planForClient(entry, true)).toBe(entry);
  const live = {
    ...entry,
    limits: {
      ...limits,
      banked: 3,
      credits: [
        { kind: "weekly" as const, count: 1, expiresAt: 30 },
        { kind: "fable" as const, count: 2, expiresAt: 50 },
      ],
    },
  };
  expect(planForClient(live).limits).toEqual({ ...limits, banked: 3 });
  expect(planForClient(live, true).limits?.credits).toEqual(live.limits.credits);
});
