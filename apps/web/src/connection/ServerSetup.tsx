import { compareVersions, parseVersion } from "@whaleshark/protocol";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { Desktop } from "../desktop/desktop";
import { localMachine, type InstallResult, type ServerState } from "../desktop/server";
import { useSourceState, useConnection } from "../sessions/data";
import { Button } from "../ui/Button";

type Setup = {
  desktop: Desktop;
  result?: InstallResult | "installing";
  install?: () => void;
  dismiss?: () => void;
};
const Context = createContext<Setup>({ desktop: {} });
export function SetupProvider({ desktop, children }: { desktop: Desktop; children: ReactNode }) {
  const [result, setResult] = useState<Setup["result"]>();
  const run = desktop.server?.install;
  const install =
    run &&
    (() => {
      setResult("installing");
      void run().then(setResult);
    });
  return (
    <Context.Provider value={{ desktop, result, install, dismiss: () => setResult(undefined) }}>
      {children}
    </Context.Provider>
  );
}

export function useDesktop() {
  return useContext(Context).desktop;
}

export function useSetupResult() {
  const { result } = useContext(Context);
  return result !== "installing" && result?.message ? result : undefined;
}

export function SetupMessage({ children }: { children?: ReactNode }) {
  const { dismiss } = useContext(Context);
  const result = useSetupResult();
  if (!result) return null;
  return (
    <div className="flex flex-col gap-1.5 text-small">
      <p
        role={result.ok ? "status" : "alert"}
        className="whitespace-pre-line [overflow-wrap:anywhere]"
      >
        {result.message}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <Button onClick={dismiss}>Dismiss</Button>
      </div>
    </div>
  );
}

function action(state: ServerState, version: string) {
  if (state.state === "not-running") return "Install the server";
  if (state.state !== "connected" && state.state !== "incompatible") return;
  const current = parseVersion(state.server.version);
  const carried = parseVersion(version);
  if (current && carried && compareVersions(carried, current) > 0)
    return `Update the server to ${version}`;
}

export function ServerSetup({ state, children }: { state: ServerState; children?: ReactNode }) {
  const { desktop, result, install } = useContext(Context);
  const directory = useSourceState();
  const status = useConnection();
  if (state.machine !== localMachine || !desktop.carriedServer || !install) return children;
  const label = action(state, desktop.carriedServer.version);
  const busy = result === "installing";
  let hold: string | undefined;
  if (label && state.state !== "not-running" && status.source === "server") {
    if (status.state.machine !== localMachine)
      hold = "Choose This computer to check its sessions before updating.";
    else if (directory?.sessions.some((session) => session.state === "working"))
      hold = "A session is working. Update when it finishes.";
    else if (state.state === "connected" && !status.live && !status.tooOld)
      hold = "Checking for working sessions…";
  }
  if (!label && !busy) return children;
  return (
    <div className="flex flex-col gap-1.5 text-small">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={busy || !!hold} onClick={install}>
          {busy ? "Installing…" : label}
        </Button>
        {children}
      </div>
      {label && state.state === "not-running" ? (
        <p className="text-muted">Installs a user service that starts with the computer.</p>
      ) : null}
      {hold ? <p className="text-muted">{hold}</p> : null}
    </div>
  );
}
