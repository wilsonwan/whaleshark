import { turnParts, type PartTimes, type TurnPart } from "@whaleshark/protocol";

export const partNames: Record<TurnPart, string> = {
  agent: "The agent itself",
  tests: "Tests",
  tools: "Other tools",
  first: "Until the first word",
  person: "Waited for you",
};

export const partColour = (part: TurnPart) => `var(--time-${part})`;

export const totalOf = (parts: PartTimes) =>
  turnParts.reduce((sum, part) => sum + (parts[part] ?? 0), 0);

export function addParts(all: readonly PartTimes[]): PartTimes {
  const sum: PartTimes = {};
  for (const parts of all)
    for (const part of turnParts) if (parts[part]) sum[part] = (sum[part] ?? 0) + parts[part];
  return sum;
}
