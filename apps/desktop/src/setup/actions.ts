import { sessionsGoOnFeature } from "@whaleshark/protocol";
import { randomBytes } from "node:crypto";
import type { ServerRelease } from "@whaleshark/server-release";
import { releaseKind } from "../../../../scripts/release-manifest";
import type { InstallResult } from "../carried-server";
import type { AttemptKind } from "../server-connection";
import type { CarrierDeps, CommandQueue } from "../ssh/carrier";
import type { LinuxHere } from "../wsl/local";
import type { ServerConnection } from "../server-connection";
import { gone, type MachineRegistry } from "../ssh/machines";
import { localName } from "../server-state";
import { plainText } from "../ssh/text";
import {
  canRepair,
  checkChange,
  compare,
  version,
  cpu,
  localVersions,
  noRelease,
  ownReport,
  outdatedBuild,
  mayUpdateByItself,
  parseProbe,
  remoteReport,
  report,
  tooOld,
  type Facts,
  type Report,
} from "./probe";
import type { LeftVersion } from "./left-version";
import { rollbackResult, type Preview } from "./rollback";
import {
  localRollback,
  localScript,
  runRemote,
  SetupError,
  type Step,
  type Local,
  type RemoteRun,
} from "./run";
import {
  enableSystemdScript,
  keepUserScript,
  noSystemd,
  systemdRunsScript,
  toolsScript,
  userIdScript,
} from "../wsl/scripts";
import {
  cannotStart,
  neededFree,
  lingerScript,
  probeScript,
  rollbackScript,
  scripts,
  handOverScript,
  hurryUpdateScript,
  cancelUpdateScript,
  updateCodes,
} from "./scripts";

export type Reply = InstallResult & {
  report?: Report;
  preview?: Preview;
  /** That computer cannot do the update alone, so the app has to stay for it. */
  notTaken?: true;
};
export type Progress = {
  machine: string;
  step: Step;
  waiting?: boolean;
  /** Set for each step of an install on another computer. */
  installing?: true;
  replace?: boolean;
  /** The install has not begun to change that computer. */
  cancellable?: boolean;
  report?: Report;
};
type Target = NonNullable<ReturnType<MachineRegistry["target"]>>;
type Remote = Omit<RemoteRun, "signal" | "progress">;
interface Options extends Local {
  registry: MachineRegistry;
  commands: { get(connection: ServerConnection): CommandQueue | undefined };
  release?: ServerRelease;
  /** `folder` holds the release itself. */
  local?: { version: string; folder?: string; install: () => Promise<InstallResult> };
  /** The server of this computer runs in a Linux system of Windows. */
  linux?: Pick<LinuxHere, "restart" | "forget" | "drive" | "state">;
  left?: Pick<LeftVersion, "leave">;
  localScript?: typeof localScript;
}
type Action =
  | "probe"
  | "install"
  | "update"
  | "look"
  | "handOver"
  | "hurryHanded"
  | "cancelHanded"
  | "cancelUpdate"
  | "cancelInstall"
  | "rollbackPreview"
  | "rollback"
  | "enableLinger"
  | "enableSystemd"
  | "localInstall";
export type ActivityCheck = { revision: number; sessions: string[]; busy?: boolean };
type Request = {
  action: Action;
  kind: AttemptKind;
  updateId?: string;
  checked?: ActivityCheck;
  when?: "now" | "idle";
  confirmed?: boolean;
  /** The person was told that a service there will be replaced. */
  replace?: boolean;
  /** Hands an update over that does not wait until nothing runs there. */
  now?: boolean;
};
type Seen = Pick<Facts, "update" | "result" | "current">;
type Waiting = "cancel" | "now" | "idle";
interface Job {
  linuxSystem?: string;
  target: Target;
  request: Request;
  result: Promise<Reply>;
  progress: Progress;
  signal: AbortSignal;
  /** Set until an install on another computer begins to change it. */
  stop?: AbortController;
  cancelled?: boolean;
  updatePhase?: "installing" | "restarting";
  wake?: (why: Waiting) => void;
  report?: Report;
}

const handedActions: ReadonlySet<Action> = new Set([
  "look",
  "handOver",
  "hurryHanded",
  "cancelHanded",
]);
/** Another action waits for one of these to end, and the page does not hear of them. */
const isQuiet = ({ action, kind }: Request) => handedActions.has(action) && kind === "background";
const changedThere = "The installed server changed. Check again.";
const cancelled = { ok: true as const };
const stageProblems: Partial<Record<Step, string>> = {
  download: "The server could not be downloaded.",
  verify: "The download was damaged.",
  unpack: "The download could not be unpacked.",
};
const stopped: ReadonlySet<string> = new Set(["not-running", "not-installed"]);

class IdleChanged extends SetupError {}
class MissingStage extends Error {}

