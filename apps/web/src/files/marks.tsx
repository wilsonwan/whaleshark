import { useMemo } from "react";
import { type GitStatus, useSessionGitStatus } from "../git";
import type { Session } from "../sessions";
import { workingPath } from "./git-path";

export type FileMark = "Changed" | "New";
export type FileMarks = ReadonlyMap<string, FileMark>;

const none: FileMarks = new Map();

/** What Git says of each file, by its path in the working folder. */
export function fileMarks(status: GitStatus | null): FileMarks {
  const repository = status?.repository;
  if (!repository) return none;
  const marks = new Map<string, FileMark>();
  for (const entry of repository.entries) {
    const path = workingPath(repository.root, status.folder, entry);
    if (path === undefined) continue;
    const added =
      entry.kind === "untracked" || (entry.kind === "changed" && entry.staged === "added");
    marks.set(path, added ? "New" : "Changed");
  }
  return marks;
}

export function useFileMarks(session: Session): FileMarks {
  const status = useSessionGitStatus(session);
  return useMemo(() => fileMarks(status), [status]);
}

export const MarkLabel = ({ mark }: { mark: FileMark }) => (
  <span className="shrink-0 text-accent">{mark}</span>
);
