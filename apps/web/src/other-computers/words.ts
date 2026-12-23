import type { ProblemAt } from "./asking";

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** The names in one phrase, as "Kiln, Lathe, and Press". */
export const namesText = (names: readonly string[]) => list.format(names);

export function problemText({ name, problem, message }: ProblemAt): string {
  switch (problem) {
    case "unreachable":
      return `${name} could not be reached. ${message ?? "Check that it is on and that this device is in a network that reaches it."}`;
    case "other-key":
      return `Another computer than ${name} answered, or ${name} was set up anew. Whaleshark does not connect to it.`;
    case "not-connected":
      return `The device that answered is not connected to ${name}. Ask again for it.`;
    case "not-let-in":
      return `${name} did not let this device in.`;
  }
}
