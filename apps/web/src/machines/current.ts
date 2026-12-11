import type { MachinesStore } from "./store";

let store: MachinesStore | null = null;

export function setCommandMachines(next: MachinesStore | null) {
  store = next;
}

export function pickerAvailable(): boolean {
  return store !== null && store.get().machines.length > 0;
}
