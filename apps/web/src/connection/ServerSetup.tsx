import { compareVersions, parseVersion } from "@whaleshark/protocol";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { stepNames, type Desktop, type SetupReport } from "../desktop/desktop";
import { localMachine, type ServerState } from "../desktop/server";
import { useMachines } from "../machines/context";
import { inSentence, useMachineName } from "../machines/name";
import type { MachineSummary } from "../machines/interface";
import { SetupDialog, type Change } from "../machines/SetupDialog";
import { formatSize } from "../dictation/display";
import { useConnection, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { UpdateButton, UpdateState, useUpdateStage } from "./ServerUpdate";
import { InstallTries } from "./install-tries";
import { SetupContext, type Row, type Setup } from "./setup-context";
import { sideToUpdate } from "./status";

/** Nothing can be asked of this computer's Linux before it is there and ready. */
export const needsLinux = (state: ServerState) =>
  state.state === "not-installed" && (state.reason === "no-linux" || state.reason === "no-systemd");
export const isMissing = (state: ServerState) =>
  state.state === "not-installed" && state.reason === "missing";
export function foundInstallation(state: ServerState, info?: SetupReport) {
  return isMissing(state) && !!info?.current && !info.system?.incomplete;
}
function canRepairVersion(info: SetupReport, allowOlder: boolean) {
  if (!info.version || !info.current || info.system?.incomplete) return false;
  if (info.current === info.version) return true;
  const current = parseVersion(info.current);
  const carried = parseVersion(info.version);
  return allowOlder && !!current && !!carried && compareVersions(current, carried) < 0;
}
const wasLost = (state: ServerState) =>
  state.state === "unavailable" || state.state === "needs-person";
/** Nothing that only a person can decide, or that no other try can change, is in the way. */
const mayTryAgain = (row?: Row) => {
  if (row?.installFailed === "replace") return false;
  const info = row?.info;
  return !info || (!!info.version && !info.unsupported && !info.current && !info.system?.service);
};
const longestTimer = 2 ** 31 - 1;
const route = (m: MachineSummary) => JSON.stringify([m.host, m.port, m.user, m.identityFile]);

export function SetupProvider({ desktop, children }: { desktop: Desktop; children: ReactNode }) {
  const [rows, setRows] = useState<Record<string, Row>>({});
  const { machines } = useMachines();
  const [ready, setReady] = useState(!desktop.setup);
  const routes = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, symbol>());
  const tries = useRef(new InstallTries());
  const [turn, setTurn] = useState(0);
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
      if (step === "install") tries.current.begin(id);
      patch(id, {
        progress: restored ?? { machine: id, step },
        ...(!automatic && { result: undefined, installFailed: false }),
      });
      void task().then((reply) => {
        if (pending.current.get(id) !== token) return;
        pending.current.delete(id);
        if (step === "install") tries.current.end(id);
        setRows((all) => {
          const before = all[id];
          const change = step === "install" || (step === "rollback" && !reply.preview);
          const info = reply.report ?? (step === "probe" || change ? undefined : before?.info);
          const needsProbe = !info && (change || !!restored || before?.needsProbe);
          const keepResult = automatic && (reply.ok || before?.result?.message);
          const result = keepResult ? before?.result : reply;
          const probe = automatic ? "automatic" : "manual";
          const failedProbe = keepResult
            ? before?.failedProbe
            : step === "probe" && !reply.ok
              ? probe
              : undefined;
          let installFailed =
            step === "install" && id !== localMachine
              ? !reply.ok && (restored?.replace ? "replace" : true)
              : before?.installFailed;
          if (installFailed === "replace" && info?.system?.service === false) installFailed = true;
          if (installFailed === true && info?.system?.service && canRepairVersion(info, true))
            installFailed = false;
          return { ...all, [id]: { info, result, needsProbe, installFailed, failedProbe } };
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
        run(machine, step, () => setup.resume(machine), false, progress);
      }
      setReady(true);
    });
    return () => {
      disposed = true;
    };
  }, [desktop, run]);
  const install = useCallback<Setup["install"]>(
    (id, how) => {
      const setup = desktop.setup;
      if (!setup) return;
      run(id, "install", () => (how ? setup.install(id, how) : setup.install(id)), false, {
        machine: id,
        step: "probe",
        installing: true,
        replace: how === "replace",
      });
    },
    [desktop, run],
  );
  const cancelInstall = useCallback<Setup["cancelInstall"]>(
    (id) => {
      const token = pending.current.get(id);
      void desktop.setup?.cancelInstall(id).then((result) => {
        if (!result.ok && token && pending.current.get(id) === token) patch(id, { result });
      });
    },
    [desktop, patch],
  );
  const states = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const next = new Map(machines.map((m) => [m.id, route(m)]));
    for (const [id, previous] of routes.current) {
      if (next.get(id) !== previous) {
        pending.current.delete(id);
        states.current.delete(id);
        tries.current.forget(id);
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
      if (
        id !== localMachine &&
        state.state === "connected" &&
        rows[id]?.failedProbe &&
        (key !== before || rows[id]?.failedProbe === "automatic")
      )
        patch(id, { result: undefined, failedProbe: undefined });
      if (adding && state.state !== "not-running") {
        if (wasLost(state) && key !== before) tries.current.lost(id);
        if (isMissing(state) && !tries.current.rest(id) && mayTryAgain(rows[id]))
          install(id, tries.current.has(id) ? "again" : undefined);
        continue;
      }
      if (
        key !== before &&
        (id !== localMachine || desktop.carriedServer || desktop.linux) &&
        (((id !== localMachine || desktop.linux) && state.state === "not-running") ||
          state.state === "incompatible" ||
          (state.state === "not-installed" && !needsLinux(state)) ||
          (state.state === "connected" &&
            (rows[id]?.needsProbe || rows[id]?.info?.current === null)))
      )
        run(id, "probe", () => setup.probe(id, "background"), true);
    }
  }, [machines, desktop, rows, run, install, ready, turn, patch]);
  useEffect(() => {
    const rests = machines
      .filter((m) => m.adding && isMissing(m.state) && mayTryAgain(rows[m.id]))
      .map((m) => tries.current.rest(m.id))
      .filter((rest) => rest > 0 && rest < longestTimer);
    if (!rests.length) return;
    const timer = setTimeout(() => setTurn((count) => count + 1), Math.min(...rests));
    return () => clearTimeout(timer);
  }, [machines, rows, turn]);
  const setup = useMemo(
    (): Setup => ({
      desktop,
      rows,
      run,
      ready,
      cancelInstall,
      install,
      dismiss: (id) => {
        if (rows[id]?.installFailed === "replace") void desktop.setup?.dismissInstall?.(id);
        patch(id, { result: undefined, installFailed: false });
      },
    }),
    [desktop, rows, run, ready, cancelInstall, install, patch],
  );
  return <SetupContext.Provider value={setup}>{children}</SetupContext.Provider>;
}
export function useSetupRows() {
  return useContext(SetupContext).rows;
}
const installStepNames = { ...stepNames, install: "Setting up the server" };