function fail(message: string): Reply {
  return { ok: false, message: plainText(message).slice(0, 4000) };
}
const tooFull = (place: string, free: number) =>
  `${place} is too full. The server needs ${neededFree / 1024} MB free there, and only ${Math.floor(free / 1024)} MB are. Make room, then try again.`;

function canProceed(connection: ServerConnection, hurry: boolean) {
  const { state, directory } = connection;
  return (
    directory.activity === "idle" ||
    (hurry &&
      directory.activity === "busy" &&
      state.state === "connected" &&
      state.features.includes(sessionsGoOnFeature))
  );
}

function idleProblem({ name, connection }: Target) {
  return connection.directory.activity === "busy"
    ? `An agent is working on ${name}. Update when it finishes.`
    : `The app cannot tell whether ${name} is idle.`;
}

export async function serverBusy(
  connection: ServerConnection,
  unsupported?: boolean,
  confirmingAgents = false,
) {
  const reply = await connection.request("server.activity", {});
  if (reply.outcome === "error" && reply.code === "unknown_method") return unsupported;
  if (reply.outcome !== "result") return;
  const activity = reply.result as { busy: boolean; midStep?: boolean };
  return (!confirmingAgents && activity.midStep) || activity.busy;
}

export async function serverIdle(connection: ServerConnection) {
  return (await serverBusy(connection, false)) === false;
}

function needsSystemd({ connection }: Target) {
  const { state } = connection;
  return state.state === "not-installed" && state.reason === "no-systemd";
}

function checkUpdateProbe(job: Job) {
  const { action } = job.request;
  if (handedActions.has(action) || action === "update") job.target.signInSignal.throwIfAborted();
}

function wait(job: Job) {
  const { connection, signal } = job.target;
  const { directory } = connection;
  return new Promise<Waiting>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    async function poll(current: number) {
      const idle = await serverIdle(connection);
      if (current !== generation) return;
      if (idle) return finish("idle");
      timer = setTimeout(() => void poll(current), 2_000);
    }
    function changed() {
      const isIdle = connection.directory.activity === "idle";
      clearTimeout(timer);
      generation++;
      if (isIdle) void poll(generation);
    }
    const off = directory.onChange(changed);
    const abort = () => finish("cancel");
    function finish(why: Waiting) {
      off();
      generation++;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      job.wake = undefined;
      resolve(why);
    }
    job.wake = finish;
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    changed();
  });
}

export class Setup {
  #options: Options;
  #jobs = new Map<string, Job>();
  #failedReplacements = new WeakMap<AbortSignal, Reply>();
  #previews = new WeakMap<AbortSignal, { plan: Preview; state: Target["connection"]["state"] }>();
  #seen = new WeakMap<AbortSignal, Seen>();
  progress: (event: Progress) => void = () => {};
  /** An update that the app does itself went on or ended, or a computer told of one. */
  changed: (id: string) => void = () => {};
  constructor(options: Options) {
    this.#options = options;
  }

