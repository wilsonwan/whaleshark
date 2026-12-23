import { compareVersions, parseVersion } from "@whaleshark/protocol";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  stepNames,
  type Desktop,
  type SetupReply,
  type SetupReport,
  type Progress,
} from "../desktop/desktop";
import { localMachine, type ServerState } from "../desktop/server";
import { useMachines } from "../machines/context";
import { inSentence, useMachineName } from "../machines/name";
import type { MachineSummary } from "../machines/interface";
import { SetupDialog, type Change, type Choice } from "../machines/SetupDialog";
import { formatSize } from "../dictation/display";
import { useConnection, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { sideToUpdate } from "./status";

interface Row {
  info?: SetupReport;
  needsProbe?: boolean;
  result?: SetupReply;
  progress?: Progress;
  /** The last install on another computer failed, and the person did not dismiss it. */
  installFailed?: boolean;
}
interface Setup {
  desktop: Desktop;
  rows: Record<string, Row>;
  run: (
    id: string,
    step: Progress["step"] | "follow",
    task: () => Promise<SetupReply>,
    automatic?: boolean,
    restored?: Progress,
  ) => void;
  ready: boolean;
  install: (id: string, replace?: boolean) => void;
  control: (id: string, action: "cancel" | "now" | "cancelInstall") => void;
  dismiss: (id: string) => void;
  follow: (again?: "again") => void;
}
const Context = createContext<Setup>({
  desktop: {},
  rows: {},
  ready: false,
  control: () => {},
  install: () => {},
  run: () => {},
  dismiss: () => {},
  follow: () => {},
});
/** Nothing can be asked of this computer's Linux before it is there and ready. */
export const needsLinux = (state: ServerState) =>
  state.state === "not-installed" && (state.reason === "no-linux" || state.reason === "no-systemd");
const isMissing = (state: ServerState) =>
  state.state === "not-installed" && state.reason === "missing";
const route = (m: MachineSummary) => JSON.stringify([m.host, m.port, m.user, m.identityFile]);

export function SetupProvider({ desktop, children }: { desktop: Desktop; children: ReactNode }) {
  const [rows, setRows] = useState<Record<string, Row>>({});
  const { machines } = useMachines();
  const [ready, setReady] = useState(!desktop.setup);
  const routes = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, symbol>());
  const begun = useRef(new Set<string>());
  const patch = useCallback(
    (id: string, change: Partial<Row>) =>
      setRows((all) => ({ ...all, [id]: { ...all[id], ...change } })),
    [],
  );
  const run = useCallback<Setup["run"]>(
    (id, step, task, automatic = false, restored) => {
      if (pending.current.has(id)) return;
      const token = Symbol();
      pending.current.set(id, token);
      patch(id, {
        progress: restored ?? {
          machine: id,
          ...(step === "follow" ? { step: "probe", automatic: true } : { step }),
        },
        ...(!automatic && { result: undefined, installFailed: false }),
      });
      void task().then((reply) => {
        if (pending.current.get(id) !== token) return;
        pending.current.delete(id);
        setRows((all) => {
          const before = all[id];
          const change =
            step === "update" || step === "install" || (step === "rollback" && !reply.preview);
          const info = reply.report ?? (step === "probe" || change ? undefined : before?.info);
          const needsProbe = !info && (change || !!restored || before?.needsProbe);
          const result =
            automatic && (reply.ok || before?.result?.message) ? before?.result : reply;
          const installFailed =
            step === "install" && id !== localMachine ? !reply.ok : before?.installFailed;
          return { ...all, [id]: { info, result, needsProbe, installFailed } };
        });
      });
    },
    [patch],
  );
  useEffect(
    () =>
      desktop.setup?.onProgress((progress) => {
        if (pending.current.has(progress.machine)) patch(progress.machine, { progress });
      }),
    [desktop, patch],
  );
  useEffect(() => {
    const setup = desktop.setup;
    if (!setup) return;
    let disposed = false;
    void setup.jobs().then((jobs) => {
      if (disposed) return;
      for (const progress of jobs) {
        const { machine } = progress;
        const step = progress.installing ? "install" : progress.step;
        if (progress.automatic) run(machine, "follow", () => setup.resume(machine), true, progress);
        else run(machine, step, () => setup.resume(machine), false, progress);
      }
      setReady(true);
    });
    return () => {
      disposed = true;
    };
  }, [desktop, run]);
  const install = useCallback<Setup["install"]>(
    (id, replace = false) => {
      const setup = desktop.setup;
      if (!setup) return;
      begun.current.add(id);
      run(
        id,
        "install",
        () => (replace ? setup.install(id, "replace") : setup.install(id)),
        false,
        { machine: id, step: "probe", installing: true },
      );
    },
    [desktop, run],
  );
  const control: Setup["control"] = (id, action) => {
    const setup = desktop.setup;
    if (!setup) return;
    const token = pending.current.get(id);
    const task =
      action === "cancelInstall"
        ? setup.cancelInstall(id)
        : action === "cancel"
          ? setup.cancelUpdate(id)
          : setup.update(id, "now");
    void task.then((result) => {
      if (!result.ok && token && pending.current.get(id) === token) patch(id, { result });
    });
  };
  const follow = useCallback<Setup["follow"]>(
    (again) => {
      const setup = desktop.setup;
      if (setup) run(localMachine, "follow", () => setup.follow(localMachine, again), !again);
    },
    [desktop, run],
  );
  const states = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const next = new Map(machines.map((m) => [m.id, route(m)]));
    for (const [id, previous] of routes.current) {
      if (next.get(id) !== previous) {
        pending.current.delete(id);
        states.current.delete(id);
        begun.current.delete(id);
        setRows((all) => {
          const copy = { ...all };
          delete copy[id];
          return copy;
        });
      }
    }
    routes.current = next;
    const setup = desktop.setup;
    if (!setup || !ready) return;
    for (const { id, state, adding } of machines) {
      if (pending.current.has(id)) continue;
      const key =
        state.state === "not-installed"
          ? state.reason
          : state.state === "connected"
            ? "connected-" + state.connection
            : state.state;
      const before = states.current.get(id);
      states.current.set(id, key);
      if (adding) {
        if (isMissing(state) && !begun.current.has(id)) install(id);
        continue;
      }
      if (
        key !== before &&
        (id !== localMachine || desktop.carriedServer || desktop.linux) &&
        (state.state === "incompatible" ||
          (state.state === "not-installed" && !needsLinux(state)) ||
          (state.state === "connected" &&
            (rows[id]?.needsProbe || rows[id]?.info?.current === null)))
      )
        run(id, "probe", () => setup.probe(id, "background"), true);
      else if (key !== before && id === localMachine && state.state === "connected") follow();
    }
  }, [machines, desktop, rows, run, install, follow, ready]);
  return (
    <Context.Provider
      value={{
        desktop,
        rows,
        run,
        ready,
        control,
        install,
        follow,
        dismiss: (id) => patch(id, { result: undefined, installFailed: false }),
      }}
    >
      {children}
    </Context.Provider>
  );
}
export function useDesktop() {
  return useContext(Context).desktop;
}
export function useSetupRows() {
  return useContext(Context).rows;
}
const installStepNames = { ...stepNames, install: "Setting up the server" };

