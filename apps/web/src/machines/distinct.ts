import type { MachineSummary } from "./interface";

function address({ kind, host, user, port }: MachineSummary): string {
  if (kind === "local") return "this computer";
  return `${user ? `${user}@` : ""}${host}${port === undefined ? "" : `:${port}`}`;
}

/** Adds the address after each name that more than one connection has. */
export function withDistinctNames(machines: MachineSummary[]): MachineSummary[] {
  const counts = new Map<string, number>();
  for (const { name } of machines)
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  return machines.map((machine) =>
    counts.get(machine.name.toLowerCase())! > 1
      ? { ...machine, name: `${machine.name} (${address(machine)})` }
      : machine,
  );
}
