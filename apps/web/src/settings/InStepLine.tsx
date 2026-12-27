import { useInStep, type InStep } from "../saved-settings";
import { agoText, useMinuteClock } from "../sessions";

function inStepText(inStep: InStep, now: number): string {
  switch (inStep.state) {
    case "in-step":
      return "Settings are the same here and there";
    case "exchanging":
      return "Settings are being compared…";
    case "off":
      return "Settings are not shared, as chosen in General";
    case "old-server":
      return "Settings are not shared, because the server there is too old";
    case "clock":
      return "Settings are not all shared, because the clocks here and there are more than a day apart. Set the right time on both, then connect again.";
    case "hub-change":
      return inStep.message + " Choose which devices to keep in Connections.";
    case "refused":
      return `The server there has no room for ${inStep.settings} of your settings`;
    case "failed":
      return `The server there did not take the settings. The app tries again.${lastText(inStep.last, now)}`;
    case "not-connected":
      return inStep.last === undefined
        ? "Settings are shared once it is connected"
        : `Settings were last the same ${agoText(inStep.last, now)}`;
  }
}

const lastText = (last: number | undefined, now: number) =>
  last === undefined ? "" : ` They were last the same ${agoText(last, now)}.`;

/** When the settings here and on a computer were last the same, or why they are not. */
export function InStepText({ computer }: { computer: string }) {
  return inStepText(useInStep(computer), useMinuteClock());
}

/** Why the settings on a computer are not shared, when the person can do something about it. */
export function InStepProblem({ computer }: { computer: string }) {
  const inStep = useInStep(computer);
  const now = useMinuteClock();
  if (inStep.state !== "old-server" && inStep.state !== "clock") return null;
  return <p className="text-small text-muted wrap-anywhere">{inStepText(inStep, now)}</p>;
}
