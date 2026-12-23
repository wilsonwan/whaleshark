import type { MachineSummary } from "./interface";

/** Where a saved connection leads, as `user@host:port`, with only the parts that were typed. */
export function sshAddress({
  host,
  user,
  port,
}: Pick<MachineSummary, "host" | "user" | "port">): string {
  return `${user ? `${user}@` : ""}${host}${port === undefined ? "" : `:${port}`}`;
}

const address = (machine: MachineSummary) =>
  machine.kind === "local" ? "this computer" : sshAddress(machine);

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
