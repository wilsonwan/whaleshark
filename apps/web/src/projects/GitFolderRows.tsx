import { useId, useState, type ReactNode } from "react";
import { dayText } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { FoundFolder, GitFolderGroup } from "./git-folder-search";

const shownAtFirst = 5;

/** The found folders under a title, the first five until the person asks for all. */
export function GitFolderRows({
  group,
  title,
  note,
  row,
}: {
  group: GitFolderGroup;
  title: string;
  note?: string;
  row: (folder: FoundFolder, content: ReactNode) => ReactNode;
}) {
  const { folders, complete } = group;
  const titleId = useId();
  const [all, setAll] = useState(false);
  if (!folders.length) return null;
  const now = Date.now();
  return (
    <section aria-labelledby={titleId} className="flex flex-col items-start gap-1.5">
      <h3 id={titleId} className="text-small font-medium">
        {title}
      </h3>
      {note === undefined ? null : <p className="text-small text-muted">{note}</p>}
      <ul aria-labelledby={titleId} className="-mx-2 flex w-[calc(100%+16px)] flex-col gap-0.5">
        {(all ? folders : folders.slice(0, shownAtFirst)).map((folder) => (
          <li key={folder.path}>
            {row(
              folder,
              <>
                <span className="max-w-3/5 shrink-0 truncate">
                  <Revealed text={folder.name} />
                </span>{" "}
                <span className="min-w-0 flex-1 truncate text-muted">
                  <Revealed text={folder.shown} />
                </span>{" "}
                {folder.used === null ? null : (
                  <span className="shrink-0 text-small text-muted">
                    used {dayText(folder.used, now)}
                  </span>
                )}
              </>,
            )}
          </li>
        ))}
      </ul>
      {!all && folders.length > shownAtFirst ? (
        <Button variant="quiet" size="small" className="-ml-2" onClick={() => setAll(true)}>
          Show all {folders.length}
        </Button>
      ) : null}
      {complete ? null : (
        <p className="text-small text-muted">The search ended early, so some may be missing.</p>
      )}
    </section>
  );
}

export const gitFolderRowClass = (on: boolean) =>
  cx(
    "flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-row px-2 text-left text-ui select-none",
    on ? "bg-accent-soft" : "hover:bg-hover",
  );

export const inWindowsTitle = "In Windows";
export const inWindowsNote =
  "Agents and Git are slower in these folders than in the ones in Linux.";
