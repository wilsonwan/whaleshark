import { errorCode, maxPathLength, type GitAutoPullStatus } from "@whaleshark/protocol";
import { lstat, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isSystemError } from "./exit.ts";
import { indexToken } from "./git-move-scratch.ts";
import { configValue, currentBranch, remoteNames } from "./git-remote.ts";
import type { RunGit } from "./git-run.ts";
import { maxStatusOutputBytes, operationFiles } from "./git-status.ts";
import {
  maxSmallOutputBytes,
  outputLines,
  refCommit,
  type Repository,
  type Run,
} from "./git-target.ts";
import type { GitTargets } from "./git-target.ts";
import { authenticationMessage, remoteTimeLimitMs, type GitWriteSlots } from "./git-write.ts";
import { MethodError } from "./method-error.ts";
import type { Projects, StoredProject } from "./projects.ts";
import type { Sessions } from "./sessions.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  clock: SessionClock;
  runGit: RunGit;
  targets: GitTargets;
  slots: GitWriteSlots;
  sessions: Pick<Sessions, "protectSource">;
  projects: Projects;
  enabled: () => boolean;
}

type Reason = NonNullable<GitAutoPullStatus["reason"]>;
type Scene = { run: Run; repository: Repository };
const interval = 30_000;
const concurrency = 4;
const checkTimeMs = 20_000;
const maxRetryMs = 30 * 60_000;

class Blocked extends Error {
  readonly reason: Reason;

  constructor(reason: Reason) {
    super(reason);
    this.reason = reason;
  }
}

class FetchTimeout extends Blocked {}

function problem(error: unknown): Reason {
  if (error instanceof Blocked) return error.reason;
  if (isSystemError(error) && error.code === "ENOENT") return "unavailable";
  if (error instanceof MethodError) {
    if (error.code === errorCode.sessionBusy) return "agent-working";
    if (error.code === errorCode.gitBusy) return "git-busy";
    if (error.code === errorCode.gitUnavailable) return "unavailable";
  }
  return "git";
}

async function command({ run, repository }: Scene, args: string[], network = false) {
  const merging = args[0] === "merge";
  const output = await run({
    cwd: repository.root,
    args,
    localOnly: !network && !merging,
    maxStdout:
      args[0] === "status" || args[0] === "ls-files" ? maxStatusOutputBytes : maxSmallOutputBytes,
    overflow: merging ? "drop" : "fail",
  }).catch((error: unknown) => {
    if (network && error instanceof MethodError && error.code === errorCode.timedOut) {
      if (args[0] === "fetch") throw new FetchTimeout("remote");
      throw new Blocked("remote");
    }
    throw error;
  });
  if (output.cut) throw new Blocked("git");
  if (output.code !== 0) {
    if ((network || merging) && authenticationMessage(output.stderr, ""))
      throw new Blocked("authentication");
    if (network) throw new Blocked("remote");
    if (output.stderr.includes("index.lock")) throw new Blocked("git-busy");
    if (output.stderr.includes("would be overwritten")) throw new Blocked("changes");
    throw new Blocked("git");
  }
  if ((args[0] === "status" || args[0] === "ls-files") && output.stderr) throw new Blocked("git");
  return output.stdout;
}

async function identity(path: string) {
  const info = await stat(path, { bigint: true });
  return [info.dev, info.ino];
}

