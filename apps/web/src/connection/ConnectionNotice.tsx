import { useState, type ReactNode } from "react";
import { LinuxHere } from "./LinuxHere";
import { ConnectionHelp } from "./ConnectionHelp";
import { localMachine, type LinuxSetup, type ServerState, useLinux } from "../desktop";
import { useMachines, useMachinesStore } from "../machines/context";
import { inSentence, useMachineName, useNoticeMachine } from "../machines/name";
import { useConnection, useSource } from "../sessions";
import { Button } from "../ui/Button";
import {
  foundInstallation,
  CheckAgain,
  needsLinux,
  offer,
  ServerSetup,
  SetupMessage,
  useInstallFailed,
  useInstallStep,
  upToDate,
  useSetupResult,
  useSetupRows,
} from "./ServerSetup";
import { useDesktop } from "./setup-context";
import { KeyHelp } from "./KeyHelp";
import { noticeText, type NoticeText } from "./status";
import { reasonOf, refusalOf, refusalWords, type Refusal } from "./words";

export function Retry({
  id,
  refusal,
  label = refusal ? refusalWords[refusal].button : "Try again",
  check = true,
}: {
  id: string;
  refusal?: Refusal;
  label?: string;
  check?: boolean;
}) {
  const source = useSource();
  const store = useMachinesStore();
  const { machines } = useMachines();
  const inactive = machines.find((machine) => machine.id === id)?.active === false;
  const retry = () => {
    if (!store) return source.retryConnection();
    if (inactive) store.desktop.connect(id);
    else store.desktop.retry(id);
  };
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant={refusal || inactive ? "primary" : "default"} onClick={retry}>
        {inactive ? refusalWords.off.button : label}
      </Button>
      {check && <CheckConnection id={id} />}
    </div>
  );
}

function CheckConnection({ id }: { id: string }) {
  const store = useMachinesStore();
  const { machines } = useMachines();
  const [checking, setChecking] = useState(false);
  if (!store || store.sample || !machines.some((machine) => machine.id === id)) return null;
  return (
    <>
      <Button onClick={() => setChecking(true)}>Check the connection</Button>
      {checking && <ConnectionHelp machine={id} open onOpenChange={setChecking} />}
    </>
  );
}

/** One main button and a quiet one. What else a person could look at is folded away. */
function LinuxActions({ state }: { state: ServerState & { machine: string } }) {
  const again = <Retry id={state.machine} check={false} />;
  const waits = needsLinux(state);
  return (
    <>
      <LinuxHere state={state}>{waits && again}</LinuxHere>
      {!waits && <ServerSetup state={state}>{state.state !== "connecting" && again}</ServerSetup>}
      <details>
        <summary className="cursor-pointer text-muted">Details</summary>
        <div className="mt-2 flex flex-wrap gap-2">
          <CheckConnection id={state.machine} />
          {!waits && <CheckAgain id={state.machine} />}
        </div>
      </details>
    </>
  );
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section
      aria-label="Connection"
      className="mx-2 flex flex-col gap-2 rounded-card bg-fill p-3 text-small"
    >
      <p className="font-medium text-primary">{title}</p>
      {children}
    </section>
  );
}

