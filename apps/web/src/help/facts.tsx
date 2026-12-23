import { useCallback, useEffect, useState, type ReactNode } from "react";
import { protocolMajor } from "@whaleshark/protocol";
import { useDesktop, useSetupRows } from "../connection";
import { localMachine, type SetupReport } from "../desktop";
import type { Desktop } from "../desktop/desktop";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
} from "../sessions";
import { appVersionLabel } from "./app-version";
import type { ReportFacts } from "./report";

export function systemName(desktop: Desktop) {
  if (desktop.platform === "windows") return "Windows";
  if (desktop.platform === "linux") return "Linux";
  if (desktop.platform === "macos") return "macOS";
  return "Browser";
}

export function versionLine(desktop: Desktop) {
  return "Whaleshark " + (desktop.app ? appVersionLabel(desktop.app.version) : "browser build");
}

export function versionText(desktop: Desktop) {
  return `${versionLine(desktop)} · ${systemName(desktop)}`;
}

/** The version of the connection's server, or null while it is not connected. */
export function serverVersion(status: ConnectionStatus) {
  return status.source === "server" && status.live && status.state.state === "connected"
    ? status.state.server.version || "version unknown"
    : null;
}

function serverText(status: ConnectionStatus) {
  if (status.source === "sample") return "sample data";
  const { state } = status;
  if (state.state === "incompatible")
    return `Not compatible: server ${state.server.version}, protocol ${state.serverProtocol}`;
  const version = serverVersion(status);
  return version === null || state.state !== "connected"
    ? "Not connected"
    : `server ${version}, protocol ${state.protocol}`;
}

function serverLine(status: ConnectionStatus, place: number, system: SetupReport["system"]) {
  return [
    `connection ${place}: ${serverText(status)}`,
    ...(system ? [system.os, system.arch, system.libc] : []),
  ].join(", ");
}

function AgentFacts({
  place,
  found,
}: {
  place: number;
  found: (place: number, lines: string[]) => void;
}) {
  const source = useSource();
  useListAgentsWhenShown(source, "report");
  const { list } = useAgentList(source);
  const agents = list.status === "listed" ? list.agents : null;
  useEffect(() => {
    if (agents)
      found(
        place,
        agents.map((agent) => `${agent.name} ${agent.version ?? "(version unknown)"}`),
      );
  }, [agents, found, place]);
  return null;
}

/** What a problem report says about the app, the system, each connection and its agents. The element lists the agents and must be rendered. */
export function useFacts(): [ReportFacts, ReactNode] {
  const desktop = useDesktop();
  const root = useSource();
  const own = useConnection();
  const machines = useSourceState()?.machines;
  const checked = useSetupRows();
  const connections = machines?.length ? machines : [{ id: localMachine, connection: own }];
  const [agents, setAgents] = useState<ReadonlyMap<number, string[]>>(new Map());
  const found = useCallback(
    (place: number, lines: string[]) =>
      setAgents((known) =>
        JSON.stringify(known.get(place)) === JSON.stringify(lines)
          ? known
          : new Map(known).set(place, lines),
      ),
    [],
  );
  const listers =
    machines?.length && root.forMachine ? (
      machines.map((machine, index) => (
        <SourceProvider key={machine.id} source={root.forMachine!(machine.id)}>
          <AgentFacts place={index + 1} found={found} />
        </SourceProvider>
      ))
    ) : (
      <AgentFacts place={1} found={found} />
    );
  const facts: ReportFacts = {
    app: `${desktop.app?.version ?? "browser build"}, protocol ${protocolMajor}`,
    system: systemName(desktop) + (desktop.platform ? "" : ` (${navigator.userAgent})`),
    connections: connections.map(({ id, connection }, index) =>
      serverLine(connection, index + 1, checked[id]?.info?.system),
    ),
    agents: [...agents]
      .sort(([a], [b]) => a - b)
      .flatMap(([place, lines]) => lines.map((line) => `connection ${place}: ${line}`)),
  };
  return [facts, listers];
}
