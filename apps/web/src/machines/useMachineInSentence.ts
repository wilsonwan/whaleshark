import { localMachine } from "../desktop/server";
import { useConnection } from "../sessions/data";
import { useMachines } from "./context";
import { nameInSentence } from "./sentence";

/** The current machine's name for use inside a sentence. Null while no machine is chosen. */
export function useMachineInSentence(): string | null {
  const connection = useConnection();
  const { machines } = useMachines();
  if (connection.source === "sample") return nameInSentence({ id: localMachine, name: "" });
  const id = connection.state.machine;
  if (id === null) return null;
  const name = machines.find((machine) => machine.id === id)?.name ?? connection.machine ?? id;
  return nameInSentence({ id, name });
}
