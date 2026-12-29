import { InUseNow } from "./InUseNow";
import {
  ConnectionHelp,
  KeyHelp,
  LinuxHere,
  LinuxLifetime,
  NewerServer,
  foundInstallation,
  useSetupRows,
  ServerSetup,
  SetupMessage,
  UpdateAll,
  UpdateButton,
  UpdateState,
  useUpdateStage,
  useDesktop,
  useInstallFailed,
  useInstallStep,
  connectionSummary,
  installingSummary,
  machineSummary,
  reasonOf,
  refusalOf,
  refusalWords,
  awakeProblemText,
  type Refusal,
  type Summary,
} from "../connection";
import { type ListedComputer } from "@whaleshark/protocol";
import { Ellipsis, Smartphone } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useLinux } from "../desktop";
import { localMachine, validMachine, type ServerState } from "../desktop/server";
import { HubDevices } from "../hub";
import { ExpiredSignIn } from "../github";
import { openSettings, useOverlays } from "../shell";
import { appVersionLabel } from "../help";
import { sshAddress } from "../machines";
import { ConnectionDialog } from "../machines/ConnectionDialog";
import { useMachines, useMachinesStore } from "../machines/context";
import { inSentence, useMachineName } from "../machines/name";
import type { MachineSummary, MachineView, MachineWay } from "../machines/interface";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { IdentityDialog } from "../machines/IdentityDialog";
import { RemoveDialog } from "../machines/RemoveDialog";
import { StateDot } from "../machines/StateDot";
import { SourceProvider, useConnection, useSource, useSourceState } from "../sessions";
import { useYourOtherComputers } from "../other-computers";
import { Phones, PhonesProvider, useConnectedPhones } from "../phones";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Detail, FoldButton } from "../ui/FoldedRow";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { updateByItself } from "./machine-settings";
import { SwitchSetting } from "./SettingRows";
import { updatesByItself } from "./SessionsPage";
import { InStepProblem, InStepText } from "./InStepLine";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

const thisComputer = "This computer";

const tryAgainStates: ReadonlySet<ServerState["state"]> = new Set([
  "unavailable",
  "not-running",
  "not-installed",
  "needs-person",
]);

/** Where nothing can be asked of the server until the connection works. */
const noWayIn: ReadonlySet<Refusal | null | undefined> = new Set<Refusal>([
  "unreachable",
  "offline",
  "sign-in",
  "not-let-in",
  "pairing-ended",
  "host-key-unknown",
  "host-key-changed",
  "not-listed",
]);

const serverVersionOf = (state: ServerState) =>
  state.state === "connected" || state.state === "incompatible" ? state.server.version : null;

const messageOf = (state: ServerState) =>
  state.state === "unavailable"
    ? reasonOf(state)
    : state.state === "needs-person"
      ? state.message
      : null;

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

const wayNames = { local: "Local network", tailnet: "Tailscale", hub: "Hub" } as const;

function Ways({ ways }: { ways: readonly MachineWay[] }) {
  return ways.map(({ kind, name, address, port, inUse }, index) => {
    const isPlain = port === undefined || port === 22;
    const host = address?.includes(":") && !isPlain ? `[${address}]` : address;
    return (
      <Detail key={index} term={kind === "named" ? (name ?? "") : wayNames[kind]}>
        {host && (isPlain ? host : `${host}:${port}`)}
        {inUse ? <span className={cx("text-muted", host && "ml-2")}>In use</span> : null}
        {host || inUse ? null : <span className="text-muted">Address not known</span>}
      </Detail>
    );
  });
}

interface Row {
  id: string;
  name: string;
  serverId?: string;
  route?: number;
  local: boolean;
  entry?: MachineSummary;
  state: ServerState;
  summary: Summary;
  active: boolean;
  hostName: string | null;
  awakeProblem?: string;
}

