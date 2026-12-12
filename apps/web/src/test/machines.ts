import { vi } from "vite-plus/test";
import type { ServerState } from "../desktop/server";
import type {
  DesktopMachines,
  MachineEntryInput,
  MachineResult,
  MachineSummary,
  MachineView,
} from "../machines/interface";
import { connectedState, fakeServer, socket } from "./server";

export const forgeId = "0123456789ab";
export const anvilId = "ba9876543210";

export function localSummary(
  state: ServerState = connectedState(1),
  change: Partial<MachineSummary> = {},
): MachineSummary {
  return { id: "local", name: "This computer", kind: "local", active: true, state, ...change };
}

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

export function sshState(id: string, body: object): ServerState {
  return { ...body, socket: `ssh://${id}`, machine: id } as ServerState;
}

export { connectedState, socket };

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
    server: (id) => fakeServer(list.find((machine) => machine.id === id)?.state).server,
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
    mocks,
    set(next: MachineSummary[]) {
      list = next;
      for (const listener of listeners) listener(next);
    },
  };
}

export type FakeMachines = ReturnType<typeof fakeMachines>;
