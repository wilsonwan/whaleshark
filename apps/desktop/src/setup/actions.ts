import { randomBytes } from "node:crypto";
import type { ServerRelease } from "@whaleshark/server-release";
import { isReleaseVersion, releaseKind } from "../../../../scripts/release-manifest";
import type { InstallResult } from "../carried-server";
import type { AttemptKind } from "../server-connection";
import type { CarrierDeps, CommandQueue } from "../ssh/carrier";
import type { LinuxHere } from "../wsl/local";
import type { ServerConnection } from "../server-connection";
import { gone, type MachineRegistry } from "../ssh/machines";
import { localName } from "../server-state";
import { plainText } from "../ssh/text";
import {
  checkChange,
  compare,
  version,
  cpu,
  localVersions,
  noRelease,
  ownReport,
  outdatedBuild,
  parseProbe,
  remoteReport,
  report,
  tooOld,
  type Report,
} from "./probe";
import type { LeftVersion } from "./left-version";
import { rollbackResult, type Preview } from "./rollback";
import { localRollback, runRemote, SetupError, type Step, type Local, type RemoteRun } from "./run";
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
} from "./scripts";

export type Reply = InstallResult & {
  report?: Report;
  preview?: Preview;
  /** An update that the app began by itself failed, and `follow` with `again` tries it once more. */
  again?: true;
  details?: string;
};
export type Progress = {
  machine: string;
  step: Step;
  waiting?: boolean;
  /** Set for each step of an install on another computer. */
  installing?: true;
  /** The install has not begun to change that computer. */
  cancellable?: boolean;
  report?: Report;
  /** The app began this by itself. */
  automatic?: true;
};
type Target = NonNullable<ReturnType<MachineRegistry["target"]>>;
type Remote = Omit<RemoteRun, "signal" | "progress">;
interface Options extends Local {
  registry: MachineRegistry;
  commands: { get(connection: ServerConnection): CommandQueue | undefined };
  release?: ServerRelease;
  local?: { version: string; install: () => Promise<InstallResult> };
  /** The server of this computer runs in a Linux system of Windows. */
  linux?: Pick<LinuxHere, "restart" | "forget" | "drive">;
  /** Without it, the server of this computer is never updated by itself. */
  left?: Pick<LeftVersion, "is" | "leave">;
}
type Action =
  | "probe"
  | "install"
  | "update"
  | "follow"
  | "cancelUpdate"
  | "cancelInstall"
  | "rollbackPreview"
  | "rollback"
  | "enableLinger"
  | "enableSystemd"
  | "localInstall";
type Request = {
  action: Action;
  kind: AttemptKind;
  when?: "now" | "idle";
  confirmed?: boolean;
  /** The person was told that a service there will be replaced. */
  replace?: boolean;
};
type Waiting = "cancel" | "now" | "elapsed";
interface Job {
  target: Target;
  request: Request;
  result: Promise<Reply>;
  progress: Progress;
  signal: AbortSignal;
  /** Set until an install on another computer begins to change it. */
  stop?: AbortController;
  cancelled?: boolean;
  wake?: (why: Waiting) => void;
  report?: Report;
}

const cancelled = { ok: true as const };
const stageProblems: Partial<Record<Step, string>> = {
  download: "The server could not be downloaded.",
  verify: "The download was damaged.",
  unpack: "The download could not be unpacked.",
};
const stopped: ReadonlySet<string> = new Set(["not-running", "not-installed"]);

class IdleChanged extends SetupError {}

function fail(message: string): Reply {
  return { ok: false, message: plainText(message).slice(0, 4000) };
}
const tooFull = (place: string, free: number) =>
  `${place} is too full. The server needs ${neededFree / 1024} MB free there, and only ${Math.floor(free / 1024)} MB are. Make room, then try again.`;

function idleProblem({ name, connection }: Target) {
  return connection.directory.activity === "busy"
    ? `A session is working on ${name}. Update when it finishes.`
    : `The app cannot tell whether ${name} is idle.`;
}

