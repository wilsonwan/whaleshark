import {
  byteLength,
  isBranchName,
  maxBranchNameBytes,
  maxBranchHintCharacters,
} from "@whaleshark/protocol";
import { agentRunning } from "./current";
import type {
  Bases,
  SessionSource,
  SourceState,
  StartRequest,
  WorktreeCheck,
  WorktreeDetails,
} from "./data";
import type { Session } from "./model";
import { failed, ok, type Outcome } from "./project-actions";
import { projectSettingsError, startFailure } from "./worktree-actions";

const main = { kind: "remote", remote: "origin", branch: "main" } as const;
const commit = "a".repeat(40);
export function sampleBases(): Bases {
  return {
    current: { branch: "main", commit: commit.slice(0, 7) },
    local: [{ branch: "main" }, { branch: "release" }],
    remote: [{ remote: "origin", branch: "main" }],
    default: main,
    truncated: false,
    omitted: 0,
    defaults: { worktreeByDefault: false, defaultBase: null, copyIgnored: [".env", ".env.*"] },
  };
}

export function mockWorktrees(
  samples: Readonly<Record<string, Bases | null>> = {},
  changed: readonly string[] = [],
  find: (id: string) => Session | undefined,
  state: () => SourceState,
  publish: (session: Session) => void,
) {
  const projects = new Map(Object.entries(samples));
  const details = new Map<string, WorktreeDetails>();
  function bases(project: string): Outcome<Bases> {
    if (!state().projects.some((p) => p.id === project))
      return failed("Project not found", "not_found");
    const list = projects.get(project);
    if (list === null)
      return failed("This project's folder is not in a Git repository", "not_a_repository");
    return ok(list ?? sampleBases());
  }
  function create(
    id: string,
    project: string,
    request: NonNullable<StartRequest["worktree"]>,
    text: string,
  ): Outcome<Session["worktree"]> {
    const list = bases(project);
    if (!list.ok) return list;
    const failure = startFailure(request);
    if (failure) return { ok: false, failure };
    const words =
      Array.from(text.trim())
        .slice(0, maxBranchHintCharacters)
        .join("")
        .toLowerCase()
        .match(/[a-z0-9]+/g)
        ?.slice(0, 6)
        .join("-") ?? "session";
    const cut = words.lastIndexOf("-", 40);
    const slug = words.length <= 40 ? words : words.slice(0, cut > 0 ? cut : 40);
    const prefix = state().settings?.branchPrefix ?? "ws/";
    const typed = request.branch?.trim();
    let branch = typed || prefix + slug;
    if (!isBranchName(branch) || byteLength(branch) > maxBranchNameBytes)
      return failed("Use a valid Git branch name of at most 200 UTF-8 bytes.", "invalid_branch");
    const used = (name: string) =>
      list.value.local.some((item) => item.branch === name) ||
      state().sessions.some(
        (s) =>
          s.project === project && s.worktree?.branch === name && s.worktree.state !== "removed",
      );
    if (typed && used(typed)) return failed("This branch already exists.", "branch_exists");
    for (let n = 2; used(branch); n++) branch = prefix + slug + "-" + n;
    const folder =
      (state().settings?.worktreeFolder ?? "/home/dev/.whaleshark/worktrees") + "/" + id;
    details.set(id, {
      folder,
      sessionFolder: folder,
      branch,
      state: "ready",
      created: Date.now(),
      base: { given: request.base, commit },
    });
    return ok({ branch, state: "ready" });
  }
  function check(id: string): Outcome<WorktreeCheck> {
    const worktree = find(id)?.worktree;
    if (!worktree || worktree.state === "removed")
      return failed("No worktree to remove.", "not_found");
    const dirty = changed.includes(id);
    return ok({
      present: worktree.state === "ready",
      changed: dirty ? { count: 1, paths: ["README.md"] } : { count: 0, paths: [] },
      untracked: { count: 0, paths: [] },
      ignoredChanged: { count: 0, paths: [] },
      unpushed: { count: 0, more: false, commits: [] },
      operation: null,
      locked: null,
      submodules: false,
      branch: { name: worktree.branch, tip: commit, delete: true },
      head: worktree.state === "ready" ? commit : null,
      fingerprint: (dirty ? "b" : "a").repeat(64),
    });
  }
  const actions: Pick<
    SessionSource,
    "listBases" | "setWorktreeSettings" | "checkWorktree" | "removeWorktree" | "worktreeDetails"
  > = {
    listBases: async (project) => bases(project),
    setWorktreeSettings: async (project, change) => {
      const list = bases(project);
      if (!list.ok) return list;
      const error = projectSettingsError(change);
      if (error) return failed(error, "invalid_params");
      const defaults = { ...list.value.defaults, ...change };
      const automatic = list.value.remote.find(
        (item) => item.remote === "origin" && item.branch === "main",
      );
      const fallback = automatic ? main : ({ kind: "current" } as const);
      projects.set(project, {
        ...list.value,
        defaults,
        default:
          change.defaultBase === undefined ? list.value.default : (change.defaultBase ?? fallback),
      });
      return ok(undefined);
    },
    worktreeDetails: async (id) => {
      const session = find(id);
      if (!session?.worktree) return failed("No worktree.", "not_found");
      const folder = "/home/dev/.whaleshark/worktrees/" + id;
      return ok({
        folder,
        sessionFolder: folder,
        created: session.lastActivity,
        base: { given: main, commit },
        ...details.get(id),
        ...session.worktree,
      });
    },
    checkWorktree: async (id) => check(id),
    removeWorktree: async (id, fingerprint) => {
      const session = find(id);
      if (!session?.worktree) return failed("No worktree.", "not_found");
      if (agentRunning(session)) return failed("The session is working", "session_busy");
      const report = check(id);
      if (!report.ok) return report;
      if (report.value.fingerprint !== fingerprint)
        return ok({ removed: false, check: report.value });
      publish({ ...session, worktree: { ...session.worktree, state: "removed" } });
      return ok({ removed: true });
    },
  };
  return { actions, create };
}
