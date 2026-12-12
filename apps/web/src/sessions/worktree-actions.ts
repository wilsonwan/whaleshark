import {
  branchPrefixSchema,
  copyIgnoredSchema,
  maxCopyIgnoredEntries,
  sessionWorktreeStartSchema,
  worktreeBaseSchema,
  worktreeFolderSchema,
  codePointsUpTo,
} from "@whaleshark/protocol";
import type { SettingsChange, StartRequest, WorktreeDefaults } from "./data";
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

export function projectSettingsError({ copyIgnored, defaultBase }: Partial<WorktreeDefaults>) {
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
  if ("branchPrefix" in change && !branchPrefixSchema.safeParse(change.branchPrefix).success)
    return "Use at most 50 UTF-8 bytes that form a valid branch name with a slug.";
  return null;
}
