import { connectionTo, isConnected, useMachines, useMachinesStore } from "../machines";
import { useListedComputers } from "../other-computers";
import { useSource } from "../sessions";
import { openSettings } from "../shell";

export function speechWarning(computer: string | undefined, cloud: boolean) {
  const name = computer ?? "The chosen computer";
  return cloud
    ? `${name} is not connected. It holds the key for the speech service.`
    : `${name} is not connected. It runs the speech model.`;
}

export function useSpeechComputer() {
  const { machines } = useMachines();
  const store = useMachinesStore();
  const source = useSource();
  const listed = useListedComputers();
  return (computer: string) => {
    const row = connectionTo(computer, machines, isConnected);
    const name = row?.name ?? listed.find((other) => other.id === computer)?.name;
    const connect = () => {
      if (!store && computer === source.machineId) source.retryConnection();
      else if (!row || !store || row.state.state === "needs-person")
        openSettings("connections", row?.id);
      else if (row.active) store.desktop.retry(row.id);
      else store.desktop.connect(row.id);
    };
    return { name, connect, saved: !!row };
  };
}
