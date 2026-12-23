import type { SessionSource } from "../sessions";
import { Setups } from "./runs";

const stores = new WeakMap<SessionSource, Setups>();

/** The setup runs of the source's machine, the same for each caller. */
export function setupsOf(source: SessionSource, machine: string): Setups {
  let setups = stores.get(source);
  if (!setups || setups.machine !== machine) {
    setups = new Setups(source, machine);
    stores.set(source, setups);
  }
  return setups;
}
