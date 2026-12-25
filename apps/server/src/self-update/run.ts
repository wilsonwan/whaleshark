import { readCurrent, prepareInstall, type RunningBundle } from "../bundle/install.ts";
import { checkServer } from "../check.ts";
import { runRollback } from "../rollback.ts";
import { programDir, ServiceManager, type ServiceContext } from "../service.ts";
import { unitName } from "../unit.ts";
import {
  JobFiles,
  newerThan,
  removeUpdate,
  writeResult,
  type UpdateJob,
  type UpdateOutcome,
} from "./job.ts";
import type { Work } from "./work.ts";

export interface UpdateTimes {
  lookMs: number;
  /** How long nothing may run before an update that waited, or began by itself, goes on. */
  quietMs: number;
  /** How long a server on which nothing else runs waits for an agent to end a step. */
  stepMs: number;
  /** How long no server may run before that counts as idle, and not as a restart. */
  stoppedMs: number;
  /** How long a server may leave the question unanswered. */
  silentMs: number;
  /** The most time the new server has to answer, with the backup and change of its database. */
  startMs: number;
  /** How long the new server must go on after its first answer. */
  steadyMs: number;
  /** How long the server before has to answer again. */
  backMs: number;
}

export const updateTimes: UpdateTimes = {
  lookMs: 2_000,
  quietMs: 60_000,
  stepMs: 60_000,
  stoppedMs: 10_000,
  silentMs: 5 * 60_000,
  startMs: 10 * 60_000,
  steadyMs: 5_000,
  backMs: 60_000,
};

/** How often systemd may start the new server again before it counts as one that crashes. */
const maxRestarts = 3;

