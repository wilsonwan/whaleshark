import type { Command } from "../commands/registry";
import { useSourceState, type SourceState } from "../sessions/data";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { ConnectionIcon } from "./ConnectionIcon";
import { useMachinesStore } from "./context";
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

/** Says that the sidebar is limited to one connection, and ends the limit. */
export function FilterNotice({ onEnd }: { onEnd: () => void }) {
  const state = useSourceState();
  const store = useMachinesStore();
  const machine = state?.machines.find((row) => row.id === state.filter);
  if (!store || !machine || state!.machines.length < 2) return null;
  return (
    <div
      role="group"
      aria-label="Sessions shown"
      className="mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-md bg-elevated py-1 pr-1 pl-2 text-small text-muted"
    >
      <ConnectionIcon machine={machine.id} className="size-3.5 shrink-0 stroke-[1.75]" />
      <span className="min-w-0 flex-1 truncate">
        Only <Revealed text={inSentence(machine.name)} />
      </span>
      <Button
        aria-label="Show sessions from all connections"
        onClick={() => {
          onEnd();
          store.desktop.choose(null);
        }}
      >
        Show all
      </Button>
    </div>
  );
}
