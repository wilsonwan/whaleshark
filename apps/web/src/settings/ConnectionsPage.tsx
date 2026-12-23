import {
  ConnectionHelp,
  LinuxHere,
  LinuxLifetime,
  ServerSetup,
  SetupMessage,
  useDesktop,
  connectionSummary,
  machineSummary,
  awakeProblemText,
  type Summary,
} from "../connection";
import { protocolMajor } from "@whaleshark/protocol";
import { Ellipsis } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLinux } from "../desktop";
import { localMachine, validMachine, type ServerState } from "../desktop/server";
import { appVersionLabel } from "../help";
import { ConnectionDialog } from "../machines/ConnectionDialog";
import { useMachines, useMachinesStore } from "../machines/context";
import { useMachineName } from "../machines/name";
import type { MachineSummary, MachineView } from "../machines/interface";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { IdentityDialog } from "../machines/IdentityDialog";
import { RemoveDialog } from "../machines/RemoveDialog";
import { StateDot } from "../machines/StateDot";
import { SourceProvider, useConnection, useSource, useSourceState } from "../sessions";
import { Phones } from "../phones";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { ForwardSetting } from "./ForwardSetting";
import { InStepProblem, InStepText } from "./InStepLine";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";
import { WindowsSettings } from "./WindowsSettings";

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-36 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

const tryAgainStates: ReadonlySet<ServerState["state"]> = new Set([
  "unavailable",
  "not-installed",
  "needs-person",
]);

function serverOf(state: ServerState): { version: string; protocol: number } | null {
  if (state.state === "connected")
    return { version: state.server.version, protocol: state.protocol };
  if (state.state === "incompatible") {
    return { version: state.server.version, protocol: state.serverProtocol };
  }
  return null;
}

const messageOf = (state: ServerState) =>
  state.state === "unavailable" || state.state === "needs-person" ? state.message : null;

function State({ summary }: { summary: Summary }) {
  return (
    <span className="flex items-center gap-2">
      <StateDot tone={summary.tone} />
      <span>{summary.tone === "connected" ? "Connected" : summary.text}</span>
      <span>· Details</span>
    </span>
  );
}

function ConnectsAs({ machine }: { machine: MachineSummary }) {
  const store = useMachinesStore();
  const [view, setView] = useState<MachineView | null>(null);
  const { id, host, user, port, identityFile } = machine;
  useEffect(() => {
    if (!store) return;
    let current = true;
    setView(null);
    void store.desktop.describe(id).then((next) => {
      if (current) setView(next);
    });
    return () => {
      current = false;
    };
  }, [store, id, host, user, port, identityFile]);
  if (!view) return null;
  return (
    <Detail term="Connects as">
      {"error" in view ? view.error : `${view.user}@${view.hostname}:${view.port}`}
    </Detail>
  );
}

function Access() {
  return (
    <SettingsGroup title="Access">
      <ForwardSetting />
    </SettingsGroup>
  );
}

interface Row {
  id: string;
  name: string;
  local: boolean;
  entry?: MachineSummary;
  state: ServerState;
  summary: Summary;
  active: boolean;
  hostName: string | null;
  awakeProblem?: string;
}

