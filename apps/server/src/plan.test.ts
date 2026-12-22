import { maxPlanStepLength, maxPlanSteps } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { acpPlan, boundedPlan, codexPlan, todoWritePlan } from "./plan.ts";

const same = (text: string) => text;

test("a long plan keeps its first steps, each cut to fit", () => {
  const steps = Array.from({ length: maxPlanSteps + 5 }, (_, index) => ({
    text: `${index} ${"x".repeat(maxPlanStepLength)}`,
    state: "todo" as const,
  }));
  const bounded = boundedPlan(steps, same);
  expect(bounded).toHaveLength(maxPlanSteps);
  expect(bounded[0]!.text.startsWith("0 ")).toBe(true);
  expect(bounded[0]!.text.length).toBeLessThanOrEqual(maxPlanStepLength);
});

test("each step is cleaned whole, before it is put on one line and cut", () => {
  const long = "x".repeat(maxPlanStepLength);
  const seen: string[] = [];
  const bounded = boundedPlan([{ text: `a\nb ${long}`, state: "todo" }], (text) => {
    seen.push(text);
    return text.replace("a\nb", "[secret]");
  });
  expect(seen).toEqual([`a\nb ${long}`]);
  expect(bounded[0]!.text.startsWith("[secret] xxx")).toBe(true);
  expect(Array.from(bounded[0]!.text)).toHaveLength(maxPlanStepLength);
});

test("empty steps are left out, and control characters become spaces", () => {
  const event = acpPlan({
    entries: [
      { content: " Read\nthe\tcode", status: "pending" },
      { content: " \n", status: "pending" },
    ],
  });
  if (event?.type !== "plan") throw new Error("Expected a plan");
  expect(boundedPlan(event.steps, same)).toEqual([{ text: "Read the code", state: "todo" }]);
});

test("what cannot be read gives nothing", () => {
  expect(acpPlan({ entries: "no" })).toBeNull();
  expect(codexPlan({ plan: [{ step: 1, status: "pending" }] })).toBeNull();
  expect(todoWritePlan({ todos: [{ content: "x", status: "blocked" }] })).toBeNull();
  expect(todoWritePlan(null)).toBeNull();
});