async function checkout(scene: Scene) {
  const { run, repository } = scene;
  const { root, gitDir } = repository;
  const [common] = outputLines(
    await command(scene, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    1,
  );
  if (!common || (await realpath(common)) !== gitDir) throw new Blocked("unavailable");
  const hidden = { folders: [root] };
  const branch = await currentBranch(run, root, hidden);
  if (!branch || Array.from(branch).length > maxPathLength) throw new Blocked("other-branch");
  const head = await refCommit(scene, "HEAD");
  if (!head) throw new Blocked("no-upstream");
  const remote = await configValue(scene, `branch.${branch}.remote`);
  if (
    !remote ||
    remote === "." ||
    remote.startsWith("-") ||
    remote.includes("=") ||
    !(await remoteNames(run, root, hidden)).includes(remote)
  )
    throw new Blocked("no-upstream");
  const merge = await configValue(scene, `branch.${branch}.merge`);
  if (!merge) throw new Blocked("no-upstream");
  if (merge !== `refs/heads/${branch}`) throw new Blocked("other-branch");
  const tracking = `refs/remotes/${remote}/${branch}`;
  const [upstream] = outputLines(
    await command(scene, ["for-each-ref", "--format=%(upstream)", merge]),
    1,
  );
  if (upstream !== tracking) throw new Blocked("no-upstream");
  const [url] = outputLines(await command(scene, ["remote", "get-url", remote]), 1);
  if (!url) throw new Blocked("no-upstream");
  return {
    branch,
    head,
    remote,
    url,
    merge,
    tracking,
    folder: await identity(root),
    git: await identity(gitDir),
    index: await indexToken(join(gitDir, "index")),
  };
}

async function advertisedTip(scene: Scene, before: Awaited<ReturnType<typeof checkout>>) {
  const { remote, merge, tracking } = before;
  const output = await command(scene, ["ls-remote", "--symref", "--", remote, "HEAD"], true);
  const text = output.toString("utf8");
  if (!text.endsWith("\n")) throw new Blocked("unknown-default");
  const lines = text.split("\n").filter((line) => line.endsWith("\tHEAD"));
  const ref = /^ref: (refs\/heads\/[^\t]+)\tHEAD$/.exec(lines[0] ?? "")?.[1];
  const tip = /^([a-f0-9]{40}|[a-f0-9]{64})\tHEAD$/.exec(lines[1] ?? "")?.[1];
  if (!ref || !tip || lines.length !== 2) throw new Blocked("unknown-default");
  if (merge !== ref) throw new Blocked("other-branch");
  const symbolic = await scene.run({
    cwd: scene.repository.root,
    args: ["symbolic-ref", "--quiet", tracking],
    maxStdout: maxSmallOutputBytes,
    overflow: "fail",
  });
  if (symbolic.code !== 1) throw new Blocked("git-busy");
  return tip;
}

async function fetchBranch(
  scene: Scene,
  { remote, merge, tracking }: Awaited<ReturnType<typeof checkout>>,
) {
  await command(
    scene,
    [
      "fetch",
      "--no-write-fetch-head",
      "--no-tags",
      "--no-recurse-submodules",
      "--refmap=",
      "--end-of-options",
      remote,
      `+${merge}:${tracking}`,
    ],
    true,
  );
}

async function blocker(scene: Scene): Promise<Reason | undefined> {
  const { gitDir } = scene.repository;
  for (const name of [
    "index.lock",
    "HEAD.lock",
    "sequencer",
    ...operationFiles.map(([file]) => file),
  ]) {
    try {
      await lstat(join(gitDir, name));
      return name.endsWith(".lock") ? "git-busy" : "operation";
    } catch (error) {
      if (!isSystemError(error) || error.code !== "ENOENT") throw error;
    }
  }
  const changes = await command(scene, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (changes.length) return changes[0] === "?".charCodeAt(0) ? "untracked" : "changes";
  const entries = await command(scene, ["ls-files", "-v", "-z"]);
  let sparse: boolean | undefined;
  for (let start = 0; start < entries.length;) {
    const end = entries.indexOf(0, start);
    if (end < 0) throw new Blocked("git");
    if (entries[start] === "S".charCodeAt(0)) {
      sparse ??= (await configValue(scene, "core.sparseCheckout", ["--bool"])) === "true";
      if (!sparse) return "changes";
    } else if (entries[start] !== "H".charCodeAt(0)) return "changes";
    start = end + 1;
  }
  return undefined;
}

export class GitAutoPull {
  #options: Options;
  #timer: unknown;
  #stop = new AbortController();
  #due = new Map<string, number>();
  #running = new Map<string, Promise<void>>();
  #retry = new Map<string, number>();

  constructor(options: Options) {
    this.#options = options;
  }

  start() {
    this.#options.projects.onPullChange = () => this.changed();
    this.changed();
  }

  async close() {
    this.#stop.abort();
    this.#options.clock.clearTimeout(this.#timer);
    await Promise.all(this.#running.values());
  }

  #enabled(project: StoredProject) {
    return (
      !project.archived &&
      !project.withoutFolder &&
      (project.choices?.gitAutoPull ?? this.#options.enabled())
    );
  }

  changed() {
    const { projects, clock } = this.#options;
    for (const id of this.#due.keys()) if (!projects.get(id)) this.#due.delete(id);
    for (const project of projects.inOrder()) {
      if (!this.#enabled(project)) {
        this.#due.delete(project.id);
        projects.setPullStatus(project.id);
      } else if (!this.#due.has(project.id)) {
        this.#due.set(project.id, clock.now() + 500);
      }
    }
    for (const id of this.#retry.keys()) if (!this.#due.has(id)) this.#retry.delete(id);
    this.#schedule();
  }

  #schedule() {
    const { clock } = this.#options;
    clock.clearTimeout(this.#timer);
    if (this.#stop.signal.aborted || this.#running.size >= concurrency) return;
    let next = Infinity;
    for (const [id, due] of this.#due) {
      if (!this.#running.has(id)) next = Math.min(next, due);
    }
    if (Number.isFinite(next))
      this.#timer = clock.setTimeout(() => this.#dispatch(), Math.max(0, next - clock.now()));
  }

  #dispatch() {
    const { clock, projects } = this.#options;
    for (const [id, due] of [...this.#due].sort((a, b) => a[1] - b[1])) {
      if (this.#running.size >= concurrency) break;
      if (due > clock.now() || this.#running.has(id)) continue;
      const project = projects.get(id);
      if (!project) continue;
      const next = clock.now() + interval;
      this.#due.set(id, next);
      if (!projects.pullStatus(id)) projects.setPullStatus(id, { state: "checking" });
      const eligible = () => {
        const now = projects.get(id);
        return (
          this.#due.get(id) === next &&
          now?.path === project.path &&
          this.#enabled(now) &&
          !this.#stop.signal.aborted
        );
      };
      const check = this.#check(project, eligible)
        .then(({ fetchTimedOut, ...status }) => {
          if (!eligible()) return;
          if (fetchTimedOut) {
            const delay = Math.min(maxRetryMs, 2 * (this.#retry.get(id) ?? interval));
            this.#retry.set(id, delay);
            this.#due.set(id, clock.now() + delay);
          } else this.#retry.delete(id);
          projects.setPullStatus(id, status);
        })
        .finally(() => {
          this.#running.delete(id);
          this.#schedule();
        });
      this.#running.set(id, check);
    }
    this.#schedule();
  }

  async #check(
    project: StoredProject,
    eligible: () => boolean,
  ): Promise<GitAutoPullStatus & { fetchTimedOut?: boolean }> {
    const { projects, runGit, clock, targets, sessions, slots } = this.#options;
    const { path, id } = project;
    const check = () => {
      if (!eligible() || projects.get(id)?.trust !== "trusted" || projects.isInsideUntrusted(path))
        throw new Blocked("unavailable");
    };
    const within = (timeLimitMs: number, signal?: AbortSignal): Run => {
      const startedAt = clock.now();
      return (command) =>
        runGit({
          localOnly: true,
          ...command,
          check,
          startedAt,
          timeLimitMs,
          signal,
        });
    };
    const discover = within(checkTimeMs, this.#stop.signal);
    const details: Pick<GitAutoPullStatus, "branch" | "behind"> = {};
    try {
      check();
      if ((await realpath(path)) !== path) throw new Blocked("unavailable");
      await lstat(join(path, ".git"));
      const repository = await targets.repository(discover, path);
      if (!repository || repository.root !== path) throw new Blocked("unavailable");
      const initial = { repository, run: discover };
      const before = await checkout(initial);
      details.branch = before.branch;
      const first = await blocker(initial);
      const tip = await advertisedTip(initial, before);
      await fetchBranch({ repository, run: within(remoteTimeLimitMs, this.#stop.signal) }, before);
      const run = within(checkTimeMs, this.#stop.signal);
      const scene = { repository, run };
      if ((await refCommit(scene, before.tracking, "exact")) !== tip) throw new Blocked("git-busy");
      if (before.head === tip) {
        if (!isDeepStrictEqual(before, await checkout(scene))) throw new Blocked("git-busy");
        return { state: "current", branch: before.branch, behind: 0 };
      }
      const [counts] = outputLines(
        await command(scene, ["rev-list", "--left-right", "--count", `${before.head}...${tip}`]),
        1,
      );
      if (!counts || !/^\d+\t\d+$/.test(counts)) throw new Blocked("git");
      const [ahead, behind] = counts.split("\t").map(Number);
      if (!Number.isSafeInteger(behind)) throw new Blocked("git");
      details.behind = behind;
      if (first) throw new Blocked(first);
      if (ahead) throw new Blocked(behind ? "diverged" : "local-commits");
      const { root, gitDir } = repository;
      return await slots.hold(gitDir, () =>
        sessions.protectSource(
          root,
          async (folder) => (await targets.repository(run, folder))?.gitDir === gitDir,
          async (): Promise<GitAutoPullStatus> => {
            check();
            if (!isDeepStrictEqual(repository, await targets.repository(run, path)))
              throw new Blocked("git-busy");
            if (!isDeepStrictEqual(before, await checkout(scene))) throw new Blocked("git-busy");
            const last = await blocker(scene);
            if (last) throw new Blocked(last);
            if (!behind) throw new Blocked("git");
            check();
            if (projects.pullStatus(id)?.state === "updated")
              projects.setPullStatus(id, { state: "checking", ...details });
            const advance = { repository, run: within(remoteTimeLimitMs) };
            await command(advance, [
              "merge",
              "--ff-only",
              "--no-stat",
              "--no-squash",
              "--no-autostash",
              "--no-overwrite-ignore",
              tip,
            ]);
            if ((await refCommit(advance, "HEAD")) !== tip) throw new Blocked("git");
            return { state: "updated", branch: before.branch, behind: 0 };
          },
          "automatic",
        ),
      );
    } catch (error) {
      const reason = problem(error);
      const failed = reason === "git" || reason === "authentication" || reason === "remote";
      return {
        state: failed ? "failed" : "skipped",
        reason,
        ...details,
        fetchTimedOut: error instanceof FetchTimeout,
      };
    }
  }
}