function MachineRow({
  row,
  onConnect,
  onDisconnect,
  onTryAgain,
  onIdentity,
  onCheck,
  onEdit,
  onRemove,
}: {
  row: Row;
  onConnect: () => void;
  onDisconnect: () => void;
  onTryAgain: () => void;
  onIdentity: () => void;
  onCheck?: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { app, carriedServer, linux } = useDesktop();
  const { entry, state, summary } = row;
  const goingOn = !!useLinux(row.local ? linux : undefined).setup;
  const server = serverOf(state);
  const message = messageOf(state);
  return (
    <div
      aria-label={row.name}
      role="group"
      className="action-row flex flex-col gap-1 px-3.5 py-1.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <ConnectionIcon machine={row.id} className="size-4 shrink-0 stroke-[1.75] text-muted" />
        <span className="min-w-0 flex-1 text-ui font-medium [overflow-wrap:anywhere]">
          {row.name}
          {row.local && <Badge className="ml-1.5 font-normal">Local</Badge>}
        </span>
        {entry ? (
          row.active ? (
            <Button onClick={onDisconnect}>Disconnect</Button>
          ) : (
            <Button onClick={onConnect}>Connect</Button>
          )
        ) : null}
        {(
          entry
            ? row.active && tryAgainStates.has(state.state)
            : state.state !== "connected" && !goingOn
        ) ? (
          state.state === "needs-person" ? (
            <Button variant="primary" onClick={onTryAgain}>
              Connect
            </Button>
          ) : (
            <Button onClick={onTryAgain}>Try again</Button>
          )
        ) : null}
        <Menu
          align="end"
          trigger={
            <Button aria-label={`Actions for ${row.name}`}>
              <Ellipsis className="size-4" />
            </Button>
          }
        >
          <MenuItem onClick={onIdentity}>Name and icon…</MenuItem>
          {onCheck ? <MenuItem onClick={onCheck}>Check the connection…</MenuItem> : null}
          {entry ? (
            <>
              <MenuItem onClick={onEdit}>Edit…</MenuItem>
              <MenuSeparator />
              <MenuItem onClick={onRemove}>Remove…</MenuItem>
            </>
          ) : null}
        </Menu>
      </div>
      <details className="text-small text-muted">
        <summary className="flex items-center gap-2">
          <State summary={summary} />
        </summary>
        <dl className="mt-1 flex flex-col gap-1 text-small">
          {entry ? <ConnectsAs machine={entry} /> : null}
          {row.hostName ? <Detail term="Host name">{row.hostName}</Detail> : null}
          {!entry && state.socket && !linux ? (
            <Detail term="Socket">
              <span className="font-code text-code">{state.socket}</span>
            </Detail>
          ) : null}
          {server ? (
            <>
              <Detail term="Server version">{server.version}</Detail>
              <Detail term="Server protocol">{server.protocol}</Detail>
            </>
          ) : null}
          {!entry && app ? (
            <Detail term="App version">{appVersionLabel(app.version)}</Detail>
          ) : null}
          {!entry && carriedServer ? (
            <Detail term="Server in this app">{carriedServer.version}</Detail>
          ) : null}
          {!entry ? <Detail term="App protocol">{protocolMajor}</Detail> : null}
          <Detail term="Settings">
            <InStepText computer={row.id} />
          </Detail>
          {message ? (
            <Detail term="Message">
              <span className="whitespace-pre-line">{message}</span>
            </Detail>
          ) : null}
        </dl>
      </details>
      <InStepProblem computer={row.id} />
      {row.awakeProblem && (
        <p role="status" className="text-small text-muted">
          {awakeProblemText(row.awakeProblem)}
        </p>
      )}
      <LinuxHere state={state} />
      <ServerSetup state={state} row />
      {entry ? null : <LinuxLifetime />}
      <SetupMessage id={row.id} />
      {row.active ? <Phones machine={row.id} name={row.name} /> : null}
    </div>
  );
}

type DialogState = { kind: "add" } | { kind: "edit" | "remove" | "identity" | "check"; id: string };

export function ConnectionsPage() {
  const { localServer } = useDesktop();
  const source = useSource();
  const status = useConnection();
  const directory = useSourceState();
  const store = useMachinesStore();
  const { machines, storeProblem } = useMachines();
  const name = useMachineName();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  if (status.source === "sample" || store?.sample) {
    return (
      <SettingsPageBody>
        <p className="text-muted">
          This window shows sample data. It is not connected to a server.
        </p>
        <Access />
        <SettingsGroup title="Phones">
          <div className="px-3.5 py-1.5">
            <Phones machine={localMachine} name="studio" sample />
          </div>
        </SettingsGroup>
      </SettingsPageBody>
    );
  }
  const chosen = status.state.machine;
  const chosenRow = {
    state: status.state,
    summary: connectionSummary(status),
    hostName: status.hostName ?? status.machine,
    ...(status.awakeProblem && { awakeProblem: status.awakeProblem }),
  };
  const rows: Row[] =
    store && machines.length > 0
      ? machines.map((machine) => {
          const connection = directory?.machines.find((row) => row.id === machine.id)?.connection;
          return {
            id: machine.id,
            name: machine.name,
            local: machine.kind === "local" && !store.sample,
            ...(machine.kind === "ssh" ? { entry: machine } : {}),
            active: machine.active,
            ...(machine.active && connection?.source === "server"
              ? {
                  state: connection.state,
                  summary: connectionSummary(connection),
                  hostName: connection.hostName ?? connection.machine,
                  ...(connection.awakeProblem && { awakeProblem: connection.awakeProblem }),
                }
              : machine.id === chosen && machine.active
                ? chosenRow
                : { state: machine.state, summary: machineSummary(machine), hostName: null }),
          };
        })
      : localServer === false || !chosen
        ? []
        : [
            {
              id: chosen,
              name: name ?? chosen,
              local: chosen === localMachine && !!store && !store.sample,
              active: true,
              ...chosenRow,
            },
          ];
  const entries = machines.filter((machine) => machine.kind === "ssh");
  const identified =
    dialog?.kind === "identity" ? rows.find((row) => row.id === dialog.id) : undefined;
  const edited =
    dialog && dialog.kind !== "add" ? entries.find((m) => m.id === dialog.id) : undefined;
  return (
    <SettingsPageBody>
      {store && storeProblem ? (
        <p role="status" className="text-small text-error">
          {storeProblem}
        </p>
      ) : null}
      <SettingsGroup
        label="Connections"
        actions={
          store ? (
            <Button onClick={() => setDialog({ kind: "add" })}>Add a connection…</Button>
          ) : null
        }
      >
        {rows.map((row) => (
          <MachineRow
            key={row.id}
            row={row}
            onConnect={() => store?.desktop.connect(row.id)}
            onDisconnect={() => store?.desktop.disconnect(row.id)}
            onTryAgain={() => (store ? store.desktop.retry(row.id) : source.retryConnection())}
            onIdentity={() => setDialog({ kind: "identity", id: row.id })}
            {...(store &&
              !store.sample && { onCheck: () => setDialog({ kind: "check", id: row.id }) })}
            onEdit={() => setDialog({ kind: "edit", id: row.id })}
            onRemove={() => setDialog({ kind: "remove", id: row.id })}
          />
        ))}
      </SettingsGroup>
      <WindowsSettings />
      <Access />
      {dialog?.kind === "check" ? (
        <ConnectionHelp machine={dialog.id} open onOpenChange={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "add" ? (
        <ConnectionDialog others={entries.length} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "edit" && edited ? (
        <ConnectionDialog
          key={edited.id}
          machine={edited}
          others={entries.length - 1}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {identified ? (
        <SourceProvider
          source={
            validMachine(identified.id) ? (source.forMachine?.(identified.id) ?? source) : source
          }
        >
          <IdentityDialog
            key={identified.id}
            machine={identified.id}
            name={identified.name}
            onClose={() => setDialog(null)}
          />
        </SourceProvider>
      ) : null}
      {dialog?.kind === "remove" && edited ? (
        <RemoveDialog machine={edited} onClose={() => setDialog(null)} />
      ) : null}
    </SettingsPageBody>
  );
}
