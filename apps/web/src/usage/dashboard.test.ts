import type { Report } from "./report";
import { expect, test } from "vite-plus/test";
import {
  agentColor,
  planName,
  agentShares,
  providers,
  accounts,
  limitRefreshDelay,
  range,
  windowName,
  type Reading,
} from "./dashboard";
function read(machine: string, key?: string, at = 5, agent = "codex"): Reading {
  return {
    machine,
    name: machine,
    entry: {
      agent,
      state: "ok",
      message: null,
      spendReset: false,
      readAt: at,
      limits: { ...(key && { account: { key } }), plan: "Plus", banked: 1, windows: [] },
    },
  };
}
test("an account on two machines has one balance and the newest successful reading", () => {
  const failed = read("third", "a", 10);
  failed.entry.state = "failed";
  const result = accounts([read("local", "a"), read("remote", "a", 8), failed]);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({
    names: ["local", "remote", "third"],
    at: 8,
    limits: { banked: 1 },
  });
});
test("a shared plan name or an unknown identity never joins accounts", () => {
  expect(
    accounts([
      read("a"),
      read("b"),
      read("c", "a"),
      read("d", "b"),
      read("e", "a", 5, "claudecode"),
    ]),
  ).toHaveLength(5);
});
test("history ranges include today and the short range covers a rolling day", () => {
  const now = Date.now();
  expect(range(1, now).buckets).toHaveLength(24);
  expect(range(1, now).until - range(1, now).since).toBe(86400000);
  expect(range(90, now).buckets).toHaveLength(90);
  expect(new Date(range(90, now).buckets[89]!).getDate()).toBe(new Date(now).getDate());
});
test("weekly scopes are distinct", () => {
  const row = {
    lengthMs: 604800000,
    label: "Weekly",
    id: "week",
    resetsAt: null,
    percentUsed: 10,
    scope: null,
  };
  expect(windowName("claudecode", row)).toBe("Weekly · All models");
  expect(windowName("claudecode", { ...row, scope: "Fable" })).toBe("Weekly · Fable");
});

test("agent colors stay distinct and token shares combine machines regardless of ordering", () => {
  expect(new Set([...providers.keys()].map(agentColor)).size).toBe(providers.size);
  expect(agentColor("claudecode")).toBe("var(--usage-claudecode)");
  expect(agentColor("custom")).toBe("var(--text-muted)");
  const a = {
    trend: [
      {
        agent: "codex",
        values: [
          [10, 99],
          [5, 0],
        ],
      },
      {
        agent: "claudecode",
        values: [
          [5, 0],
          [0, 0],
        ],
      },
    ],
  } satisfies Pick<Report, "trend">;
  const b = {
    trend: [
      {
        agent: "claudecode",
        values: [
          [10, 5],
          [0, 0],
        ],
      },
    ],
  } satisfies Pick<Report, "trend">;
  expect(agentShares([a, b])).toEqual([
    { id: "claudecode", percent: 50 },
    { id: "codex", percent: 50 },
  ]);
  expect(agentShares([a, b])).toEqual(agentShares([b, a]));
  expect(agentShares([b])).toEqual([{ id: "claudecode", percent: 100 }]);
  expect(agentShares([a, {}])).toEqual([]);
});

test("plan windows keep model groups together and show shorter limits first", () => {
  const reading = read("local", "a", 5, "antigravity");
  const window = (scope: string, label: string, lengthMs: number | null) => ({
    id: scope + label,
    scope,
    label,
    lengthMs,
    resetsAt: null,
    percentUsed: 10,
  });
  const windows = [
    window("Gemini", "Weekly", 604800000),
    window("Claude & GPT", "Monthly", null),
    window("Gemini", "5h", 18000000),
    window("Claude & GPT", "Weekly", 604800000),
    window("Gemini", "Monthly", null),
  ];
  reading.entry.limits!.windows = windows;
  const [plan] = accounts([reading]);
  expect(plan!.limits.windows.map((w) => windowName(plan!.agent, w))).toEqual([
    "Gemini · 5h",
    "Gemini · Weekly",
    "Gemini · Monthly",
    "Claude & GPT · Weekly",
    "Claude & GPT · Monthly",
  ]);
  expect(windows[0]!.label).toBe("Weekly");
});

test("plan refresh follows the next reset and ignores unavailable and already refreshed windows", () => {
  const plan = read("local", "a", 5000, "antigravity");
  plan.entry.limits!.windows = [null, 4000, 70000, 25000].map((resetsAt, i) => ({
    id: String(i),
    scope: "Gemini",
    lengthMs: null,
    label: "Quota",
    percentUsed: 0,
    resetsAt,
  }));
  expect(limitRefreshDelay([plan], 10000)).toBe(16000);
  plan.entry.readAt = 80000;
  expect(limitRefreshDelay([plan], 81000)).toBe(300000);
  plan.entry.state = "waiting";
  expect(limitRefreshDelay([plan], 81000)).toBe(10000);
});

test("Codex Pro tiers remain distinct without renaming other subscriptions", () => {
  expect(["prolite", "pro", "promax", "plus"].map((p) => planName("codex", p))).toEqual([
    "Pro 100",
    "Pro 200",
    "Pro 500",
    "plus",
  ]);
  expect(planName("copilot", "Pro")).toBe("Pro");
});

test("an explicit live zero supersedes a saved reset count across machines", () => {
  const saved = read("desktop", "a", 20, "claudecode");
  Object.assign(saved.entry.limits!, {
    banked: null,
    creditsRecordedAt: 10,
    credits: [{ kind: "weekly", count: 1, expiresAt: 30 }],
  });
  const live = read("remote", "a", 18, "claudecode");
  Object.assign(live.entry.limits!, {
    banked: 0,
    windows: [
      {
        id: "week",
        label: "Weekly",
        scope: null,
        lengthMs: 604800000,
        percentUsed: 30,
        resetsAt: null,
      },
    ],
  });
  for (const readings of [
    [saved, live],
    [live, saved],
  ])
    expect(accounts(readings)[0]?.limits.banked).toBe(0);
});
