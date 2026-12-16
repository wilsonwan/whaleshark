import { maxPlanStepLength, maxPlanSteps } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { acpPlan, boundedPlan, codexPlan, todoWritePlan } from "./plan.ts";

test("a long plan keeps its first steps, each cut to fit", () => {
  const steps = Array.from({ length: maxPlanSteps + 5 }, (_, index) => ({
    text: `${index} ${"x".repeat(maxPlanStepLength)}`,
    state: "todo" as const,
  }));
  const bounded = boundedPlan(steps);
  expect(bounded).toHaveLength(maxPlanSteps);
  expect(bounded[0]!.text.startsWith("0 ")).toBe(true);
  expect(bounded[0]!.text.length).toBeLessThanOrEqual(maxPlanStepLength);
});

test("control characters become spaces and empty steps are left out", () => {
  expect(
    acpPlan({
      entries: [
        { content: "Read\nthe\tcode", status: "pending" },
        { content: " \n", status: "pending" },
      ],
    }),
  ).toEqual({ type: "plan", steps: [{ text: "Read the code", state: "todo" }] });
});

test("what cannot be read gives nothing", () => {
  expect(acpPlan({ entries: "no" })).toBeNull();
  expect(codexPlan({ plan: [{ step: 1, status: "pending" }] })).toBeNull();
  expect(todoWritePlan({ todos: [{ content: "x", status: "cancelled" }] })).toBeNull();
  expect(todoWritePlan(null)).toBeNull();
});
