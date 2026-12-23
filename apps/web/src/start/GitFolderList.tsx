import {
  gitFolderRowClass,
  GitFolderRows,
  inWindowsNote,
  inWindowsTitle,
  type GitFolderGroup,
} from "../projects";
import { Checkbox } from "../ui/Checkbox";
import type { GitFolderChoice } from "./git-folders";

export function GitFolderList({
  choice,
  computer,
  disabled,
}: {
  choice: GitFolderChoice;
  computer: string;
  disabled: boolean;
}) {
  const { here, windows, ticked, tick } = choice;
  const list = (group: GitFolderGroup, title: string, note?: string) => (
    <GitFolderRows
      group={group}
      title={title}
      note={note}
      row={({ path, shown }, content) => {
        const on = ticked.some((folder) => folder.path === path);
        return (
          <label title={shown} className={gitFolderRowClass(on)}>
            <Checkbox
              checked={on}
              disabled={disabled}
              onCheckedChange={(checked) => tick(path, checked)}
            />
            {content}
          </label>
        );
      }}
    />
  );
  return (
    <>
      <Progress group={here} />
      {list(here, `Git folders on ${computer}`)}
      <Progress group={windows} place=" in Windows" />
      {list(windows, inWindowsTitle, inWindowsNote)}
    </>
  );
}

function Progress({ group, place = "" }: { group: GitFolderGroup; place?: string }) {
  if (group.looking)
    return (
      <p role="status" className="text-muted">
        Looking for Git folders{place}…
      </p>
    );
  if (group.problem === undefined) return null;
  return (
    <p role="alert" className="text-small text-error wrap-anywhere">
      Git folders{place} could not be looked for. {group.problem}
    </p>
  );
}