/** The step an install on that computer is at, or is about to begin with. Undefined without one. */
export function useInstallStep(id: string | null | undefined) {
  const row = useSetupRows()[id ?? ""];
  const progress = row?.progress;
  const { desktop } = useContext(SetupContext);
  const { machines } = useMachines();
  const machine = machines.find((m) => m.id === id);
  const due = !row && !!desktop.setup && !!machine?.adding && isMissing(machine.state);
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
  const { dismiss, install } = useContext(SetupContext);
  const result = useSetupResult(id);
  const installFailed = useSetupRows()[id]?.installFailed;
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
      <div className="flex flex-wrap items-center gap-2">
        {children}
        {installFailed && !connected ? (
          <Button
            variant="primary"
            onClick={() => install(id, installFailed === "replace" ? "replace" : undefined)}
          >
            Try again
          </Button>
        ) : null}
        <Button onClick={() => dismiss(id)}>Dismiss</Button>
      </div>
    </div>
  );
}

export const upToDate = "The server is up to date.";
const notInstalled = "Not installed";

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
  const against = (one?: string | null) => {
    const parsed = one && parseVersion(one);
    return carried && parsed ? compareVersions(parsed, carried) : 0;
  };
  const newer = against(running) > 0 || against(info.current) > 0;
  const current = installed && !info.system?.incomplete && parseVersion(installed);
  const older = exception || against(installed) < 0 || against(running) < 0;
  const starting = state.state === "connecting" && state.starting;
  const stopped = state.state === "not-running" || isMissing(state);
  const repair = info.system?.incomplete
    ? installed === info.version && (stopped || state.state === "unavailable")
    : info.system?.service !== undefined &&
      stopped &&
      canRepairVersion(info, state.state === "not-running");
  const repairService = repair && !!info.system?.service && !info.system.incomplete;
  const install = local
    ? state.state === "not-running"
    : repair || (!installed && !exception && !starting);
  const unsupported = info.unsupported;
  const message = unsupported
    ? `Not supported. ${unsupported}`
    : appOlder || newer
      ? exception
        ? `This app has no newer server for ${name}. Update this app.`
        : appOlder || against(running ?? info.current) > 0
          ? `The server on ${name} is newer than this app. Update this app.`
          : undefined
      : info.missing
        ? `Missing tools. ${info.missing}`
        : install
          ? running
            ? undefined
            : repairService
              ? "Repair replaces the service and starts the server."
              : !local && info.system?.service
                ? `Another Whaleshark server is set up on ${name}. Installing replaces it.`
                : notInstalled
          : older
            ? undefined
            : info.version && current && !isMissing(state)
              ? upToDate
              : undefined;
  const action =
    !unsupported && !newer && !appOlder && info.version && install
      ? ("install" as const)
      : undefined;
  return { action, message, exception, repairService };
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
          stays in <code>~/.whaleshark</code>. It usually starts with the computer.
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
  const { desktop, rows, cancelInstall } = useContext(SetupContext);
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
          <Button onClick={() => cancelInstall(id)}>Cancel</Button>
        </div>
      ) : null}
    </div>
  );
}

