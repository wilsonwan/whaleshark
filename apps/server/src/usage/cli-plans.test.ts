import { expect, test } from "vite-plus/test";
import { antigravityPlan, grokPlan } from "./cli-plans.ts";

test("Antigravity keeps each window in each group", async () => {
  const groups = ["Gemini Models", "Claude and GPT models"].map((name) => ({
    name,
    buckets: ["5h", "weekly"].map((window) => ({
      window,
      remaining_fraction: 0.25,
      reset_time: "2026-12-31T12:00:00Z",
    })),
  }));
  const plan = await antigravityPlan(async (args) =>
    args[0] === "login"
      ? "Signed in as me@example.org (Google OAuth)."
      : JSON.stringify({ status: "SUCCESS", command: { data: { groups } } }),
  );
  expect(plan.windows.map((w) => [w.scope, w.label, w.percentUsed])).toEqual([
    ["Gemini", "5h", 75],
    ["Gemini", "Weekly", 75],
    ["Claude & GPT", "5h", 75],
    ["Claude & GPT", "Weekly", 75],
  ]);
  expect(plan.account?.label).toBe("me@example.org");
});
test("Grok preserves weekly usage when identity is unavailable", async () => {
  const plan = await grokPlan(async (args) =>
    args[0] === "usage" ? JSON.stringify({ usedPercent: 21, period: "weekly" }) : "{}",
  );
  expect(plan.windows[0]).toMatchObject({ label: "Weekly credits", percentUsed: 21 });
  expect(plan.account).toBeUndefined();
});
