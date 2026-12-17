import { useSourceState } from "../sessions/data";
import { useMachines } from "./context";

/** Whether more than one connection is set up or known, so a connection's name tells rows apart. */
export function useSeveralMachines() {
  const configured = useMachines().machines.length;
  const known = useSourceState()?.machines.length ?? 0;
  return Math.max(configured, known) > 1;
}
