import type { MachinesStore } from "./store";

/*
  The machines store the app reads, for commands, which run outside React: the machine picker
  is there to open only where there are machines to choose from.
*/

let store: MachinesStore | null = null;

/** Called by the app as it starts and stops. */
export function setCommandMachines(next: MachinesStore | null) {
  store = next;
}

/** Whether the machine picker can be opened: the desktop app has machines and has listed them. */
export function pickerAvailable(): boolean {
  return store !== null && store.get().machines.length > 0;
}
