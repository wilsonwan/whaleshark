import { programs, type Programs } from "./program.ts";
import { localFolder } from "./host-paths.ts";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { addressKey, errorCode, readAddress, type ParsedParams } from "@whaleshark/protocol";
import type { Folders } from "./folders.ts";
import type { RunGit } from "./git-run.ts";
import { MethodError } from "./method-error.ts";
import type { Projects, StoredProject } from "./projects.ts";
import { projectIdentityKey, saveProjectIdentity } from "./project-records.ts";
import { fetchRemotes } from "./project-origins.ts";
import { repairRecord } from "./worktree-presence.ts";
import type { SessionClock } from "./timeline.ts";

interface Options {
  system?: Programs;
  db: DatabaseSync;
  projects: Projects;
  runGit: RunGit;
  clock: SessionClock;
}

interface Identity {
  repository: string | null;
  roots: string[];
  remotes: string[];
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function run({ runGit, clock }: Options, cwd: string, args: string[]) {
  return runGit({
    cwd,
    args,
    startedAt: clock.now(),
    timeLimitMs: 5000,
    maxStdout: 65536,
    overflow: "fail",
  }).catch(() => undefined);
}

async function git(options: Options, path: string, args: string[]) {
  const result = await run(options, path, args);
  return result?.code === 0 ? result.stdout.toString("utf8").trimEnd() : undefined;
}

async function identify(options: Options, path: string): Promise<Identity | undefined> {
  const system = options.system ?? programs;
  localFolder(path, system);
  const common = await run(options, path, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  if (!common) return undefined;
  if (common.code !== 0)
    return /not a git repository/.test(common.stderr)
      ? { repository: null, roots: [], remotes: [] }
      : undefined;
  const repository = await realpath(
    localFolder(common.stdout.toString("utf8").replace(/\n$/, ""), system),
  ).catch(() => undefined);
  if (!repository) return undefined;
  const roots = await git(options, path, ["rev-list", "--max-parents=0", "--all"]);
  const remotes = await git(options, path, ["remote", "-v"]);
  return {
    repository,
    roots: roots?.split("\n").filter(Boolean).sort() ?? [],
    remotes: fetchRemotes(remotes ?? "")
      .map(({ url }) => {
        const address = readAddress(url);
        if (address) return digest([addressKey(address), address.port]);
        return digest(/^[^/]+:/.test(url) ? url : resolve(path, url));
      })
      .sort(),
  };
}

export async function rememberFolders(options: Options, projects: Iterable<StoredProject>) {
  const waiting = [...projects];
  async function read() {
    for (let project = waiting.shift(); project; project = waiting.shift()) {
      const { id, path } = project;
      const identity = await identify(options, path);
      if (
        identity &&
        options.projects.get(id)?.path === path &&
        statSync(path, { throwIfNoEntry: false })?.isDirectory()
      ) {
        saveProjectIdentity(options.db, id, JSON.stringify(identity));
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, read));
}

function difference(before: Identity | undefined, after: Identity | undefined) {
  if (!before || !after) return "Whaleshark could not check whether this is the same folder.";
  if (!before.repository && !after.repository) return "";
  if (!before.repository)
    return "The old folder was outside Git. This folder is in a Git repository.";
  if (!after.repository)
    return "The old folder was in a Git repository. This folder is outside Git.";
  if (
    before.roots.some((root) => after.roots.includes(root)) ||
    before.remotes.some((remote) => after.remotes.includes(remote))
  )
    return "";
  return "Git found no first commit or remote in common.";
}

export function folderMissing(projects: Projects, id: string) {
  const project = projects.get(id);
  if (!project) throw new MethodError(errorCode.notFound, "This folder is gone.");
  return directoryMissing(project.path);
}

export function directoryMissing(path: string) {
  try {
    return !statSync(path).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return true;
    if (code === "EACCES" || code === "EPERM")
      throw new MethodError(
        errorCode.permissionDenied,
        "The server does not have permission to check this folder.",
      );
    throw new MethodError(errorCode.failed, "The server could not check this folder. Try again.");
  }
}

export async function relocate(
  options: Options & {
    checkSessions: (id: string, trustChanged: boolean) => Promise<() => void>;
    folders: Folders;
    reopen: (id: string, trustChanged: boolean) => void;
    refresh: (id: string) => Promise<void>;
  },
  params: ParsedParams<"projects.relocate">,
) {
  const { db, projects, folders } = options;
  const { project: id } = params;
  const current = projects.get(id);
  if (!current) throw new MethodError(errorCode.notFound, "This folder is gone.");
  const path = await folders.checkProjectFolder(params.path);
  const check = () => {
    if (projects.get(id)?.path !== current.path || !folderMissing(projects, id))
      throw new MethodError(errorCode.notAllowed, "The old folder is still there.");
    if (projects.at(path))
      throw new MethodError(errorCode.alreadyAdded, "This folder is already added.");
  };
  check();
  const selected = statSync(path);
  const after = await identify(options, path);
  const saved = db.prepare("SELECT value FROM settings WHERE name=?").get(projectIdentityKey(id));
  const before = saved ? (JSON.parse(String(saved.value)) as Identity) : undefined;
  const warning = difference(before, after);
  const confirm = digest([id, current.path, path, selected.dev, selected.ino, before, after]);
  if (warning && params.confirm !== confirm) return { warning, confirm, missing: [] };
  const trustChanged = !!warning && current.trust === "trusted";
  const checkIdle = await options.checkSessions(id, trustChanged);
  const real = await folders.checkProjectFolder(path);
  const now = statSync(real);
  if (real !== path || selected.dev !== now.dev || selected.ino !== now.ino)
    throw new MethodError(errorCode.notAllowed, "The folder changed. Choose it again.");
  check();
  checkIdle();
  projects.relocate(id, path, JSON.stringify(after ?? null), trustChanged ? "ask" : undefined);
  options.reopen(id, trustChanged);
  const trees = db
    .prepare(
      "SELECT id,folder,repository FROM worktrees WHERE project_id=? AND state IN ('ready','missing')",
    )
    .all(id) as { id: string; folder: string; repository: string }[];
  const repository = after?.repository;
  if (repository) {
    for (const tree of trees) {
      if (tree.repository === repository) continue;
      const moved = { ...tree, repository };
      if (await repairRecord(moved, tree.repository))
        db.prepare(
          "UPDATE OR IGNORE worktrees SET repository=? WHERE id=? AND state IN ('ready','missing')",
        ).run(repository, tree.id);
    }
  }
  await options.refresh(id);
  const missing = db
    .prepare("SELECT folder FROM worktrees WHERE project_id=? AND state='missing'")
    .all(id)
    .map((row) => ({ folder: String(row.folder) }));
  return { warning: "", confirm: "", missing };
}
