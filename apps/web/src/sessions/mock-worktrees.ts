import {
  byteLength,
  isBranchName,
  maxBranchNameBytes,
  maxBranchHintCharacters,
  type Result,
} from "@whaleshark/protocol";
import { agentRunning } from "./current";
import type {
  Bases,
  CleanupPlan,
  CleanupResult,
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
      return failed("Folder not found", "not_found");
    const list = projects.get(project);
    if (list === null) return failed("This folder is not in a Git repository", "not_a_repository");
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
    const { branchPrefix = "whaleshark/", branchNaming = "prefix" } = state().settings ?? {};
    const prefix = branchNaming === "prefix" ? branchPrefix : "";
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
  let nextPlan = 0;
  let review: CleanupPlan | undefined;
  const cleanupPlan: SessionSource["cleanupPlan"] = async () => {
    const proposed: CleanupPlan["proposed"] = [];
    const skipped: CleanupPlan["skipped"] = [];
    const names = new Map<string, Session>();
    for (const id of ["s06", "s13", "s25", "s05", "s09"]) {
      const session = find(id);
      if (!session?.worktree || session.worktree.state === "removed") continue;
      const { branch, state: presence } = session.worktree;
      names.set(id, session);
      if (id === "s05" || id === "s09") {
        skipped.push({
          session: id,
          branch,
          reason: id === "s05" ? "changes" : "recent",
          message: id === "s05" ? "Uncommitted changes" : "Recently used",
        });
        continue;
      }
      const item = {
        session: id,
        branch,
        present: presence === "ready",
        folder: "/home/dev/.whaleshark/worktrees/" + id,
      };
      if (id === "s25")
        proposed.push({
          ...item,
          why: "idle",
          evidence: { lastUsed: session.lastActivity },
          branchKept: true,
          unpushed: {
            count: 1,
            more: false,
            commits: [{ id: commit, subject: "Retire old routes" }],
          },
        });
      else
        proposed.push({
          ...item,
          why: "merged",
          branchKept: false,
          evidence:
            id === "s06"
              ? { kind: "git", ref: "origin/main" }
              : { kind: "pullRequest", number: 42 },
        });
    }
    review = {
      plan: "sample-" + ++nextPlan,
      names,
      proposed,
      skipped,
      skippedCount: skipped.length,
      forge: "ok",
      idleDays: state().settings?.worktreeIdleDays ?? 14,
    };
    return ok(review);
  };
  const cleanUp: SessionSource["cleanUp"] = async ({ plan, remove, deleteBranches }) => {
    if (!review || plan !== review.plan)
      return failed("Make a fresh cleanup plan.", "invalid_params");
    const items = review.proposed;
    review = undefined;
    const results = items
      .filter((item) => remove.includes(item.session))
      .map((item): CleanupResult => {
        const session = item.session;
        const current = find(session);
        if (session === "s13" || !current?.worktree || current.worktree.state === "removed")
          return { session, outcome: "changed" };
        publish({ ...current, worktree: { ...current.worktree, state: "removed" } });
        return {
          session,
          outcome: "removed",
          branchDeleted: !item.branchKept || deleteBranches.includes(session),
          folderLeft: false,
        };
      });
    return ok({ results });
  };
  const actions: Pick<
    SessionSource,
    | "cleanupPlan"
    | "cleanUp"
    | "startGit"
    | "prepareWorktree"
    | "releaseWorktree"
    | "listBases"
    | "setWorktreeSettings"
    | "checkWorktree"
    | "moveToWorktree"
    | "removeWorktree"
    | "worktreeDetails"
    | "setupAfterCleanup"
    | "cleanupSetup"
    | "cleanCaches"
    | "worktreeSetup"
    | "retryWorktreeSetup"
    | "cancelWorktreeSetup"
    | "readTerminal"
  > = {
    cleanupPlan,
    cleanUp,
    startGit: async (target) => {
      const project = target.project ?? find(target.session)?.project;
      if (!project) return failed("Folder not found", "not_found");
      projects.set(project, {
        ...sampleBases(),
        current: { branch: "main", commit: null },
        default: { kind: "current" },
        local: [],
        remote: [],
      });
      return ok(undefined);
    },
    prepareWorktree: async () => ok(true),
    releaseWorktree: async () => ok(undefined),
    listBases: async (project) => bases(project),
    setWorktreeSettings: async (project, change) => {
      const list = bases(project);
      if (!list.ok) return list;
      const error = projectSettingsError(change);
      if (error) return failed(error, "invalid_params");
      const defaults = {
        ...list.value.defaults,
        ...change,
        worktreeByDefault:
          change.worktreeByDefault === null
            ? false
            : (change.worktreeByDefault ?? list.value.defaults.worktreeByDefault),
        ...(change.worktreeByDefault !== undefined && {
          worktreeByDefaultSource:
            change.worktreeByDefault === null ? ("default" as const) : ("personal" as const),
        }),
      };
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
    moveToWorktree: async (id, branch) => {
      const current = find(id);
      if (!current) return failed("Session not found.", "not_found");
      if (current.worktree || current.archivedAt !== null)
        return failed("This session cannot move.", "invalid_params");
      const result = create(
        id,
        current.project,
        { base: { kind: "current" }, branch },
        current.title,
      );
      if (!result.ok) return result;
      const session = { ...current, worktree: result.value, pullRequest: null };
      publish(session);
      return ok({
        session,
        moved: { paths: 3, untrackedBytes: 128 },
        copied: {
          files: 1,
          bytes: 64,
          skippedCount: 1,
          skipped: [{ path: ".env.local", reason: "link" }],
          limit: null,
        },
        left: { count: 1, paths: ["docs/guide.md"] },
        submodules: { count: 1, paths: ["vendor/theme"] },
      });
    },
    cleanCaches: async () => failed("Make the cleanup plan again."),
    cleanupSetup: async () => ok({ setup: null }),
    setupAfterCleanup: async () => failed("No cleanup awaiting setup."),
    worktreeSetup: async () => ok(null),
    retryWorktreeSetup: async () => failed("No setup to retry."),
    cancelWorktreeSetup: async () => failed("No setup to cancel."),
    readTerminal: async () => ok([]),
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
  function deletion(id: string): Result<"sessions.privateFiles">["worktree"] {
    const result = check(id);
    if (!result.ok) return undefined;
    const { present, changed, branch, unpushed, fingerprint } = result.value;
    const place = {
      folder: details.get(id)?.folder ?? "/home/dev/.whaleshark/worktrees/" + id,
      branch: branch.name,
    };
    if (!present) return { ...place, state: "missing" };
    const commits = unpushed.count;
    return changed.count
      ? { ...place, state: "changes", files: changed.count, commits }
      : { ...place, state: "removable", commits, fingerprint };
  }
  return { actions, create, deletion };
}