export function ConnectionNotice({
  hasData,
  otherwise = null,
}: {
  hasData: boolean;
  /** Stands in while there is nothing to tell or to do about the connection. */
  otherwise?: ReactNode;
}) {
  const status = useConnection();
  const machine = useNoticeMachine(status.source === "server" ? status.state : undefined);
  const local = inSentence(useMachineName(localMachine));
  const localResult = useSetupResult();
  const separate = !!useSource().forMachine && !machine.local;
  const result = separate ? undefined : localResult;
  const rows = useSetupRows();
  const store = useMachinesStore();
  const { linux } = useDesktop();
  const { setup } = useLinux(linux);
  const installing = useInstallStep(status.source === "server" ? status.state.machine : undefined);
  if (store?.sample || status.source !== "server" || status.state.state === "no-machine")
    return null;
  const { state } = status;
  if (installing)
    return (
      <Notice title={`Installing on ${inSentence(machine.name)}…`}>
        <ServerSetup state={state} />
      </Notice>
    );
  const known = hasData
    ? undefined
    : foundInstallation(state, rows[state.machine]?.info)
      ? { title: `Whaleshark is installed on ${inSentence(machine.name)}.` }
      : noticeText(state, machine, status.tooOld, !!linux);
  const without = state.state === "not-installed" && state.reason === "no-linux";
  const text = known && without && setup ? setupNotice(setup) : known;
  const inLinux = !!text && !!linux && machine.local && state.state !== "connected";
  const row = rows[state.machine];
  const stateMessage = row?.info && offer(row.info, state, inSentence(machine.name)).message;
  const show = !!(
    (stateMessage && stateMessage !== upToDate) ||
    row?.progress ||
    row?.result?.message ||
    (row?.info?.current && row.info.system && row.info.system.linger !== "yes")
  );
  if (!text && !result && !show) return otherwise;
  const localRetry = text && machine.local && state.state !== "connected";
  return (
    <Notice
      title={text?.title ?? "Server setup on " + (show && !machine.local ? machine.name : local)}
    >
      {text ? (
        <ConnectionDetails state={state} name={machine.name} text={text} actions={!inLinux} />
      ) : null}
      {inLinux ? <LinuxActions state={state} /> : null}
      {(!text && show) ||
      (text &&
        !inLinux &&
        (state.state === "not-installed" ||
          (state.state === "needs-person" && state.reason !== "not-listed") ||
          state.state === "unavailable" ||
          state.state === "connecting")) ? (
        <ServerSetup state={state} />
      ) : null}
      {!machine.local ? <SetupMessage id={state.machine} /> : null}
      {(text || show) && !machine.local && result ? <p>Server setup on {local}</p> : null}
      {!separate && (
        <SetupMessage>
          {result && !result.ok && !localRetry ? (
            <Retry
              id={localMachine}
              label={machine.local ? "Try again" : "Try again on " + local}
            />
          ) : null}
        </SetupMessage>
      )}
    </Notice>
  );
}

function setupNotice(setup: LinuxSetup): NoticeText {
  return {
    title:
      setup.step === "failed"
        ? "Linux could not be set up on this computer."
        : "Setting up Linux on this computer",
  };
}

function ConnectionDetails({
  state,
  name,
  text,
  actions,
}: {
  state: ServerState;
  name: string;
  text: NoticeText;
  /** Off where the buttons stand below the text. */
  actions: boolean;
}) {
  const installFailed = useInstallFailed(state.machine);
  switch (state.state) {
    case "no-machine":
      return undefined;
    case "connecting":
      return <p className="text-muted">{text.advice}</p>;
    case "connected":
      return (
        <>
          <p className="text-muted">Server version {state.server.version}</p>
          <ServerSetup state={state} />
        </>
      );
    case "not-running":
      return (
        <>
          <p className="text-muted">{text.advice}</p>
          {actions && (
            <ServerSetup state={state}>
              {!installFailed && <Retry id={state.machine} />}
            </ServerSetup>
          )}
        </>
      );
    case "unavailable": {
      const reason = reasonOf(state);
      return (
        <>
          {reason && (
            <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{reason}</p>
          )}
          {actions && !installFailed && <Retry id={state.machine} />}
        </>
      );
    }
    case "incompatible":
      return (
        <>
          <p className="text-muted">Server version {state.server.version}.</p>
          {actions && (
            <ServerSetup state={state}>
              <Retry id={state.machine} />
            </ServerSetup>
          )}
        </>
      );
    case "needs-person": {
      const refusal = refusalOf(state);
      const reason = reasonOf(state);
      return (
        <>
          {reason ? (
            <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{reason}</p>
          ) : null}
          {refusal === "not-let-in" || refusal === "pairing-ended" ? (
            <KeyHelp state={state} name={name} />
          ) : null}
          {state.reason === "not-listed" ? null : <Retry id={state.machine} refusal={refusal} />}
        </>
      );
    }
    case "not-installed":
      return (
        <>
          {text.advice && !installFailed ? <p className="text-muted">{text.advice}</p> : null}
          {actions && !installFailed && <Retry id={state.machine} />}
        </>
      );
  }
}
