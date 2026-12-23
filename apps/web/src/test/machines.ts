import { fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vite-plus/test";
import {
  unavailableServer,
  unreadableState,
  type MachineState,
  type ServerState,
} from "../desktop/server";
import type {
  DesktopMachines,
  MachineEntryInput,
  MachineResult,
  MachineSummary,
  MachineView,
  CheckStep,
  Reached,
  StepResult,
} from "../machines/interface";
import { connectedState, fakeServer, socket } from "./server";

export const forgeId = "0123456789ab";
export const anvilId = "ba9876543210";

export function localSummary(
  state: MachineState = connectedState(1),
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
  if (state?.state === "no-machine") throw new Error("An SSH entry needs a machine");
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

export function sshState(id: string, body: object): MachineState {
  return { ...body, socket: `ssh://${id}`, machine: id } as MachineState;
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
    choose: vi.fn((_id: string | null) => {}),
    chosen: vi.fn(async () => "local"),
    describe: vi.fn(async (_id: string) => view),
    reached: vi.fn(async (_id: string): Promise<Reached | undefined> => undefined),
    check: vi.fn(async (_id: string, step: CheckStep): Promise<StepResult> =>
      step === "port"
        ? {
            outcome: "failed",
            detail: "No answer from forge.example.com on port 22.",
            advice: "Check that the computer is on, and that no firewall blocks SSH.",
          }
        : { outcome: "passed", detail: `${step} passed.` },
    ),
    storeProblem: vi.fn(async () => options.storeProblem ?? null),
  };
  const servers = new Map<string, ReturnType<typeof fakeServer>>();
  const part: DesktopMachines = {
    ...mocks,
    server(id) {
      const existing = servers.get(id);
      if (existing) return existing.server;
      const row = list.find((machine) => machine.id === id);
      if (!row) return unavailableServer(id);
      const fake = fakeServer(row.state);
      servers.set(id, fake);
      return fake.server;
    },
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
    /** The server behind a connection, once the app asked for it. */
    fake: (id: string) => servers.get(id)!,
    set(next: MachineSummary[]) {
      list = next;
      for (const [id, fake] of servers) {
        const row = next.find((machine) => machine.id === id);
        if (row) fake.setState(row.state);
        else {
          servers.delete(id);
          Object.assign(fake.server, unavailableServer(id));
          fake.setState({ ...unreadableState, machine: id });
          for (const request of fake.requests.splice(0))
            request.resolve({ outcome: "failure", reason: "connection_lost" });
        }
      }
      for (const listener of listeners) listener(next);
    },
  };
}

export type FakeMachines = ReturnType<typeof fakeMachines>;

/** Opens what the row of a computer on the Connections page folds away. */
export function unfoldComputer(name: string) {
  const row = screen.getByRole("group", { name });
  fireEvent.click(row.querySelector("[aria-expanded]")!);
  return within(row);
}
