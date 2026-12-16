import type { ProjectRemoval } from "@whaleshark/protocol";

function counted(count: number, one: string, many: string) {
  return count === 1 ? `1 ${one}` : `${count.toLocaleString("en-US")} ${many}`;
}

/** The lines the removal dialog shows, one for each count that is not zero. */
export function removalLines(removal: ProjectRemoval): string[] {
  const lines: [number, string][] = [
    [
      removal.sessions,
      `${counted(removal.sessions, "session", "sessions")} will be deleted, archived ones included`,
    ],
    [
      removal.running,
      `${counted(removal.running, "running agent", "running agents")} will be stopped`,
    ],
    [
      removal.terminals,
      `${counted(removal.terminals, "open terminal", "open terminals")} will be closed`,
    ],
    [
      removal.automations,
      `${counted(removal.automations, "automation", "automations")} will be removed`,
    ],
    [
      removal.variables,
      `${counted(removal.variables, "saved variable", "saved variables")} will be deleted`,
    ],
    [removal.worktrees, `${counted(removal.worktrees, "worktree", "worktrees")} will be removed`],
  ];
  return lines.flatMap(([count, line]) => (count > 0 ? [line] : []));
}

/** The line above the folders of the worktrees a removal keeps, or null when it keeps none. */
export function keptLine(removal: Pick<ProjectRemoval, "kept">): string | null {
  const { count } = removal.kept;
  if (count === 0) return null;
  return count === 1
    ? "1 worktree will be kept on disk because it has unsaved work:"
    : `${count.toLocaleString("en-US")} worktrees will be kept on disk because they have unsaved work:`;
}

/** Whether two removal counts say the same. */
export function sameRemoval(a: ProjectRemoval, b: ProjectRemoval): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