/** The step an install on that computer is at, or is about to begin with. Undefined without one. */
export function useInstallStep(id: string | null | undefined) {
  const progress = useSetupRows()[id ?? ""]?.progress;
  const { desktop } = useContext(Context);
  const { machines } = useMachines();
  const machine = machines.find((m) => m.id === id);
  const due = !!desktop.setup && !!machine?.adding && isMissing(machine.state);
  return progress?.installing || due
    ? installStepNames[progress?.step ?? "probe"] + "…"
    : undefined;
}
export function useInstallFailed(id: string | null) {
  return !!useSetupRows()[id ?? ""]?.installFailed;
}
export function useSetupResult(id = localMachine) {
  const result = useSetupRows()[id]?.result;
  return result?.message ? result : undefined;
}
export function SetupMessage({
  id = localMachine,
  children,
}: {
  id?: string;
  children?: ReactNode;
}) {
  const { dismiss, install, follow } = useContext(Context);
  const result = useSetupResult(id);
  const installFailed = useInstallFailed(id);
  const { machines } = useMachines();
  const connected = machines.find((m) => m.id === id)?.state.state === "connected";
  if (!result) return null;
  return (
    <div className="flex flex-col gap-1.5 text-small">
      <p
        role={result.ok ? "status" : "alert"}
        className="whitespace-pre-line [overflow-wrap:anywhere]"
      >
        {result.message}
      </p>
      {!result.ok && result.details ? (
        <details>
          <summary className="cursor-pointer text-muted">Details</summary>
          <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{result.details}</p>
        </details>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {!result.ok && result.again ? (
          <Button onClick={() => follow("again")}>Try again</Button>
        ) : (
          children
        )}
        {installFailed && !connected ? (
          <Button variant="primary" onClick={() => install(id)}>
            Try again
          </Button>
        ) : null}
        <Button onClick={() => dismiss(id)}>Dismiss</Button>
      </div>
    </div>
  );
}

const upToDate = "Current";

export function offer(info: SetupReport, state: ServerState, name: string) {
  const local = state.machine === localMachine && !info.system;
  const running =
    state.state === "connected" || state.state === "incompatible"
      ? state.server.version
      : undefined;
  const appOlder =
    state.state === "incompatible" &&
    sideToUpdate(state.serverProtocol, state.appProtocol) === "app";
  const exception =
    (state.state === "incompatible" && !appOlder) ||
    (state.state === "not-installed" && state.reason === "old");
  const installed = local ? (running ?? info.current) : info.current;
  const carried = info.version && parseVersion(info.version);
  const newer =
    carried &&
    [running, info.current].some((v) => {
      const parsed = v && parseVersion(v);
      return parsed && compareVersions(parsed, carried) > 0;
    });
  const current = installed && parseVersion(installed);
  const older = exception || (carried && current && compareVersions(current, carried) < 0);
  const starting = state.state === "connecting" && state.starting;
  const install = local ? state.state === "not-running" : !installed && !exception && !starting;
  const unsupported = info.unsupported;
  const message = unsupported
    ? `Not supported. ${unsupported}`
    : appOlder || newer
      ? `The server on ${name} is newer than this app. Update this app.`
      : info.missing
        ? `Missing tools. ${info.missing}`
        : install
          ? running
            ? undefined
            : !local && info.system?.service
              ? `Another Whaleshark server is set up on ${name}. Installing replaces it.`
              : "Not installed"
          : older
            ? "Update available"
            : info.version && current
              ? upToDate
              : undefined;
  const action: Change | undefined =
    !unsupported && !newer && !appOlder && info.version
      ? install
        ? "install"
        : older
          ? "update"
          : undefined
      : undefined;
  return { action, message, exception };
}

function WaitingActions({
  id,
  disabled,
  automatic,
}: {
  id: string;
  disabled: boolean;
  automatic: boolean | undefined;
}) {
  const { control } = useContext(Context);
  return (
    <>
      <span role="status">
        {automatic ? "Updates by itself when nothing is running there" : "Update waiting for idle"}
      </span>
      {automatic ? null : <Button onClick={() => control(id, "cancel")}>Cancel</Button>}
      <Button disabled={disabled} onClick={() => control(id, "now")}>
        Update now
      </Button>
    </>
  );
}

/** What a person can look up about an install. Nothing here has to be read first. */
function InstallDetails({ name, info }: { name: string; info: SetupReport }) {
  return (
    <details>
      <summary className="cursor-pointer text-muted">Details</summary>
      <div className="mt-1.5 flex flex-col gap-1.5 text-muted">
        <p>
          Version {info.version} downloads on {name}
          {info.size ? ` (${formatSize(info.size)})` : ""}.
        </p>
        <p>
          The server usually goes in <code>~/.local/share/whaleshark/server</code>, and its data
          stays in <code>~/.whaleshark</code>. It starts with the computer.
        </p>
      </div>
    </details>
  );
}

function Installing({
  id,
  step,
  name,
  row,
}: {
  id: string;
  step: string;
  name: string;
  row: boolean;
}) {
  const { desktop, rows, control } = useContext(Context);
  const { progress, info: checked } = rows[id] ?? {};
  const info = progress?.report ?? checked;
  return (
    <div className="flex flex-col gap-1.5 text-small [overflow-wrap:anywhere]">
      <div role="status" className="flex flex-col gap-1.5">
        {row ? <p>Installing on {name}…</p> : null}
        <p className="text-muted">{step}</p>
      </div>
      {row && desktop.sshMultiplexing === false ? (
        <p className="text-muted">
          Windows opens a new SSH connection for each step. {name} may ask you to sign in again.
        </p>
      ) : null}
      {info?.version ? <InstallDetails name={name} info={info} /> : null}
      {progress?.cancellable ? (
        <div>
          <Button onClick={() => control(id, "cancelInstall")}>Cancel</Button>
        </div>
      ) : null}
    </div>
  );
}

export function CheckAgain({ id }: { id: string }) {
  const { desktop, rows, run } = useContext(Context);
  const { setup } = desktop;
  if (!setup) return null;
  return (
    <Button disabled={!!rows[id]?.progress} onClick={() => run(id, "probe", () => setup.probe(id))}>
      Check again
    </Button>
  );
}

export function ServerSetup({
  state,
  children,
  row = false,
  brief = false,
}: {
  state: ServerState;
  children?: ReactNode;
  row?: boolean;
  /** Shows only what the person should know or do about the server. */
  brief?: boolean;
}) {
  const { desktop, rows, run, ready, install: installThere } = useContext(Context);
  const fallback = useConnection();
  const id = state.machine ?? "";
  const status = useSourceState()?.machines.find((m) => m.id === id)?.connection ?? fallback;
  const linux = id === localMachine ? desktop.linux : undefined;
  const local = id === localMachine && !linux;
  const machine = useMachines().machines.find((m) => m.id === id);
  const known = useMachineName(id);
  const name = inSentence(id === localMachine ? known! : (machine?.name ?? state.socket));
  const { setup, carriedServer } = desktop;
  const { progress, result, info: checked, installFailed } = rows[id] ?? {};
  const installStep = useInstallStep(id);
  const adding = !!machine?.adding;
  const [dialog, setDialog] = useState<Change>();
  const key = machine ? route(machine) : "";
  const allowed =
    !!id &&
    !!setup &&
    !needsLinux(state) &&
    (!local || (!!carriedServer && !!desktop.server?.install));
  useEffect(() => {
    setDialog(undefined);
    if (ready && row && allowed && !adding)
      run(id, "probe", () => setup!.probe(id, "background"), true);
  }, [row, allowed, key, id, run, setup, ready, adding]);
  if (!allowed || !setup) return children;
  if (installStep) return <Installing id={id} step={installStep} name={name} row={row} />;
  const info = local
    ? { ...checked, current: checked?.current ?? null, version: carriedServer?.version }
    : checked;
  const remote = id !== localMachine;
  const offered = info && offer(info, state, name);
  const { message, exception } = offered ?? {};
  const action =
    offered?.action ?? (remote && !info && !progress && isMissing(state) ? "install" : undefined);
  const syncing =
    status.source === "server" && status.state.machine === id && (!status.live || status.tooOld);
  const hold =
    state.state !== "connected" || syncing || !machine?.activity || machine.activity === "unknown"
      ? `The app cannot tell whether ${name} is idle.`
      : machine.activity === "busy"
        ? `A session is working on ${name}. Update when it finishes.`
        : undefined;
  const waiting = progress?.waiting;
  const offersAgain = !!result && !result.ok && !!result.again;
  const busy = progress ? stepNames[progress.step] + "…" : undefined;
  const choose = (choice: Choice) => {
    if (choice === "rollback") {
      run(id, choice, async () => {
        const reply = await setup.rollback(id);
        if (!reply.preview) setDialog(undefined);
        return reply;
      });
      return;
    }
    setDialog(undefined);
    if (choice === "install") {
      const install = local ? desktop.server?.install : () => setup.install(id);
      if (install) run(id, "install", install);
    } else if (choice === "enableLinger") run(id, choice, () => setup[choice](id));
    else
      run(id, "update", () =>
        choice === "anyway"
          ? setup.update(id, "now", true)
          : setup.update(id, choice === "idle" ? "idle" : "now"),
      );
  };
  const linger = linux ? undefined : info?.system?.linger;
  return (
    <div className="flex flex-col gap-1.5 text-small [overflow-wrap:anywhere] not-has-[button,p]:hidden">
      {message && !offersAgain && !(brief && message === upToDate) ? <p>{message}</p> : null}
      {info?.system && row && !brief ? (
        <p className="text-muted">
          {info.system.os} · {info.system.arch} · {info.system.libc} ·{" "}
          {formatSize(info.system.free * 1024)} free
        </p>
      ) : null}
      {info?.current && !brief ? <p>Installed server {info.current}</p> : null}
      {info && !info.version && !brief ? (
        <p>This build of the app carries no server release.</p>
      ) : null}
      {info?.current && linger === "no" ? (
        <p>The server stops when you log out of {name}.</p>
      ) : null}
      {info?.current && linger === "unknown" ? (
        <p>The server may stop when you log out of {name}.</p>
      ) : null}
      {busy && !waiting ? <p role="status">{busy}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {waiting ? (
          <WaitingActions id={id} disabled={!!hold} automatic={progress.automatic} />
        ) : (
          <>
            {action && !offersAgain && !(action === "install" && installFailed) ? (
              <Button
                variant="primary"
                disabled={!!busy || !!info?.missing}
                onClick={() => {
                  if (action === "install" && remote) installThere(id, info?.system?.service);
                  else setDialog(action);
                }}
              >
                {action === "install"
                  ? "Install the server"
                  : `Update the server to ${info?.version}`}
              </Button>
            ) : null}
            {info?.previous && !exception && !brief ? (
              <Button
                disabled={!!busy}
                onClick={() => {
                  setDialog("rollback");
                  run(id, "rollbackPreview", () => setup.rollbackPreview(id));
                }}
              >
                Roll back to {info.previous}…
              </Button>
            ) : null}
            {info?.current && linger === "no" ? (
              <Button disabled={!!busy} onClick={() => setDialog("enableLinger")}>
                Keep it running
              </Button>
            ) : null}
            {linux || brief ? null : <CheckAgain id={id} />}
          </>
        )}
        {children}
      </div>
      {remote && action === "install" && info ? <InstallDetails name={name} info={info} /> : null}
      {dialog && info && ((dialog !== "update" && dialog !== "install") || dialog === action) ? (
        <SetupDialog
          key={String(exception)}
          action={dialog}
          sshMultiplexing={linux ? undefined : desktop.sshMultiplexing}
          name={name}
          local={local}
          linux={!!linux}
          info={info}
          exception={!!exception}
          hold={dialog === "install" && state.state !== "connected" ? undefined : hold}
          busy={busy}
          preview={result?.preview}
          review={result?.preview ? result.message : undefined}
          failure={result && !result.ok ? result.message : undefined}
          close={() => setDialog(undefined)}
          choose={choose}
        />
      ) : null}
    </div>
  );
}
