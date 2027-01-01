import { agentRunning } from "./current";
import { moving, folderOwner, type Session } from "./model";
import {
  branchInstructionsSchema,
  branchPrefixSchema,
  gitTextRulesSchema,
  copyIgnoredSchema,
  maxCopyIgnoredEntries,
  sessionWorktreeStartSchema,
  worktreeBaseSchema,
  projectsFolderSchema,
  worktreeFolderSchema,
  codePointsUpTo,
} from "@whaleshark/protocol";
import type { SessionSource, SettingsChange, StartRequest, WorktreeDefaults } from "./data";
import type { Failure } from "./project-actions";

export { maxCopyIgnoredEntries };

const branchLength = codePointsUpTo(200);

export function startFailure(worktree: NonNullable<StartRequest["worktree"]>): Failure | null {
  if (worktree.branch && !branchLength.safeParse(worktree.branch).success)
    return { code: "invalid_branch", message: "Use at most 200 characters for the branch name." };
  if (!sessionWorktreeStartSchema.safeParse(worktree).success)
    return { code: "invalid_params", message: "Choose a valid Git base." };
  return null;
}

export function projectSettingsError({
  copyIgnored,
  defaultBase,
}: Partial<Pick<WorktreeDefaults, "copyIgnored" | "defaultBase">>) {
  if (copyIgnored && !copyIgnoredSchema.safeParse(copyIgnored).success)
    return "Use up to 30 relative paths of 1 to 200 UTF-8 bytes each. Avoid empty parts, control characters, ., .., ** and .git.";
  if (defaultBase && !worktreeBaseSchema.safeParse(defaultBase).success)
    return "Choose a valid Git base.";
  return null;
}

export function machineSettingsError(change: SettingsChange) {
  if (
    "worktreeFolder" in change &&
    change.worktreeFolder !== null &&
    !worktreeFolderSchema.safeParse(change.worktreeFolder).success
  )
    return "Use an absolute path of at most 4,096 UTF-8 bytes without control characters.";
  if (
    "projectsFolder" in change &&
    change.projectsFolder !== null &&
    !projectsFolderSchema.safeParse(change.projectsFolder).success
  )
    return "Use an absolute path, or one below ~/, of at most 4,096 UTF-8 bytes without control characters.";
  if ("branchPrefix" in change && !branchPrefixSchema.safeParse(change.branchPrefix).success)
    return "Use at most 50 UTF-8 bytes that form a valid branch name with a slug.";
  if (
    "branchInstructions" in change &&
    !branchInstructionsSchema.safeParse(change.branchInstructions).success
  )
    return "Use at most 480 UTF-8 bytes without control characters.";
  if (
    ("gitTextRules" in change && !gitTextRulesSchema.safeParse(change.gitTextRules).success) ||
    ("titleInstructions" in change &&
      !gitTextRulesSchema.safeParse(change.titleInstructions).success)
  )
    return "Use at most 2,000 UTF-8 bytes, without control characters other than line breaks and tabs.";
  return null;
}

export function moveReason(source: SessionSource, session: Session, busy?: ReadonlySet<string>) {
  const connection = source.getConnection();
  if (
    connection.source === "server" &&
    (!connection.live || connection.state.state !== "connected" || connection.tooOld)
  )
    return "Not connected";
  const state = source.getState();
  const row = state?.sessions.find((s) => s.id === session.id && s.machine === session.machine);
  if (
    !row ||
    moving(row) ||
    row.project !== session.project ||
    row.archivedAt !== null ||
    folderOwner(row, state?.sessions).worktree
  )
    return "This session can no longer move";
  const folder = state?.projects.find((p) => p.id === row.project);
  if (!folder || folder.withoutFolder) return "Folder unavailable";
  const projects = new Set(
    state?.projects
      .filter((p) => p.machine === row.machine && p.path === folder.path)
      .map((p) => p.id),
  );
  if (
    state?.sessions.some(
      (s) =>
        s.machine === row.machine &&
        projects.has(s.project) &&
        (agentRunning(s) || s.hold) &&
        !folderOwner(s, state.sessions).worktree,
    )
  )
    return "A session is working in this folder";
  if (busy?.has(row.id)) return "A session action is in progress";
  return undefined;
}
