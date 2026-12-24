import type { ListedComputer } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop";
import { noteAdded, type DesktopMachines, type MachineSummary } from "../machines";
import { createAnswering, type AnsweringOptions } from "./answering";
import { connectTo, type Connecting } from "./asking";
import type { ComputerList } from "./list";
import { createLinks } from "./links";

export interface OtherComputersOptions extends Omit<AnsweringOptions, "links"> {
  list: ComputerList;
  desktop: DesktopMachines;
  machines: () => readonly MachineSummary[];
  onMachines: (listener: () => void) => () => void;
}

/** The person's computers that this device does not have, and what it takes to get to them. */
export function createOtherComputers({
  list,
  desktop,
  machines,
  onMachines,
  ...options
}: OtherComputersOptions) {
  const links = createLinks({ machines, onMachines });
  const answering = createAnswering({ links, ...options });
  const listeners = new Set<() => void>();
  const anew = new Set<string>();
  const told = new Map<string, number | undefined>();
  let others: readonly ListedComputer[] = [];

  function look() {
    const rows = machines();
    for (const { machine, computer } of links.all()) {
      const row = rows.find(({ id }) => id === machine);
      if (!row || !computer) continue;
      list.saw(computer, anew.delete(machine));
      if (row.kind === "ssh") list.show(computer.id);
      if (row.kind === "ssh" && !row.listed) tellWayIn(row);
    }
    const next = list.entries().filter(({ id }) => !rows.some((row) => row.serverId === id));
    if (JSON.stringify(next) !== JSON.stringify(others)) others = next;
    for (const listener of listeners) listener();
  }

  function tellWayIn({ id, route }: MachineSummary) {
    if (told.has(id) && told.get(id) === route) return;
    told.set(id, route);
    void desktop.reached(id).then((reached) => {
      if (reached) void links.get(id)?.request("computers.reached", reached);
    });
  }

  const stops = [links.onChange(look), onMachines(look), list.subscribe(look)];
  look();

  return {
    answering,
    follow: (machine: string, server: DesktopServer) => links.follow(machine, server),
    /** The person connected there by hand, so its computer belongs on the list again. */
    connectedByHand: (machine: string) => void anew.add(machine),
    others: () => others,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hide: (id: string) => list.hide(id),
    forget: (id: string) => list.forget(id),
    connect: (computers: readonly ListedComputer[]): Connecting =>
      connectTo(computers, {
        links,
        desktop,
        joined(machine, { id }) {
          anew.add(machine);
          list.show(id);
          if (computers.length === 1) noteAdded(machine);
        },
      }),
    close() {
      answering.close();
      links.close();
      for (const stop of stops) stop();
    },
  };
}

export type OtherComputers = ReturnType<typeof createOtherComputers>;
