import type { Command } from "../commands/registry";
import type { SourceState } from "../sessions";
import { inSentence } from "./name";
import type { MachinesStore } from "./store";

/** The commands that limit the sidebar to one connection, and that end the limit. */
export function filterCommands(
  state: SourceState | undefined,
  store: MachinesStore | null,
): Command[] {
  if (!state || !store || state.filter === undefined || state.machines.length < 2) return [];
  const command = (id: string | null, name: string): Command => ({
    id: `sidebar.sessions:${id ?? ""}`,
    title: `Show sessions from ${name}`,
    words: ["filter", "sidebar", "limit", "only", "machine", "computer", "switch connection"],
    available: () => true,
    run: () => store.desktop.choose(id),
  });
  return [
    ...(state.filter === null ? [] : [command(null, "all connections")]),
    ...state.machines
      .filter((machine) => machine.id !== state.filter)
      .map((machine) => command(machine.id, inSentence(machine.name))),
  ];
}