function wait(job: Job) {
  const {
    connection: { directory },
    signal,
  } = job.target;
  return new Promise<Waiting>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function changed() {
      clearTimeout(timer);
      if (directory.activity === "idle") timer = setTimeout(() => finish("elapsed"), 60000);
    }
    const off = directory.onChange(changed);
    const abort = () => finish("cancel");
    function finish(why: Waiting) {
      off();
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
  #previews = new WeakMap<AbortSignal, { plan: Preview; state: Target["connection"]["state"] }>();
  progress: (event: Progress) => void = () => {};
  constructor(options: Options) {
    this.#options = options;
  }

  jobs() {
    return [...this.#jobs.values()]
      .filter((job) => !job.target.signal.aborted)
      .map((job) => job.progress);
  }

  async invoke(action: unknown, id: unknown, ...args: unknown[]): Promise<Reply> {
    if (typeof id !== "string" || !/^(local|[a-f0-9]{12})$/.test(id)) return fail(gone);
    const target = this.#options.registry.target(id);
    if (!target) return fail(gone);
    const invalid = fail("Invalid setup request.");
    const { local, linux } = this.#options;
    if (id === "local" && !local && !linux) return invalid;
    if (action === "resume" && !args.length) {
      const job = this.#jobs.get(id);
      if (job?.target.signal === target.signal) return job.result;
      return this.#start(target, { action: "probe", kind: "background" });
    }
    const [when, confirmed] = args;
    if (action === "follow") {
      if (id !== "local" || args.length > 1 || (when !== undefined && when !== "again"))
        return invalid;
      const running = this.#jobs.get(id);
      if (running && !running.target.signal.aborted) return { ok: true };
      if (!this.#follows(target, when === "again")) return { ok: true };
      return this.#start(target, { action, kind: "background", when: "idle" });
    }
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
    if (
      args.length ||
      (action !== "probe" &&
        action !== "install" &&
        action !== "enableLinger" &&
        action !== "enableSystemd" &&
        action !== "rollbackPreview" &&
        action !== "rollback" &&
        action !== "cancelUpdate" &&
        action !== "cancelInstall")
    )
      return invalid;
    if (this.#carried(id) && (action === "install" || action === "enableLinger")) return invalid;
    if (action === "enableSystemd" && !this.#linux(id)) return invalid;
    return this.#start(target, { action, kind: "person" });
  }
  /** The app carries this computer's server, and installs it without a download. */
  #carried(id: string) {
    return id === "local" && !!this.#options.local;
  }
  #linux(id: string) {
    return id === "local" ? this.#options.linux : undefined;
  }
  /** Whether the app carries a newer release of the same kind than the release that runs here. */
  #follows({ connection: { state } }: Target, again: boolean) {
    const { local, release, left } = this.#options;
    const carried = local?.version ?? release?.version;
    if (!left || !carried || state.state !== "connected") return false;
    const running = state.server.version;
    return (
      isReleaseVersion(running) &&
      isReleaseVersion(carried) &&
      releaseKind(running) === releaseKind(carried) &&
      compare(running, carried) < 0 &&
      (again || !left.is(carried))
    );
  }
  localInstall() {
    const target = this.#options.registry.target("local");
    if (!target || !this.#options.local) return Promise.resolve(fail(gone));
    return this.#start(target, { action: "localInstall", kind: "person" });
  }
  async #start(target: Target, request: Request): Promise<Reply> {
    const { id, signal, connection, name } = target;
    const { action } = request;
    const job = this.#jobs.get(id);
    if (job && !job.target.signal.aborted) {
      if (job.wake && action === "cancelUpdate") {
        job.wake("cancel");
        return cancelled;
      }
      if (job.progress.installing && action === "cancelInstall") {
        if (!job.stop) return fail(`The server is being set up on ${name}. Wait until it is done.`);
        job.stop.abort();
        return cancelled;
      }
      if (job.wake && request.when === "now" && !request.confirmed) {
        if (connection.directory.activity !== "idle") return fail(idleProblem(target));
        job.wake("now");
        return job.result;
      }
      if (action === "probe" && request.kind === "background" && job.request.action === "probe")
        return job.result;
      return fail(`Setup is already running on ${name}.`);
    }
    if (action === "cancelUpdate") return fail("There is no waiting update.");
    if (action === "cancelInstall") return fail("There is no install to cancel.");
    const step = action === "localInstall" ? "install" : action === "follow" ? "probe" : action;
    const stop = action === "install" && id !== "local" ? new AbortController() : undefined;
    const current: Job = {
      target,
      request,
      progress: stop
        ? { machine: id, step: "probe", installing: true, cancellable: true }
        : { machine: id, step, ...(action === "follow" && { automatic: true }) },
      result: Promise.resolve({ ok: true }),
      signal: stop ? AbortSignal.any([signal, stop.signal]) : signal,
      stop,
    };
    target.signInSignal.addEventListener("abort", () => current.stop?.abort(), { once: true });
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
        if (this.#jobs.get(id) === current) this.#jobs.delete(id);
        if (stop && !signal.aborted) this.#options.registry.added(id);
        return current.report && !signal.aborted ? { ...reply, report: current.report } : reply;
      });
    return current.result;
  }

  #progress(job: Job, step: Step, waiting = false) {
    if (job.target.signal.aborted || job.cancelled) return;
    job.progress = {
      machine: job.target.id,
      step,
      waiting,
      ...(job.request.action === "follow" && { automatic: true }),
      ...(job.progress.installing && {
        installing: true,
        cancellable: !!job.stop,
        report: job.report,
      }),
    };
    this.progress(job.progress);
  }
  #remote(job: Job, options: Remote) {
    const { signal } = job;
    const { connection } = job.target;
    const queue = this.#options.commands.get(connection);
    if (!queue) throw new SetupError(gone);
    signal.throwIfAborted();
    const live = connection.state.state === "connected" && connection.attempting;
    return queue((deps: CarrierDeps, connected) =>
      runRemote(deps, connected, {
        ...options,
        liveOnly: options.liveOnly || live,
        signInSignal: job.target.signInSignal,
        signal,
        guard: () => {
          if (job.cancelled) throw new SetupError("Update cancelled.");
          options.guard?.();
        },
        progress: (step) => {
          if (options.action === "install") job.wake = undefined;
          if (!job.wake) this.#progress(job, step);
        },
      }),
    );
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
    job.report = info;
    return info;
  }
  async #refresh(job: Job, retry?: AttemptKind) {
    if (job.signal.aborted) return;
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
    if (action === "probe") {
      await this.#probe(job, kind);
      return { ok: true };
    }
    if (action === "localInstall") {
      this.#previews.delete(signal);
      if (connection.state.state !== "not-running" || connection.attempting)
        throw new SetupError("The server state changed. Check again.");
      return this.#local(job);
    }
    if (action === "enableSystemd") return this.#systemd(job);
    if (action === "follow") return this.#follow(job);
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
    return this.#change(job);
  }

  /** The report says why nothing was installed on a computer that cannot take the server. */
  async #installThere(job: Job): Promise<Reply> {
    const info = await this.#probe(job, "person");
    if (info.unsupported || info.missing || !info.version) return { ok: true };
    if (info.current) {
      await this.#options.registry.retry(job.target.id, "person");
      return { ok: true };
    }
    if (info.system?.service && !job.request.replace) return { ok: true };
    return this.#change(job, info);
  }

  async #systemd(job: Job): Promise<Reply> {
    const { id } = job.target;
    const linux = this.#linux(id)!;
    const run = (script: string, root = false) =>
      this.#remote(job, { action: "enableSystemd", kind: "person", script, root });
    const { code, output } = await run(enableSystemdScript, true);
    if (code === noSystemd)
      return fail("This Linux system has no systemd at all. Choose another one, such as Ubuntu.");
    if (code) throw output.failure(code, "Could not turn on systemd.");
    const restarted = await linux.restart();
    if (!restarted) return fail("Systemd is on, but Linux did not restart. Restart Windows.");
    const runs = await run(systemdRunsScript);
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

  async #idle(target: Target) {
    const { connection, signal } = target;
    const { directory } = connection;
    const state = connection.state;
    const revision = directory.revision;
    if (state.state !== "connected" || directory.activity !== "idle" || !(await directory.fresh()))
      throw new IdleChanged(idleProblem(target));
    const guard = () => {
      signal.throwIfAborted();
      if (
        connection.state !== state ||
        directory.revision !== revision ||
        directory.activity !== "idle"
      )
        throw new IdleChanged(idleProblem(target));
    };
    guard();
    return guard;
  }

  /** Whether something other than a session goes on there. Undefined when the server cannot tell. */
  async #otherwiseBusy({ connection }: Target): Promise<boolean | undefined> {
    const reply = await connection.request("server.activity", {});
    return reply.outcome === "result" ? (reply.result as { busy: boolean }).busy : undefined;
  }

  /** Brings the server of this computer to the version of the app. */
  async #follow(job: Job): Promise<Reply> {
    const { target } = job;
    const { connection, signal } = target;
    const { state } = connection;
    const info = await this.#probe(job, "background").catch(() => undefined);
    signal.throwIfAborted();
    if (
      !info?.version ||
      state.state !== "connected" ||
      info.current !== state.server.version ||
      info.unsupported ||
      info.missing ||
      info.adds ||
      (await this.#otherwiseBusy(target)) === undefined
    )
      return { ok: true };
    const { version: carried } = info;
    let message = "Could not complete server setup.";
    try {
      const reply = await this.#change(job);
      const current = job.report?.current;
      if (reply.ok && (!current || compare(current, carried) >= 0)) return { ok: true };
      message = reply.message ?? `It still is version ${current}.`;
    } catch (error) {
      if (error instanceof SetupError) message = error.message;
    }
    signal.throwIfAborted();
    this.#options.left!.leave(carried);
    return {
      ok: false,
      message: `The server on this computer was not updated to ${carried}.`,
      details: message,
      again: true,
    };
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
    const kind = request.action === "follow" ? "background" : "person";
    if (!this.#carried(id) && !this.#options.release) return fail(noRelease);
    const original = connection.state;
    const exception = tooOld(original);
    const waitForIdle = request.when === "idle";
    if (exception !== !!request.confirmed || (exception && (!update || waitForIdle)))
      return fail("The version problem changed. Check again before updating.");
    if (update && !exception && !waitForIdle && connection.directory.activity !== "idle")
      return fail(idleProblem(target));
    const info = checked ?? (await this.#probe(job, kind));
    checkChange(info, connection.state, update);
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
        if (code || !output.completeStage)
          throw output.failure(
            code,
            `${stageProblems[output.failedStep ?? output.step] ?? `The program folder on ${name} cannot be used.`} Nothing was installed.`,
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
    if (update || original.state === "connected" || connection.state.state === "connected")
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
    const automatic = job.request.action === "follow";
    let ready = automatic && (await connection.directory.fresh());
    for (;;) {
      let why: Waiting = "elapsed";
      if (!ready) {
        const wake = wait(job);
        this.#progress(job, "update", true);
        why = await wake;
      }
      ready = false;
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
        const latest = await this.#probe(job, "background", true);
        if (job.cancelled) return cancelled;
        if (state !== connection.state || revision !== connection.directory.revision)
          throw new IdleChanged(idleProblem(target));
        const carried = latest.version!;
        if (
          [state.server.version, latest.current].some((v) => version(v) && compare(v, carried) >= 0)
        )
          return cancelled;
        checkChange(latest, state, true);
        if (staged.system && latest.system && cpu(staged.system.arch) !== cpu(latest.system.arch))
          return fail("The computer changed. Check again before updating.");
        if (automatic && why !== "now" && (await this.#otherwiseBusy(target)) !== false)
          throw new IdleChanged(idleProblem(target));
        const guard = await this.#idle(target);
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
          kind: waitForIdle ? "background" : "person",
          script: install!,
          guard,
          liveOnly: waitForIdle || (!request.confirmed && request.action !== "install"),
        });
        if (!code) return;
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
      connects = request.action === "install" && id !== "local" ? "person" : "background";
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
