import { savedSettings } from "@whaleshark/protocol";

/** Every step, in order. */
export const stepIds = savedSettings["gettingStarted.step"].values.filter(
  (value) => value !== "finished",
);
export type StepId = (typeof stepIds)[number];

/** The first step that is not behind the person, or that all of them are. */
export type Position = StepId | "finished";

export const stepNames: Record<StepId, string> = {
  computer: "Computer",
  agents: "Agents",
  permissions: "Permissions",
  look: "Look",
  github: "GitHub",
  notifications: "Notifications",
  project: "Project",
};

/** How many of the steps shown are behind the person. */
export function countBehind(steps: readonly StepId[], position: Position): number {
  if (position === "finished") return steps.length;
  const reached = stepIds.indexOf(position);
  return steps.filter((step) => stepIds.indexOf(step) < reached).length;
}

/**
 * The step to open at: the first that is not behind the person, or whose need is no longer met.
 * The first of all when there is none.
 */
export function openingStep(
  steps: readonly StepId[],
  position: Position,
  met: (step: StepId) => boolean,
): StepId {
  const behind = countBehind(steps, position);
  return steps.find((step, index) => index >= behind || !met(step)) ?? steps[0]!;
}

/** The position after `step` is done. It never goes back. */
export function positionAfter(step: StepId, position: Position): Position {
  if (position === "finished") return position;
  const next = stepIds.indexOf(step) + 1;
  if (next <= stepIds.indexOf(position)) return position;
  return stepIds[next] ?? "finished";
}
