import { useId, useState } from "react";
import { dayText } from "../sessions";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { GitFolderChoice } from "./git-folders";

const shownAtFirst = 5;

export function GitFolderList({
  choice,
  computer,
  disabled,
}: {
  choice: GitFolderChoice;
  computer: string;
  disabled: boolean;
}) {
  const { folders, looking, complete, problem, ticked, tick } = choice;
  const titleId = useId();
  const [all, setAll] = useState(false);
  if (looking)
    return (
      <p role="status" className="text-muted">
        Looking for Git folders…
      </p>
    );
  if (problem !== undefined)
    return (
      <p role="alert" className="text-small text-error wrap-anywhere">
        Git folders could not be looked for. {problem}
      </p>
    );
  if (!folders.length) return null;
  const now = Date.now();
  return (
    <section aria-labelledby={titleId} className="flex flex-col items-start gap-1.5">
      <h3 id={titleId} className="text-small font-medium">
        Git folders on {computer}
      </h3>
      <ul aria-labelledby={titleId} className="-mx-2 flex w-[calc(100%+16px)] flex-col gap-0.5">
        {(all ? folders : folders.slice(0, shownAtFirst)).map(({ path, name, shown, used }) => {
          const on = ticked.some((folder) => folder.path === path);
          return (
            <li key={path}>
              <label
                title={shown}
                className={cx(
                  "flex min-h-8 min-w-0 items-center gap-2.5 rounded-row px-2 text-ui select-none",
                  on ? "bg-accent-soft" : "hover:bg-hover",
                )}
              >
                <Checkbox
                  checked={on}
                  disabled={disabled}
                  onCheckedChange={(checked) => tick(path, checked)}
                />
                <span className="max-w-3/5 shrink-0 truncate">
                  <Revealed text={name} />
                </span>{" "}
                <span className="min-w-0 flex-1 truncate text-muted">
                  <Revealed text={shown} />
                </span>{" "}
                {used === null ? null : (
                  <span className="shrink-0 text-small text-muted">used {dayText(used, now)}</span>
                )}
              </label>
            </li>
          );
        })}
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
