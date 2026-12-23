import { expect, test } from "vite-plus/test";
import { countBehind, openingStep, positionAfter, stepIds, type StepId } from "./steps";

const withoutComputer = stepIds.filter((step) => step !== "computer");
const allBut =
  (...lacking: StepId[]) =>
  (step: StepId) =>
    !lacking.includes(step);

test("it opens at the first step that is not behind the person", () => {
  expect(openingStep(stepIds, "computer", allBut())).toBe("computer");
  expect(openingStep(withoutComputer, "computer", allBut())).toBe("agents");
  expect(openingStep(withoutComputer, "look", allBut())).toBe("look");
});

test("a step whose need is gone opens again, also after all of them were done", () => {
  expect(openingStep(stepIds, "look", allBut("agents"))).toBe("agents");
  expect(openingStep(stepIds, "finished", allBut("computer"))).toBe("computer");
  expect(openingStep(stepIds, "finished", allBut())).toBe("computer");
});

test("the position moves on one step at a time and never goes back", () => {
  expect(positionAfter("computer", "computer")).toBe("agents");
  expect(positionAfter("agents", "github")).toBe("github");
  expect(positionAfter("project", "project")).toBe("finished");
  expect(positionAfter("agents", "finished")).toBe("finished");
});

test("only the steps that show are counted", () => {
  expect(countBehind(stepIds, "look")).toBe(3);
  expect(countBehind(withoutComputer, "look")).toBe(2);
  expect(countBehind(withoutComputer, "finished")).toBe(6);
});
