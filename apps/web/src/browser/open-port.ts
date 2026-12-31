import { endCommandPage } from "./command-pages";
import { forwardAddress } from "./forward-address";
import { selectPage } from "./AgentPage";
import { useDesktop } from "../connection";
import { useMachines, useMachinesStore } from "../machines";
import { splitId, useConnection, useFromSource, useShowBeside, type Session } from "../sessions";
import { showToolsTab } from "../shell";

export function useOpenAddress(session: Session) {
  const browser = useSessionBrowser(session);
  const showBeside = useShowBeside(session);
  if (!browser || session.archivedAt !== null) return;
  const { target, connection, pane, forwarded } = browser;
  return async (destination: URL | number, signal: AbortSignal, personalOnly = false) => {
    const address =
      typeof destination === "number" ? new URL(`http://localhost:${destination}`) : destination;
    const text =
      forwarded && !(browser.sample && typeof destination === "number")
        ? await forwardAddress(browser.source, target, connection, address, signal)
        : String(destination);
    if (!text || signal.aborted) return false;
    const opened = await new Promise<boolean | "limit_reached">((resolve) => {
      showBeside(() => {
        if (signal.aborted) return resolve(false);
        selectPage();
        showToolsTab("browser");
        resolve(pane.load(target, connection, text, personalOnly));
      });
    });
    if (opened === true) endCommandPage(session.id);
    return opened;
  };
}

function useSessionBrowser(session: Session) {
  const desktop = useDesktop();
  const status = useConnection();
  const forwarding = useFromSource((state) => state?.settings?.allowPortForwardStreams !== false);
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
  if (!forwarding && (session.machine !== "local" || windows)) return;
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
    sample: source === sample,
    forwarded: session.machine !== "local" || windows,
  };
}
