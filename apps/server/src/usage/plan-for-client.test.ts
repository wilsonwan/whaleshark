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
  expect(planForClient(entry, { includeScopedCredits: true })).toEqual(entry);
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
  expect(planForClient(live, { includeScopedCredits: true }).limits?.credits).toEqual(
    live.limits.credits,
  );
});

const empty = {
  agent: "codex",
  limits: null,
  spendReset: false,
  state: "missing" as const,
  readAt: null,
  message: null,
};

test("a client that cannot ask says why the limits of an agent without an answer are not there", () => {
  const open = { ...empty, choice: "open" as const };
  const refused = { ...empty, choice: "no" as const };
  expect(planForClient(open, { takesChoice: true })).toEqual(open);
  expect(planForClient(refused, { takesChoice: true })).toEqual(refused);
  expect(planForClient(open)).toEqual({
    ...empty,
    state: "failed",
    message: expect.stringMatching(/^Update this app\. .*Usage/),
  });
  expect(planForClient(refused)).toEqual(empty);
  const limits = { plan: null, banked: null, windows: [] };
  expect(planForClient({ ...open, state: "ok", limits })).toEqual({
    ...empty,
    state: "ok",
    limits,
  });
});