export interface UpdateParts {
  context: ServiceContext;
  job: UpdateJob;
  bundle: RunningBundle;
  /** The entry file of the bundle. */
  entry: string;
  socketPath: string;
  work: { look(): Promise<Work>; close(): void };
  times: UpdateTimes;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

type End = { outcome: UpdateOutcome; problem?: string } | "dropped";

/**
 * Waits until nothing runs on the server, installs the bundle and checks that the new server
 * answers. When it does not, goes back to the version before. Leaves only the result. A run that
 * was cut off, such as by a restart of the computer, goes on when it is called again.
 */
export async function runUpdate(parts: UpdateParts): Promise<void> {
  const files = new JobFiles(parts.context, parts.job);
  if (!files.current) return;
  let end: End;
  try {
    end = await update(parts, files);
  } finally {
    parts.work.close();
  }
  const { context, job, log } = parts;
  if (end === "dropped") log(`Dropped the update to ${job.version}`);
  else {
    log(`The update to ${job.version}: ${end.outcome}. ${end.problem ?? ""}`.trimEnd());
    writeResult(context, end.outcome, job.version, log, end.problem);
  }
  removeUpdate(context, job.dir);
}

async function update(parts: UpdateParts, files: JobFiles): Promise<End> {
  const { context, job } = parts;
  const { undoing } = files;
  if (undoing !== undefined) return undo(parts, files, undoing);
  if (files.verdict === "install") {
    if (installedVersion(context) === job.version) return check(parts, files);
    files.releaseInstall();
  }
  let waited = job.by === "itself";
  for (;;) {
    const running = installedVersion(context);
    if (running === job.version) return { outcome: "done" };
    if (running !== undefined && newerThan(running, job.version)) return "dropped";
    const end = await waitUntilIdle(parts, files, waited);
    if (end !== "ready") return end;
    const errors: string[] = [];
    const quiet = { ...context, err: (line: string) => errors.push(line) };
    const step = prepareInstall(quiet, parts.bundle);
    const problem = () => errors.at(-1) ?? "The server could not be installed.";
    if (typeof step === "number") return { outcome: "failed", problem: problem() };
    if (!files.hurried) {
      const seen = await parts.work.look();
      waited = true;
      if (turnedOff(job, seen) || (seen.kind !== "idle" && seen.kind !== "stopped")) continue;
    }
    if (running !== undefined) files.from = running;
    if (!files.claimInstall()) return { outcome: "cancelled" };
    files.setState("install");
    parts.work.close();
    const code = step();
    await signalsSeen();
    return code === 0 ? check(parts, files) : undo(parts, files, problem());
  }
}

/** Lets a stop of the computer that cut the install off end this process, and not count as a failure. */
function signalsSeen(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function turnedOff(job: UpdateJob, seen: Work): boolean {
  return job.by === "itself" && "updateByItself" in seen && seen.updateByItself === false;
}

function installedVersion(context: ServiceContext): string | undefined {
  try {
    return readCurrent(programDir(context))?.target;
  } catch {
    return undefined;
  }
}

async function waitUntilIdle(
  parts: UpdateParts,
  files: JobFiles,
  waited: boolean,
): Promise<"ready" | End> {
  const { job, times, work, now, sleep } = parts;
  files.setState("wait");
  files.started();
  let quietSince = now();
  let kind: Work["kind"] | undefined;
  let kindSince = now();
  for (;;) {
    if (files.verdict === "cancel") return { outcome: "cancelled" };
    if (files.hurried) return "ready";
    const seen = await work.look();
    if (seen.kind !== kind) {
      kind = seen.kind;
      kindSince = now();
    }
    const lasted = now() - kindSince;
    if (turnedOff(job, seen)) return "dropped";
    switch (seen.kind) {
      case "idle": {
        const quiet = (waited ? times.quietMs : 0) + (seen.midStep ? times.stepMs : 0);
        if (now() - quietSince >= quiet) return "ready";
        break;
      }
      case "stopped":
        if (lasted >= times.stoppedMs) return "ready";
        break;
      case "incompatible":
        return {
          outcome: "failed",
          problem: "The server there is too old to say whether something runs.",
        };
      case "silent":
        if (lasted >= times.silentMs)
          return { outcome: "failed", problem: "The server there does not answer." };
        quietSince = now();
        break;
      case "busy":
        waited = true;
        quietSince = now();
    }
    await sleep(times.lookMs);
  }
}

/** Whether the server of `version` answers, and goes on for a while after its first answer. */
async function starts(
  { context, socketPath, times, now, sleep }: UpdateParts,
  version: string,
  withinMs: number,
): Promise<string | undefined> {
  const manager = new ServiceManager(context);
  const until = now() + withinMs;
  let steady: { pid: string; since: number } | undefined;
  for (;;) {
    const [pid = "", state = "", restarts = ""] = ["MainPID", "ActiveState", "NRestarts"].map(
      (name) => manager.systemctl("show", `--property=${name}`, "--value", unitName).stdout.trim(),
    );
    if (state === "failed" || Number(restarts) >= maxRestarts)
      return `Server ${version} stopped right after its start.`;
    const answer = await checkServer(socketPath);
    const right = answer.kind === "answers" && answer.hello.app.version === version;
    if (!right) steady = undefined;
    else if (steady?.pid !== pid) steady = { pid, since: now() };
    else if (now() - steady.since >= times.steadyMs) return undefined;
    if (now() >= until) return `Server ${version} did not answer after its start.`;
    await sleep(Math.min(times.lookMs, times.steadyMs));
  }
}

async function check(parts: UpdateParts, files: JobFiles): Promise<End> {
  files.setState("check");
  const problem = await starts(parts, parts.job.version, parts.times.startMs);
  return problem === undefined ? { outcome: "done" } : undo(parts, files, problem);
}

async function undo(parts: UpdateParts, files: JobFiles, problem: string): Promise<End> {
  const { context, job, entry, times } = parts;
  files.undoing = problem;
  files.setState("undo");
  const { from } = files;
  const failed = (more: string): End => ({ outcome: "failed", problem: `${problem} ${more}` });
  if (from === undefined || from === job.version)
    return failed("There is no version before it to go back to.");
  if (installedVersion(context) === job.version) {
    const errors: string[] = [];
    const quiet = { ...context, out: parts.log, err: (line: string) => errors.push(line) };
    const code = await runRollback(entry, quiet, { dryRun: false, json: false, to: from });
    if (code !== 0) {
      const reason = errors.at(-1) ?? "The rollback failed.";
      return failed(
        `It could not go back to ${from}. ${reason} Install the next version when there is one.`,
      );
    }
  } else new ServiceManager(context).systemctl("start", unitName);
  const back = await starts(parts, from, times.backMs);
  return failed(back ?? `It went back to ${from}.`);
}