export function CheckAgain({ id }: { id: string }) {
  const { desktop, rows, run } = useContext(SetupContext);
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
  brief: isBrief = false,
  installLabel = "Install the server",
}: {
  state: ServerState;
  children?: ReactNode;
  row?: boolean;
  /** Shows only what the person should know or do about the server. */
  brief?: boolean;
  installLabel?: string;
}) {
  const { desktop, rows, run, ready, install: installThere } = useContext(SetupContext);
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
  const stage = useUpdateStage(id)?.state;
  const updates = stage === "updating";
  const waiting = stage === "waiting" ? "Cancel the update before rolling back." : undefined;
  const brief = isBrief || updates;
  const key = machine ? route(machine) : "";
  const allowed =
    !!id &&
    !!setup &&
    !needsLinux(state) &&
    (!local || (!!carriedServer && !!desktop.server?.install));
  useEffect(() => {
    setDialog(undefined);
    if (ready && row && allowed && !adding && !updates)
      run(id, "probe", () => setup!.probe(id, "background"), true);
  }, [row, allowed, key, id, run, setup, ready, adding, updates]);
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
  const running =
    state.state === "connected" || state.state === "incompatible" ? state.server.version : null;
  const syncing =
    status.source === "server" && status.state.machine === id && (!status.live || status.tooOld);
  const hold =
    state.state !== "connected" || syncing || !machine?.activity || machine.activity === "unknown"
      ? `The app cannot tell whether ${name} is idle.`
      : machine.activity === "busy"
        ? `An agent is working on ${name}. Try again when it finishes.`
        : undefined;
  const busy = progress ? stepNames[progress.step] + "…" : undefined;
  const choose = (choice: Change) => {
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
    } else run(id, choice, () => setup[choice](id));
  };
  const linger = linux ? undefined : info?.system?.linger;
  return (
    <div className="flex flex-col gap-1.5 text-small [overflow-wrap:anywhere] not-has-[button,p]:hidden">
      {row ? null : <UpdateState id={id} />}
      {message && !(brief && (message === upToDate || message === notInstalled)) ? (
        <p>{message}</p>
      ) : null}
      {info?.current && !info.system?.incomplete && !brief && info.current !== running ? (
        <p>Installed server {info.current}</p>
      ) : null}
      {info && !info.version && (!brief || isMissing(state)) ? (
        <p>This build of the app carries no server release.</p>
      ) : null}
      {info?.current && linger === "no" ? (
        <p>The server stops when you log out of {name}.</p>
      ) : null}
      {info?.current && linger === "unknown" ? (
        <p>The server may stop when you log out of {name}.</p>
      ) : null}
      {busy ? <p role="status">{busy}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        {row ? null : <UpdateButton id={id} variant="primary" />}
        {action && !installFailed ? (
          <Button
            variant="primary"
            disabled={!!busy || !!info?.missing}
            onClick={() => {
              if (remote) installThere(id, info?.system?.service ? "replace" : undefined);
              else setDialog(action);
            }}
          >
            {offered?.repairService ? "Repair" : installLabel}
          </Button>
        ) : null}
        {info?.previous && !info.system?.incomplete && !exception && !brief ? (
          <>
            {waiting && <p>{waiting}</p>}
            <Button
              disabled={!!busy || !!waiting}
              onClick={() => {
                setDialog("rollback");
                run(id, "rollbackPreview", () => setup.rollbackPreview(id));
              }}
            >
              Roll back to {info.previous}…
            </Button>
          </>
        ) : null}
        {info?.current && linger === "no" ? (
          <Button disabled={!!busy} onClick={() => setDialog("enableLinger")}>
            Keep it running
          </Button>
        ) : null}
        {linux || (brief && !(info?.missing && isMissing(state))) ? null : <CheckAgain id={id} />}
        {children}
      </div>
      {remote && action && info ? <InstallDetails name={name} info={info} /> : null}
      {dialog && info && (dialog !== "install" || action) ? (
        <SetupDialog
          action={dialog}
          sshMultiplexing={linux ? undefined : desktop.sshMultiplexing}
          name={name}
          local={local}
          linux={!!linux}
          info={info}
          hold={
            dialog === "rollback"
              ? (waiting ?? hold)
              : dialog === "install" && state.state !== "connected"
                ? undefined
                : hold
          }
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
