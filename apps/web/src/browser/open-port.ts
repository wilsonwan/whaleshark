import { useDesktop } from "../connection";
import { useMachines, useMachinesStore } from "../machines";
import { splitId, useConnection, type Session } from "../sessions";
import { showToolsTab } from "../shell";

/** Opens a port of the session's computer in the app's own browser. Undefined where it has none. */
export function useOpenPort(session: Session): ((port: number) => void) | undefined {
  const desktop = useDesktop();
  const status = useConnection();
  const machine = useMachines().machines.find((one) => one.id === session.machine);
  const sample = useMachinesStore()?.sampleBrowser;
  const pane = (desktop.browser ?? sample)?.pane;
  const route = machine?.route ?? (sample ? 1 : undefined);
  const parsed = splitId(session.id);
  if (!pane || !machine?.active || !route || parsed?.machine !== session.machine) return undefined;
  if (status.source !== "server" || status.state.state !== "connected" || !status.live)
    return undefined;
  const { connection } = status.state;
  return (port) => {
    showToolsTab("browser");
    void pane.load({ machine: parsed.machine, session: parsed.id, route }, connection, `${port}`);
  };
}
