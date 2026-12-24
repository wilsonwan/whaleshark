import type { SourceMachine } from "./data";

/** The connection that counts where only one can: the chosen one, else the local one, else the first. */
export function defaultMachine(
  chosen: string | null | undefined,
  machines: readonly Pick<SourceMachine, "id">[] = [],
): string {
  if (chosen) return chosen;
  return machines.some(({ id }) => id === "local") ? "local" : (machines[0]?.id ?? "local");
}
