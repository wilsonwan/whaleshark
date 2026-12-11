import { vi } from "vite-plus/test";
import type { ServerState } from "../desktop/server";
import type {
  DesktopMachines,
  MachineEntryInput,
  MachineResult,
  MachineSummary,
  MachineView,
} from "../machines/interface";
import { connectedState, socket } from "./server";

export const forgeId = "0123456789ab";
export const anvilId = "ba9876543210";

/** This computer, connected unless the test gives its state. */
export function localSummary(
  state: ServerState = connectedState(1),
  change: Partial<MachineSummary> = {},
): MachineSummary {
  return { id: "local", name: "This computer", kind: "local", active: true, state, ...change };
}

/** A saved connection. Its state is that of a link that has not been tried yet. */
export function sshSummary(
  id: string,
  name: string,
  state?: ServerState,
  change: Partial<MachineSummary> = {},
): MachineSummary {
  return {
    id,
    name,
    kind: "ssh",
    active: true,
    host: `${name.toLowerCase().replace(/\W+/g, "-")}.example`,
    state: state ?? { state: "connecting", socket: `ssh://${name.toLowerCase()}`, machine: id },
    ...change,
  };
}

/** A state of a machine reached over SSH, from the fields that depend on the state. */
export function sshState(id: string, body: object): ServerState {
  return { ...body, socket: `ssh://${id}`, machine: id } as ServerState;
}

export { connectedState, socket };

/** A `machines` part as the web app sees it once read: the test drives the list. */
export function fakeMachines(
  initial: MachineSummary[],
  options: { storeProblem?: string | null; view?: MachineView } = {},
) {
  let list = initial;
  const listeners = new Set<(machines: MachineSummary[]) => void>();
  const view: MachineView = options.view ?? {
    user: "ada",
    hostname: "forge.example.com",
    port: 22,
  };
  const mocks = {
    save: vi.fn(async (_entry: MachineEntryInput): Promise<MachineResult> => ({
      ok: true,
      id: anvilId,
    })),
    remove: vi.fn(async (_id: string): Promise<MachineResult> => ({ ok: true, id: forgeId })),
    connect: vi.fn((_id: string) => {}),
    disconnect: vi.fn((_id: string) => {}),
    retry: vi.fn((_id: string) => {}),
    choose: vi.fn((_id: string) => {}),
    chosen: vi.fn(async () => "local"),
    describe: vi.fn(async (_id: string) => view),
    storeProblem: vi.fn(async () => options.storeProblem ?? null),
  };
  const part: DesktopMachines = {
    ...mocks,
    list: async () => list,
    onChange: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    part,
    /** The part's actions, as spies. */
    mocks,
    /** Changes the list, as the main process does when a machine or its state changes. */
    set(next: MachineSummary[]) {
      list = next;
      for (const listener of listeners) listener(next);
    },
  };
}

export type FakeMachines = ReturnType<typeof fakeMachines>;