/** How the app gets to a computer, from what it already holds. */
function wayTo({ entry, local, name, state }: Row): string | null {
  const isThroughHub = state.state === "connected" && state.throughHub;
  if (entry?.host) return `${sshAddress(entry)}, ${isThroughHub ? "through the hub" : "over SSH"}`;
  if (entry) return null;
  return local && name !== thisComputer ? thisComputer : null;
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
  const { app, linux } = useDesktop();
  const { entry, state } = row;
  const installing = !!useInstallStep(row.id);
  const installFailed = useInstallFailed(row.id);
  const found = foundInstallation(state, useSetupRows()[row.id]?.info);
  const summary = installing ? installingSummary : row.summary;
  const way = wayTo(row);
  const phones = useConnectedPhones(row.id);
  const notListed = state.state === "needs-person" && state.reason === "not-listed";
  const goingOn = !!useLinux(row.local ? linux : undefined).setup;
  const version = serverVersionOf(state);
  const message = messageOf(state);
  const refusal = row.active ? refusalOf(state) : "off";
  const reason = summary.tone === "trying" ? null : reasonOf(state);
  const { setting } = useOverlays();
  const [expanded, expand] = useState(false);
  useEffect(() => {
    if (setting?.name === row.id) expand(true);
  }, [setting, row.id]);
  const details = useId();
  const connected = state.state === "connected";
  const connects = entry && !notListed && (!row.active || state.state === "needs-person");
  const updates = !!useUpdateStage(row.id);
  const triesAgain =
    !updates &&
    !connects &&
    !notListed &&
    !installing &&
    !installFailed &&
    (entry ? row.active && tryAgainStates.has(state.state) : !connected && !goingOn);
  return (
    <div data-setting-name={row.id} aria-label={row.name} role="group" className="flex flex-col">
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 px-3.5 py-1.5">
        <FoldButton
          expanded={expanded}
          controls={details}
          icon={
            <ConnectionIcon machine={row.id} className="size-4 shrink-0 stroke-[1.75] text-muted" />
          }
          onToggle={() => expand(!expanded)}
        >
          <span className="text-ui">{row.name}</span>
          {way ? <span className="text-small text-muted">{way}</span> : null}
          {phones.length ? (
            <span className="flex items-start gap-1.5 text-small text-muted">
              <Smartphone
                role="img"
                aria-label="Phones connected now"
                className="mt-0.5 size-3.5 shrink-0 stroke-[1.75]"
              />
              <span className="min-w-0">{phones.join(", ")}</span>
            </span>
          ) : null}
        </FoldButton>
        <span className="flex items-center gap-2 text-small text-muted">
          <StateDot tone={summary.tone} />
          {summary.tone === "connected"
            ? "Connected"
            : found && !installing && row.active
              ? "Server installed"
              : summary.text}
        </span>
        {connects ? (
          <Button
            variant={row.active ? "primary" : "default"}
            onClick={row.active ? onTryAgain : onConnect}
          >
            {refusalWords[refusal ?? "off"].button}
          </Button>
        ) : null}
        <UpdateButton id={row.id} />
        {triesAgain ? <Button onClick={onTryAgain}>Try again</Button> : null}
        <Menu
          align="end"
          trigger={<IconButton label={`Actions for ${row.name}`} icon={<Ellipsis />} />}
        >
          <MenuItem onClick={onIdentity}>Name and icon…</MenuItem>
          {onCheck ? <MenuItem onClick={onCheck}>Check the connection…</MenuItem> : null}
          {entry ? (
            <>
              <MenuItem onClick={onEdit}>Edit…</MenuItem>
              {row.active ? <MenuItem onClick={onDisconnect}>Disconnect</MenuItem> : null}
              <MenuSeparator />
              <MenuItem onClick={onRemove}>Remove…</MenuItem>
            </>
          ) : null}
        </Menu>
      </div>
      {expanded ? (
        <div id={details} className="flex flex-col gap-2 pr-3.5 pb-3 pl-9.5 text-small">
          <dl className="flex flex-col gap-1">
            {message && !reason ? (
              <Detail term="Message">
                <span className="whitespace-pre-line">{message}</span>
              </Detail>
            ) : null}
            {entry ? <ConnectsAs machine={entry} /> : null}
            {entry?.ways ? <Ways ways={entry.ways} /> : null}
            {row.hostName && row.hostName !== row.name ? (
              <Detail term="Host name">{row.hostName}</Detail>
            ) : null}
            {!entry && state.socket && !linux && !connected ? (
              <Detail term="Socket">
                <span className="font-code text-code">{state.socket}</span>
              </Detail>
            ) : null}
            {version ? <Detail term="Server version">{version}</Detail> : null}
            {!entry && app ? (
              <Detail term="App version">{appVersionLabel(app.version)}</Detail>
            ) : null}
            <Detail term="Settings">
              <InStepText computer={row.id} />
            </Detail>
          </dl>
          {connected ? <LinuxHere state={state} /> : null}
          {entry ? null : <LinuxLifetime />}
          {connected ? <UpdatesByItself id={row.id} /> : null}
          {connected ? <InUseNow machine={row.id} /> : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-1 pr-3.5 pb-1.5 pl-9.5 not-has-[button,p]:hidden">
        {reason ? (
          <p
            role={notListed ? "alert" : undefined}
            className={cx(
              "text-small whitespace-pre-line wrap-anywhere",
              notListed ? "text-error" : "text-muted",
            )}
          >
            {reason}
          </p>
        ) : null}
        {refusal === "not-let-in" || refusal === "pairing-ended" ? (
          <KeyHelp state={state} name={row.name} />
        ) : null}
        <NewerServer id={row.id} onCheck={() => openSettings("about")} />
        {connected ? <ExpiredSignIn machine={row.id} name={inSentence(row.name)} /> : null}
        <div className="flex flex-col gap-1 text-small not-has-[p]:hidden">
          <UpdateState id={row.id} brief={!expanded} />
        </div>
        {expanded ? null : <InStepProblem computer={row.id} />}
        {row.awakeProblem && (
          <p role="status" className="text-small text-muted">
            {awakeProblemText(row.awakeProblem)}
          </p>
        )}
        {connected ? null : <LinuxHere state={state} />}
        {noWayIn.has(refusal) && !installing ? null : (
          <ServerSetup state={state} row brief={connected && !expanded} />
        )}
        <SetupMessage id={row.id} />
      </div>
    </div>
  );
}

/** Nothing for a server that does not have the setting. */
function UpdatesByItself({ id }: { id: string }) {
  const settings = useSourceState()?.machines.find((row) => row.id === id)?.settings;
  if (settings?.updateByItself === undefined) return null;
  return (
    <div className="-ml-3.5">
      <SwitchSetting
        own={id}
        setting={updateByItself}
        name="Update by itself"
        description={updatesByItself}
      />
    </div>
  );
}

type DialogState =
  | { kind: "add"; listed?: ListedComputer }
  | { kind: "edit" | "remove" | "identity" | "check"; id: string };

export function ConnectionsPage() {
  const { localServer } = useDesktop();
  const source = useSource();
  const status = useConnection();
  const directory = useSourceState();
  const store = useMachinesStore();
  const { machines, storeProblem } = useMachines();
  const name = useMachineName();
  const [dialog, setDialog] = useState<DialogState | null>(null);
  const others = useYourOtherComputers((listed) => setDialog({ kind: "add", listed }));
  if (status.source === "sample" || store?.sample) {
    return (
      <SettingsPageBody>
        <p className="text-muted">
          This window shows sample data. It is not connected to a server.
        </p>
        <PhonesProvider computers={[{ id: localMachine, name: "studio", connected: true }]} sample>
          <Phones />
        </PhonesProvider>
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
            serverId: machine.serverId,
            route: machine.route,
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
  const computers = rows.map((row) => ({
    id: row.id,
    name: row.name,
    serverId: row.serverId,
    route: row.route,
    destinationVersion: row.entry?.destinationVersion ?? row.route,
    address: row.entry && sshAddress(row.entry),
    active: row.active,
    connected: row.active && row.state.state === "connected",
  }));
  return (
    <PhonesProvider computers={computers}>
      <SettingsPageBody>
        {store && storeProblem ? (
          <p role="status" className="text-small text-error">
            {storeProblem}
          </p>
        ) : null}
        <SettingsGroup
          title="Computers"
          actions={
            store ? (
              <Button variant="primary" onClick={() => setDialog({ kind: "add" })}>
                Add a connection…
              </Button>
            ) : null
          }
        >
          <UpdateAll />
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
        {others.count ? (
          <SettingsGroup title="Your other computers" actions={others.connectAll}>
            {others.rows}
          </SettingsGroup>
        ) : null}
        {others.dialogs}
        <HubDevices withPhones />
        <Phones />
        {dialog?.kind === "check" ? (
          <ConnectionHelp machine={dialog.id} open onOpenChange={() => setDialog(null)} />
        ) : null}
        {dialog?.kind === "add" ? (
          <ConnectionDialog
            listed={dialog.listed}
            others={entries.length}
            onClose={() => setDialog(null)}
          />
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
    </PhonesProvider>
  );
}
