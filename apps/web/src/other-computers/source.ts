import { sameComputer, type ListedComputer } from "@whaleshark/protocol";
import type { DesktopServer } from "../desktop";
import {
  connectionTo,
  isConnected,
  noteAdded,
  type DesktopMachines,
  type MachineSummary,
} from "../machines";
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
  const offered = new Map<string, ListedComputer>();
  const removed = new Set<string>();
  let previous = machines();
  const pending = new Map<string, string>();
  const changed = new Map<string, ListedComputer>();
  const retryAt = new Map<string, number>();
  let others: readonly ListedComputer[] = [];

  function look() {
    const rows = machines();
    if (rows !== previous) {
      for (const { id, serverId, kind } of previous)
        if (
          kind === "ssh" &&
          serverId &&
          !rows.some((row) => row.id === id || row.serverId === serverId)
        ) {
          removed.add(serverId);
          withdraw(serverId);
        }
      for (const row of rows) if (row.serverId) removed.delete(row.serverId);
      previous = rows;
    }
    for (const { machine, computer } of links.all()) {
      const row = rows.find(({ id }) => id === machine);
      if (!row || !computer) continue;
      list.saw(computer, anew.delete(machine));
      if (row.kind === "ssh") list.show(computer.id);
      if (row.kind === "ssh" && !row.listed) tellWayIn(row);
    }
    const entries = new Map(list.entries().map((one) => [one.id, one]));
    for (const [id, computer] of offered) {
      if (list.visible(id)) entries.set(id, computer);
      else withdraw(id);
    }
    const next = [...entries.values()].filter(({ id }) => !rows.some((row) => row.serverId === id));
    if (JSON.stringify(next) !== JSON.stringify(others)) others = next;
    for (const listener of listeners) listener();
  }

  function withdraw(id: string) {
    const attempt = pending.get(id);
    if (attempt) desktop.cancelJoin?.(id, attempt);
    pending.delete(id);
    offered.delete(id);
    changed.delete(id);
    retryAt.delete(id);
  }

  async function accept(computer: ListedComputer) {
    const { id } = computer;
    const attempt = crypto.randomUUID();
    pending.set(id, attempt);
    const result = await desktop.join?.(computer, "hub", attempt);
    if (pending.get(id) !== attempt) return;
    pending.delete(id);
    if (result?.state === "removed") {
      removed.add(id);
      return;
    }
    const done = result?.state === "joined" || result?.state === "other-key";
    retryAt.set(id, done ? Infinity : Date.now() + 3000);
    if (result?.state === "other-key") {
      changed.set(id, computer);
      look();
    }
  }

  function fromHub(computers: ListedComputer[]) {
    const next = new Map(computers.map((one) => [one.id, one]));
    for (const [id, before] of offered) {
      const computer = next.get(id);
      if (!computer || !sameComputer(before, computer)) withdraw(id);
    }
    for (const [id, computer] of next) {
      const saved = connectionTo(id, machines(), isConnected);
      if (!list.visible(id) || (saved && (saved.kind === "local" || isConnected(saved)))) continue;
      offered.set(id, computer);
      if (
        !removed.has(id) &&
        !computer.closed &&
        computer.addresses.length &&
        computer.hostKeys.length &&
        !pending.has(id) &&
        (retryAt.get(id) ?? 0) <= Date.now()
      )
        void accept(computer);
    }
    look();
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
    fromHub,
    changedKey: () => changed.values().next().value,
    dismissKey(id: string) {
      changed.delete(id);
      look();
    },
    follow: (machine: string, server: DesktopServer) => links.follow(machine, server),
    /** The person connected there by hand, so its computer belongs on the list again. */
    connectedByHand: (machine: string) => void anew.add(machine),
    others: () => others,
    saved(machine: string) {
      const id = machines().find((row) => row.id === machine)?.serverId;
      return id
        ? (offered.get(id) ?? list.entries().find((computer) => computer.id === id))
        : undefined;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hide: (id: string) => list.hide(id),
    forget: (id: string) => list.forget(id),
    connect: (computers: readonly ListedComputer[], savedMachine?: string): Connecting =>
      connectTo(computers, {
        links,
        desktop,
        savedMachine,
        compareFirst: computers.some(
          ({ id }) => changed.has(id) || machines().some((row) => row.serverId === id),
        ),
        joined(machine, { id }) {
          if (machines().some((row) => row.id === machine && row.state.state === "needs-person"))
            desktop.retry(machine);
          anew.add(machine);
          list.show(id);
          if (computers.length === 1) noteAdded(machine);
        },
      }),
    close() {
      for (const id of offered.keys()) withdraw(id);
      answering.close();
      links.close();
      for (const stop of stops) stop();
    },
  };
}

export type OtherComputers = ReturnType<typeof createOtherComputers>;
