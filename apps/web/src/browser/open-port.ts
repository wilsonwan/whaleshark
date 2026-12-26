import { forwardAddress } from "./forward-address";
import { useDesktop } from "../connection";
import { useMachines, useMachinesStore } from "../machines";
import { splitId, useConnection, type Session } from "../sessions";
import { showToolsTab } from "../shell";

/** Opens a port of the session's computer in the app's own browser. Undefined where it has none. */
export function useOpenPort(session: Session): ((port: number) => void) | undefined {
  const browser = useSessionBrowser(session);
  if (!browser) return;
  return (port) => {
    showToolsTab("browser");
    void browser.pane.load(browser.target, browser.connection, String(port));
  };
}

export function useOpenAddress(session: Session) {
  const browser = useSessionBrowser(session);
  if (!browser || session.archivedAt !== null) return;
  const { target, connection, pane, forwarded } = browser;
  return async (address: URL, signal: AbortSignal) => {
    showToolsTab("browser");
    const text = forwarded
      ? await forwardAddress(browser.source, target, connection, address, signal)
      : address.href;
    return !!text && !signal.aborted && pane.load(target, connection, text);
  };
}

function useSessionBrowser(session: Session) {
  const desktop = useDesktop();
  const status = useConnection();
  const machine = useMachines().machines.find((one) => one.id === session.machine);
  const sample = useMachinesStore()?.sampleBrowser;
  const source = desktop.browser ?? sample;
  const pane = source?.pane;
  const route = machine?.route ?? (sample ? 1 : undefined);
  const parsed = splitId(session.id);
  if (!source || !pane || !machine?.active || !route || parsed?.machine !== session.machine)
    return undefined;
  if (status.source !== "server" || status.state.state !== "connected" || !status.live)
    return undefined;
  if (status.state.machine !== session.machine) return;
  const windows =
    desktop.platform === "windows" || desktop.sshMultiplexing === false || !!desktop.linux;
  if (
    (windows || status.state.forwardByServer) &&
    !status.state.features.includes("portForwardStreams")
  )
    return;
  return {
    source,
    pane,
    target: { machine: parsed.machine, session: parsed.id, route },
    connection: status.state.connection,
    forwarded: session.machine !== "local" || windows,
  };
}