  jobs() {
    const jobs: Progress[] = [];
    for (const { id } of this.#options.registry.list()) {
      const target = this.#options.registry.target(id);
      if (!target) continue;
      const job = this.#jobs.get(id);
      if (job?.target.signal === target.signal && job.progress.installing) jobs.push(job.progress);
      else if (this.#failedReplacements.has(target.signal))
        jobs.push({ machine: id, step: "install", installing: true, replace: true });
      else if (
        job?.target.signal === target.signal &&
        job.request.action !== "update" &&
        !handedActions.has(job.request.action)
      )
        jobs.push(job.progress);
    }
    return jobs;
  }

  async invoke(action: unknown, id: unknown, ...args: unknown[]): Promise<Reply> {
    if (typeof id !== "string" || !/^(local|[a-f0-9]{12})$/.test(id)) return fail(gone);
    const target = this.#options.registry.target(id);
    if (!target) return fail(gone);
    const invalid = fail("Invalid setup request.");
    const { local, linux } = this.#options;
    if (id === "local" && !local && !linux) return invalid;
    if (action === "dismissInstall" && !args.length) {
      this.#failedReplacements.delete(target.signal);
      return { ok: true };
    }
    if (action === "resume" && !args.length) {
      const job = this.#jobs.get(id);
      const failure = this.#failedReplacements.get(target.signal);
      if (failure && !job?.progress.installing) return failure;
      if (job?.target.signal === target.signal) return job.result;
      return this.#start(target, { action: "probe", kind: "background" });
    }
    const [when, confirmed] = args;
    if (action === "update") {
      if (
        args.length > 2 ||
        (when !== "idle" && when !== "now") ||
        (confirmed !== undefined && typeof confirmed !== "boolean") ||
        (when === "idle" && confirmed)
      )
        return invalid;
      return this.#start(target, { action, kind: "person", when, confirmed: confirmed === true });
    }
    if (action === "probe" && args.length === 1 && when === "background")
      return this.#start(target, { action, kind: "background" });
    if (action === "install" && id !== "local" && args.length === 1 && when === "replace")
      return this.#start(target, { action, kind: "person", replace: true });
    if (action === "install" && id !== "local" && args.length === 1 && when === "again")
      return this.#start(target, { action, kind: "background" });
    if (action === "enableSystemd") {
      const [system] = args;
      if (
        args.length !== 1 ||
        typeof system !== "string" ||
        system !== this.#linux(id)?.state.chosen ||
        !needsSystemd(target)
      )
        return invalid;
      return this.#start(target, { action, kind: "person" }, system);
    }
    if (
      args.length ||
      (action !== "probe" &&
        action !== "install" &&
        action !== "enableLinger" &&
        action !== "rollbackPreview" &&
        action !== "rollback" &&
        action !== "cancelUpdate" &&
        action !== "cancelInstall")
    )
      return invalid;
    if (this.#carried(id) && (action === "install" || action === "enableLinger")) return invalid;
    return this.#start(target, { action, kind: "person" });
  }
  /** The app carries this computer's server, and installs it without a download. */
  #carried(id: string) {
    return id === "local" && !!this.#options.local;
  }
  #linux(id: string) {
    return id === "local" ? this.#options.linux : undefined;
  }
  /** The release that this app would install there. */
  carriedVersion(id: string) {
    const { local, release } = this.#options;
    return this.#carried(id) ? local?.version : release?.version;
  }
  /** What that computer told last of an update that it does alone. */
  seen(id: string): Seen | undefined {
    const target = this.#options.registry.target(id);
    return target && this.#seen.get(target.signal);
  }
  /** The update that the app itself does there now. */
  updating(id: string) {
    const job = this.#jobs.get(id);
    if (!job || job.target.signal.aborted || job.request.action !== "update") return;
    if (job.progress.waiting) return "waiting";
    return job.updatePhase ?? "preparing";
  }
  /** Asks what became of an update there, without a prompt. */
  look(id: string) {
    return this.#handed(id, { action: "look", kind: "background" });
  }
  /**
   * Leaves the update to that computer, or joins the one that is there. With `now` it does not wait
   * until nothing runs. A `background` one ends without a word where an update must not begin by
   * itself.
   */
  handOver(id: string, kind: AttemptKind, now = false) {
    return this.#handed(id, { action: "handOver", kind, now });
  }
  hurry(id: string, checked?: ActivityCheck) {
    if (this.updating(id))
      return this.#handed(id, { action: "update", kind: "person", when: "now", checked });
    return this.#handed(id, {
      action: "hurryHanded",
      checked,
      kind: "person",
      updateId: this.seen(id)?.update?.id,
    });
  }
  cancelHanded(id: string) {
    return this.#handed(id, {
      action: "cancelHanded",
      kind: "person",
      updateId: this.seen(id)?.update?.id,
    });
  }
  #handed(id: string, request: Request) {
    const target = this.#options.registry.target(id);
    return target ? this.#start(target, request) : Promise.resolve(fail(gone));
  }
  localInstall() {
    const target = this.#options.registry.target("local");
    if (!target || !this.#options.local) return Promise.resolve(fail(gone));
    return this.#start(target, { action: "localInstall", kind: "person" });
  }
  async #start(
    target: Target,
    request: Request,
    linuxSystem = this.#linux(target.id)?.state.chosen ?? undefined,
  ): Promise<Reply> {
    const { id, signal, connection, name } = target;
    const { action } = request;
    if (action === "hurryHanded" || request.now || request.when === "now") {
      const { directory } = connection;
      request.checked ??= { revision: directory.revision, sessions: directory.busySessions };
    }
    let job = this.#jobs.get(id);
    while (
      job &&
      !job.target.signal.aborted &&
      (isQuiet(job.request) || (handedActions.has(action) && job.request.action === "probe"))
    ) {
      await job.result;
      job = this.#jobs.get(id);
    }
    if (job && !job.target.signal.aborted) {
      if (job.wake && action === "cancelUpdate") {
        job.wake("cancel");
        return cancelled;
      }
      if (job.progress.installing && action === "cancelInstall") {
        if (!job.stop) return fail(`The server is being set up on ${name}. Wait until it is done.`);
        job.stop.abort();
        this.#options.registry.added(id);
        return cancelled;
      }
      if (job.wake && request.when === "now" && !request.confirmed) {
        if (!canProceed(connection, true)) return fail(idleProblem(target));
        job.request.checked = request.checked;
        job.wake("now");
        return job.result;
      }
      if (action === "probe" && request.kind === "background" && job.request.action === "probe")
        return job.result;
      return fail(`Setup is already running on ${name}.`);
    }
    if (action === "cancelUpdate") return fail("There is no waiting update.");
    if (action === "cancelInstall") return fail("There is no install to cancel.");
    const step =
      action === "localInstall"
        ? "install"
        : handedActions.has(action)
          ? "probe"
          : (action as Step);
    const stop = action === "install" && id !== "local" ? new AbortController() : undefined;
    const current: Job = {
      linuxSystem,
      target,
      request,
      progress: stop
        ? {
            machine: id,
            step: "probe",
            installing: true,
            replace: request.replace,
            cancellable: true,
          }
        : { machine: id, step },
      result: Promise.resolve({ ok: true }),
      signal: stop ? AbortSignal.any([signal, stop.signal]) : signal,
      stop,
    };
    const cancel = () => current.stop?.abort();
    if (stop) target.signInSignal.addEventListener("abort", cancel, { once: true });
    this.#jobs.set(id, current);
    current.result = Promise.resolve()
      .then(async () => {
        signal.throwIfAborted();
        connection.directory.watch();
        const reply = await this.#execute(current);
        return signal.aborted ? fail(gone) : reply;
      })
      .catch((error: unknown) => {
        if (signal.aborted) return fail(gone);
        if (current.signal.aborted) return cancelled;
        return fail(
          error instanceof SetupError ? error.message : "Could not complete server setup.",
        );
      })
      .then((reply: Reply) => {
        if (stop) target.signInSignal.removeEventListener("abort", cancel);
        if (this.#jobs.get(id) === current) this.#jobs.delete(id);
        if (stop && !signal.aborted && reply.ok && current.report?.current)
          this.#options.registry.added(id);
        const result =
          current.report && !signal.aborted ? { ...reply, report: current.report } : reply;
        if (stop && !signal.aborted) {
          if (reply.ok) this.#failedReplacements.delete(signal);
          else if (request.replace && current.report?.system?.service !== false)
            this.#failedReplacements.set(signal, result);
        }
        this.changed(id);
        return result;
      });
    return current.result;
  }

  #progress(job: Job, step: Step, waiting = false) {
    if (job.target.signal.aborted || job.cancelled) return;
    if (step === "install") job.updatePhase = "installing";
    job.progress = {
      machine: job.target.id,
      step,
      waiting,
      ...(job.progress.installing && {
        installing: true,
        replace: job.request.replace,
        cancellable: !!job.stop,
        report: job.report,
      }),
    };
    if (!isQuiet(job.request)) this.progress(job.progress);
    this.changed(job.target.id);
  }
  async #checkActivity({ connection }: Target, checked: ActivityCheck) {
    if (checked.busy === undefined || (checked.busy && !checked.sessions.length)) return;
    if ((await serverBusy(connection, false, checked.sessions.length > 0)) !== false)
      throw new IdleChanged("The work changed. Check again.");
  }

  #remote(job: Job, options: Remote) {
    const { signal } = job;
    const { connection } = job.target;
    const queue = this.#options.commands.get(connection);
    if (!queue) throw new SetupError(gone);
    signal.throwIfAborted();
    const live = connection.state.state === "connected" && connection.attempting;
    return queue((deps: CarrierDeps, connected) => {
      if (options.action === "probe") checkUpdateProbe(job);
      const { checked } = job.request;
      return runRemote(deps, connected, {
        ...options,
        beforeLaunch:
          options.guard && checked ? () => this.#checkActivity(job.target, checked) : undefined,
        linuxSystem: job.linuxSystem,
        liveOnly: options.liveOnly || live,
        signInSignal: job.target.signInSignal,
        signal,
        guard: () => {
          if (options.action === "probe") checkUpdateProbe(job);
          if (job.cancelled) throw new SetupError("Update cancelled.");
          options.guard?.();
        },
        progress: (step) => {
          if (options.action === "install") job.wake = undefined;
          if (!job.wake) this.#progress(job, step);
        },
      });
    });
  }
  async #probe(job: Job, kind: AttemptKind, liveOnly = false) {
    const { id, name, signal } = job.target;
    signal.throwIfAborted();
    const read = this.#linux(id) ? ownReport : remoteReport;
    const info = this.#carried(id)
      ? report(localVersions(this.#options), this.#options.local?.version)
      : read(
          name,
          parseProbe(
            await this.#remote(job, {
              action: "probe",
              kind,
              script: probeScript,
              liveOnly,
              beforeInstall: job.request.action === "install" && kind === "person",
            }),
          ),
          this.#options.release,
        );
    signal.throwIfAborted();
    checkUpdateProbe(job);
    job.report = info;
    if (info.system?.service === false) this.#failedReplacements.delete(signal);
    if (info.system) this.#seen.set(signal, info.system);
    return info;
  }

  /** Runs a script of an update there, also on the computer of the app. */
  async #script(job: Job, script: string, kind: AttemptKind, action: "probe" | "handOver") {
    const { id, signal } = job.target;
    const guard =
      action === "handOver" && job.request.checked
        ? await this.#idle(job.target, job.request.checked, true)
        : undefined;
    guard?.();
    if (!this.#carried(id)) return this.#remote(job, { action, kind, script, guard });
    const run = this.#options.localScript ?? localScript;
    return run(this.#options, script, { action, signal, progress: () => {} });
  }

  async #look(job: Job, kind: AttemptKind): Promise<{ info: Report; facts: Facts }> {
    const info = await this.#probe(job, kind);
    const { signal } = job.target;
    const facts = info.system ?? parseProbe(await this.#script(job, probeScript, kind, "probe"));
    signal.throwIfAborted();
    checkUpdateProbe(job);
    this.#seen.set(signal, facts);
    return { info, facts };
  }

  async #handOver(job: Job): Promise<Reply> {
    const { target, request } = job;
    const { id, connection, signal } = target;
    const { kind, now = false } = request;
    const { release, local } = this.#options;
    const person = kind === "person";
    const carried = this.carriedVersion(id);
    if (!carried) return fail(noRelease);
    for (let again = false; ; again = true) {
      const { info, facts } = await this.#look(job, again ? "background" : kind);
      const { state } = connection;
      const there = facts.update;
      if (there && compare(there.version, carried) >= 0) {
        if (now && person) await this.#script(job, hurryUpdateScript(there.id), kind, "handOver");
        return { ok: true };
      }
      if (tooOld(state) && facts.current && compare(facts.current, carried) === 0) {
        if (
          now &&
          facts.current === carried &&
          state.state === "incompatible" &&
          version(state.server.version) &&
          compare(state.server.version, carried) < 0
        )
          return { ok: true, notTaken: true };
        await this.#options.registry.retry(id, kind);
        return { ok: true };
      }
      const isInstalled = state.state === "connected" && facts.current === state.server.version;
      if (
        !person &&
        (!isInstalled ||
          info.unsupported ||
          info.missing ||
          info.adds ||
          !mayUpdateByItself(facts, carried))
      )
        return { ok: true };
      checkChange(info, state, true);
      if (facts.current === carried) return { ok: true, notTaken: true };
      const arch = cpu(facts.arch);
      if (!release || release.version !== carried || !arch) return { ok: true, notTaken: true };
      await this.#checkDrive(id, facts.free);
      await this.#tools(job, info);
      if (this.#linux(id) && facts.linger !== "yes") await this.#keepUser(job).catch(() => {});
      const run = randomBytes(6).toString("hex");
      const by = person ? "person" : "itself";
      const bundle = this.#carried(id) ? local?.folder : undefined;
      const script = handOverScript(release, arch, run, { by, now, replaces: there?.id, bundle });
      const { code, output } = await this.#script(job, script, kind, "handOver");
      if (code === updateCodes.notTaken && (person || !output.error.trim()))
        return { ok: true, notTaken: true };
      if (code === updateCodes.changed) {
        if (again) return fail(changedThere);
        continue;
      }
      if (code) throw output.failure(code, "The computer did not take the update.");
      this.#seen.set(signal, {
        update: { id: run, by, state: "download", version: carried },
        result: facts.result,
        current: facts.current,
      });
      await this.#look(job, "background").catch(() => {});
      return { ok: true };
    }
  }

  async #changeHanded(job: Job): Promise<Reply> {
    const { target, request } = job;
    const id = this.#seen.get(target.signal)?.update?.id;
    if (!id || id !== request.updateId) return fail(changedThere);
    const script =
      request.action === "hurryHanded" ? hurryUpdateScript(id) : cancelUpdateScript(id);
    const { code, output } = await this.#script(job, script, "person", "handOver");
    await this.#look(job, "background").catch(() => {});
    const refused = code === updateCodes.changed || code === updateCodes.tooLate;
    if (code && !refused) throw output.failure(code, "The update there could not be changed.");
    return { ok: true };
  }
  async #refresh(job: Job, retry?: AttemptKind) {
    if (job.signal.aborted) return;
    if (job.request.action === "update" && job.updatePhase === "installing") {
      job.updatePhase = "restarting";
      this.changed(job.target.id);
    }
    if (retry && !job.target.signInSignal.aborted)
      await this.#options.registry.retry(job.target.id, retry);
    job.report = undefined;
    try {
      await this.#probe(job, "background");
    } catch {
      return;
    }
  }

  async #execute(job: Job): Promise<Reply> {
    const {
      target,
      request: { action, kind },
    } = job;
    const { connection, name, signal } = target;
    if (action === "probe" || action === "look") {
      await this.#look(job, kind);
      return { ok: true };
    }
    if (action === "localInstall") {
      this.#previews.delete(signal);
      if (connection.state.state !== "not-running" || connection.attempting)
        throw new SetupError("The server state changed. Check again.");
      return this.#local(job);
    }
    if (action === "enableSystemd") return this.#systemd(job);
    if (action === "handOver") return this.#handOver(job);
    if (action === "hurryHanded" || action === "cancelHanded") return this.#changeHanded(job);
    if (action === "enableLinger") {
      const { code } = await this.#remote(job, { action, kind, script: lingerScript });
      if (code !== 0)
        return fail(
          `${name} needs an administrator for this. Run sudo loginctl enable-linger <user> on ${name}, then press Check again.`,
        );
      await this.#probe(job, "background");
      return { ok: true };
    }
    if (action === "rollbackPreview" || action === "rollback") {
      const previous = this.#previews.get(signal);
      this.#previews.delete(signal);
      if (this.#seen.get(signal)?.update) return fail("Cancel the update before rolling back.");
      if (action === "rollback" && !previous) return fail("Preview the rollback first.");
      if (tooOld(connection.state)) return fail(idleProblem(target));
      const state = connection.state;
      const { preview } = await this.#rollback(job, "rollbackPreview");
      if (!preview || state !== connection.state)
        return fail("The connection changed. Preview the rollback again.");
      if (
        action === "rollbackPreview" ||
        previous?.state !== state ||
        previous.plan.from !== preview.from ||
        previous.plan.to !== preview.to ||
        previous.plan.restoresBackupFrom !== preview.restoresBackupFrom
      ) {
        this.#previews.set(signal, { state, plan: preview });
        return {
          ok: true,
          preview,
          ...(action === "rollback" && {
            message: "The server or rollback plan changed. Review it before rolling back.",
          }),
        };
      }
      const guard = await this.#idle(target);
      const busy = await serverBusy(connection, false);
      guard();
      if (busy !== false) {
        this.#previews.set(signal, previous);
        return {
          ok: true,
          preview,
          message: busy
            ? "Other work is running. Try again when it finishes."
            : idleProblem(target),
        };
      }
      try {
        await this.#starting(target, () => this.#rollback(job, "rollback", guard));
        const carried = this.#options.local?.version ?? this.#options.release?.version;
        if (target.id === "local" && carried) this.#options.left?.leave(carried);
        return { ok: true };
      } finally {
        await this.#refresh(job, "background");
      }
    }
    this.#previews.delete(signal);
    if (action === "install" && target.id !== "local") return this.#installThere(job);
    for (;;) {
      try {
        return await this.#change(job);
      } catch (error) {
        if (!(error instanceof MissingStage)) throw error;
      }
    }
  }

  /** The report says why nothing was installed on a computer that cannot take the server. */
  async #installThere(job: Job): Promise<Reply> {
    const { kind } = job.request;
    const info = await this.#probe(job, kind);
    if (info.unsupported || info.missing || !info.version) return { ok: true };
    if (info.current && !canRepair(info, job.target.connection.state, job.request.replace)) {
      await this.#options.registry.retry(job.target.id, kind);
      return { ok: true };
    }
    if (info.system?.service && !job.request.replace) return { ok: true };
    return this.#change(job, info);
  }

  async #systemd(job: Job): Promise<Reply> {
    const { id } = job.target;
    const linux = this.#linux(id)!;
    const action = "enableSystemd";
    const { code, output } = await this.#remote(job, {
      action,
      kind: "person",
      script: enableSystemdScript,
      root: true,
      guard: () => {
        if (!needsSystemd(job.target))
          throw new SetupError("The server state changed. Check again.");
      },
    });
    if (code === noSystemd)
      return fail("This Linux system has no systemd at all. Choose another one, such as Ubuntu.");
    if (code) throw output.failure(code, "Could not turn on systemd.");
    const restarted = await linux.restart(job.linuxSystem!);
    if (!restarted) return fail("Systemd is on, but Linux did not restart. Restart Windows.");
    const runs = await this.#remote(job, { action, kind: "person", script: systemdRunsScript });
    await this.#options.registry.retry(id, "person");
    return runs.code
      ? fail(
          `Systemd is on, but Linux still starts without it. The WSL of this Windows may be too old: update "Windows Subsystem for Linux" in the Microsoft Store, then try again.`,
        )
      : { ok: true };
  }

  /** The tools the server's download needs, installed as the administrator of that Linux. */
  async #tools(job: Job, { adds, system }: Report) {
    if (!adds || !system || system.packages === "none") return;
    const { code, output } = await this.#remote(job, {
      action: "tools",
      kind: "person",
      script: toolsScript(system.packages, adds),
      root: true,
    });
    if (code) throw output.failure(code, "Could not install the missing tools.");
  }

  /** Without this, Linux may end the server together with the person's last program there. */
  async #keepUser(job: Job) {
    const user = await this.#remote(job, {
      action: "enableLinger",
      kind: "background",
      script: userIdScript,
    });
    const uid = Number(/^(\d{1,10})\n$/.exec(user.output.text)?.[1] ?? 0);
    if (user.code || !uid) return;
    await this.#remote(job, {
      action: "enableLinger",
      kind: "background",
      script: keepUserScript(uid),
      root: true,
    });
  }

  async #rollback(job: Job, action: "rollback" | "rollbackPreview", guard?: () => void) {
    const { id, signal } = job.target;
    const preview = action === "rollbackPreview";
    const result = this.#carried(id)
      ? await localRollback(this.#options, {
          action,
          signal,
          guard,
          progress: (step) => this.#progress(job, step),
        })
      : await this.#remote(job, {
          action,
          kind: job.request.kind,
          script: rollbackScript(preview),
          guard,
          liveOnly: !preview,
        });
    return rollbackResult(result, preview);
  }

  /** Runs a change that ends with the start of the server there. */
  async #starting<T>({ connection }: Target, change: () => Promise<T>): Promise<T> {
    if (!stopped.has(connection.state.state)) connection.expectStart();
    try {
      const result = await change();
      connection.expectStart();
      return result;
    } catch (error) {
      connection.forgetStart();
      throw error;
    }
  }

  async #local(job: Job) {
    job.wake = undefined;
    this.#progress(job, "install");
    const { connection } = job.target;
    if (!stopped.has(connection.state.state)) connection.expectStart();
    const result = await this.#options.local!.install();
    if (!result.ok) connection.forgetStart();
    await this.#refresh(job);
    return result;
  }

  async #idle(target: Target, checked?: ActivityCheck, handed = false) {
    const { connection, signal } = target;
    const { directory } = connection;
    const state = connection.state;
    if (handed && tooOld(state))
      return () => {
        if (connection.state !== state) throw new IdleChanged(idleProblem(target));
      };
    const allowed = () => handed || canProceed(connection, !!checked);
    const revision = directory.revision + (directory.activity === "busy" ? 1 : 0);
    if (
      state.state !== "connected" ||
      !allowed() ||
      (checked && checked.revision !== directory.revision) ||
      !(await directory.fresh())
    )
      throw new IdleChanged(idleProblem(target));
    if (checked && this.#carried(target.id)) await this.#checkActivity(target, checked);
    const guard = () => {
      signal.throwIfAborted();
      if (
        connection.state !== state ||
        directory.revision !== revision ||
        !allowed() ||
        (checked && directory.busySessions.some((id) => !checked.sessions.includes(id)))
      )
        throw new IdleChanged(idleProblem(target));
    };
    guard();
    return guard;
  }

  /** The disk of Linux is a file on a Windows drive, which can be full while that disk is not. */
  async #checkDrive(id: string, freeInLinux: number) {
    const drive = await this.#linux(id)?.drive();
    if (drive && drive.free < neededFree && drive.free <= freeInLinux)
      throw new SetupError(tooFull(`Drive ${drive.letter}: of Windows`, drive.free));
  }

  async #change(job: Job, checked?: Report): Promise<Reply> {
    const { target, request } = job;
    const { id, connection, signal, name } = target;
    const update = request.action !== "install";
    const { kind } = request;
    if (!this.#carried(id) && !this.#options.release) return fail(noRelease);
    const original = connection.state;
    const exception = tooOld(original);
    const waitForIdle = request.when === "idle";
    if (exception !== !!request.confirmed || (exception && (!update || waitForIdle)))
      return fail("The version problem changed. Check again before updating.");
    if (update && !exception && !waitForIdle && connection.directory.activity !== "idle")
      return fail(idleProblem(target));
    const info = checked ?? (await this.#probe(job, kind));
    checkChange(info, connection.state, update, request.replace);
    let install: string | undefined;
    let installIfStopped: string | undefined;
    if (info.system) {
      const release = this.#options.release!;
      const nightly = releaseKind(release.version) === "nightly";
      const pair = scripts(
        release,
        cpu(info.system.arch)!,
        randomBytes(6).toString("hex"),
        undefined,
        nightly,
      );
      try {
        await this.#checkDrive(id, info.system.free);
        await this.#tools(job, info);
        const { output, code } = await this.#remote(job, {
          action: "stage",
          kind,
          script: pair.stage,
        });
        const space = /^SPACE (\d+) (.+)$/m.exec(output.text);
        if (code && space)
          throw new SetupError(
            this.#linux(id)
              ? tooFull("Linux on this computer", Number(space[1]))
              : `${name} needs 700 MiB free in ${space[2]}; it has ${space[1]} KiB.`,
          );
        if (code && nightly && /^MISSING$/m.test(output.text)) throw new SetupError(outdatedBuild);
        const failed = output.failedStep ?? output.step;
        if (code || !output.completeStage)
          throw output.failure(
            code,
            `${stageProblems[failed] ?? `The program folder on ${name} cannot be used.`} Nothing was installed.${failed === "download" ? ` Check that ${name} can reach github.com.` : ""}`,
          );
        install = pair.install;
        installIfStopped = pair.installIfStopped;
      } catch (error) {
        await this.#refresh(job);
        throw error;
      }
    }
    const checkVersion = () => {
      signal.throwIfAborted();
      if (connection.attempting || connection.state !== original || !tooOld(connection.state))
        throw new SetupError("The version problem changed. Check again before updating.");
    };
    if (waitForIdle) return this.#scheduled(job, info, install);
    if (exception) return this.#install(job, install, checkVersion);
    if (update) {
      if (connection.directory.activity === "busy") {
        request.when = "idle";
        return this.#scheduled(job, info, install);
      }
      const guard = await this.#idle(target);
      if (!(await serverIdle(connection))) {
        request.when = "idle";
        return this.#scheduled(job, info, install);
      }
      return this.#install(job, install, guard);
    }
    if (original.state === "connected" || connection.state.state === "connected")
      return this.#install(job, install, await this.#idle(target));
    return this.#install(job, installIfStopped, () => {
      if (
        connection.state.state === "connected" ||
        connection.state.state === "incompatible" ||
        tooOld(connection.state)
      )
        throw new SetupError("The server state changed. Check again.");
    });
  }

  async #scheduled(job: Job, staged: Report, install?: string): Promise<Reply> {
    const { target } = job;
    const { connection, signal } = target;
    for (;;) {
      const wake = wait(job);
      this.#progress(job, "update", true);
      const why = await wake;
      if (why === "cancel") return cancelled;
      const state = connection.state;
      const revision = connection.directory.revision;
      const cancel = new Promise<Reply>((resolve) => {
        job.wake = (request) => {
          if (request === "cancel") {
            job.cancelled = true;
            resolve(cancelled);
          }
        };
      });
      const attempt = async () => {
        if (state.state !== "connected") throw new IdleChanged(idleProblem(target));
        const current = this.#options.registry.target(target.id);
        if (!current?.active || current.signal !== signal || current.connection !== connection)
          return cancelled;
        job.target = current;
        const latest = await this.#probe(job, "background", true);
        if (job.cancelled) return cancelled;
        if (state !== connection.state || revision !== connection.directory.revision)
          throw new IdleChanged(idleProblem(target));
        const carried = latest.version!;
        if (
          (version(state.server.version) && compare(state.server.version, carried) >= 0) ||
          (latest.current !== carried &&
            version(latest.current) &&
            compare(latest.current, carried) >= 0)
        )
          return cancelled;
        checkChange(latest, state, true);
        if (staged.system && latest.system && cpu(staged.system.arch) !== cpu(latest.system.arch))
          return fail("The computer changed. Check again before updating.");
        if (why !== "now") job.request.checked = undefined;
        const guard = await this.#idle(target, job.request.checked);
        if (why !== "now" && !(await serverIdle(connection)))
          throw new IdleChanged(idleProblem(target));
        if (job.cancelled) return cancelled;
        return this.#install(job, install, guard);
      };
      try {
        return await Promise.race([attempt(), cancel]);
      } catch (error) {
        const lost =
          job.wake && (state !== connection.state || revision !== connection.directory.revision);
        if (signal.aborted || (!lost && !(error instanceof IdleChanged))) throw error;
      } finally {
        job.wake = undefined;
      }
    }
  }

  async #install(job: Job, install: string | undefined, guard: () => void): Promise<Reply> {
    const {
      target: { id, name },
      request,
    } = job;
    guard();
    job.signal.throwIfAborted();
    job.stop = undefined;
    if (this.#carried(id)) return this.#local(job);
    const where = name === localName ? "this computer" : name;
    const waitForIdle = request.when === "idle";
    let connects: AttemptKind | undefined;
    try {
      await this.#starting(job.target, async () => {
        const { code, output } = await this.#remote(job, {
          action: "install",
          kind: waitForIdle ? "background" : request.kind,
          script: install!,
          guard,
          liveOnly: waitForIdle || (!request.confirmed && request.action !== "install"),
        });
        if (!code) return;
        if (waitForIdle && code === updateCodes.missingStage) {
          job.updatePhase = undefined;
          throw new MissingStage();
        }
        const reasons: Record<number, string> = {
          1: `The server could not be started on ${where}.`,
          2: "The installer rejected the command.",
          4: `The program folder on ${where} cannot be used.`,
          5: `Cannot replace the service on ${where}.`,
          8: `${name} already runs a newer server.`,
          [cannotStart]: `The server cannot start on ${where}, so nothing was installed.`,
        };
        throw output.failure(
          code,
          reasons[code] ?? `The server could not be installed on ${where}.`,
        );
      });
      connects = request.action === "install" && id !== "local" ? request.kind : "background";
      const linux = this.#linux(id);
      if (linux) {
        linux.forget();
        if (job.report?.system?.linger !== "yes") await this.#keepUser(job).catch(() => {});
      }
    } finally {
      if (!job.wake && !job.cancelled) await this.#refresh(job, connects);
    }
    return { ok: true };
  }
}
