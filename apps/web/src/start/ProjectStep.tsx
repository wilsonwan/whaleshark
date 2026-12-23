import { Check, FolderOpen, FolderPlus, GitBranch } from "lucide-react";
import { CloneNotices, useOffersNewFolder, useStartsWithNewFolder } from "../projects";
import type { Project } from "../sessions";
import { openAddProject } from "../shell";
import type { GitFolderChoice } from "./git-folders";
import { GitFolderList } from "./GitFolderList";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";

export function ProjectStep({
  projects,
  machine,
  computer,
  choice,
  adding,
  failures,
}: {
  projects: readonly Project[];
  machine: string | undefined;
  computer: string;
  choice: GitFolderChoice;
  adding: boolean;
  failures: readonly string[];
}) {
  const offersNew = useOffersNewFolder();
  const nothingFound = [choice.here, choice.windows].every(
    ({ looking, folders }) => !looking && folders.length === 0,
  );
  const startsNew = useStartsWithNewFolder(projects.length > 0) && nothingFound;
  const newFolder = (
    <Button
      icon={<FolderPlus />}
      variant={startsNew ? "primary" : undefined}
      onClick={() => openAddProject("start", machine, "new")}
    >
      Make a new folder
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {projects.length > 0 && (
        <ul aria-label="Projects" className="flex flex-col gap-1">
          {projects.map((project) => (
            <li key={project.id} className="flex min-w-0 items-center gap-2">
              <Check aria-hidden className="size-4 shrink-0 text-done" />
              <span className="min-w-0 wrap-anywhere">
                <Revealed text={project.name} />
              </span>
            </li>
          ))}
        </ul>
      )}
      <CloneNotices />
      <GitFolderList choice={choice} computer={computer} disabled={adding} />
      {failures.length > 0 && (
        <div role="alert" className="flex flex-col gap-1 text-small text-error">
          {failures.map((failure) => (
            <p key={failure} className="wrap-anywhere">
              {failure}
            </p>
          ))}
        </div>
      )}
      {startsNew && (
        <p>No code yet? Make a new folder, and ask an agent to start something in it.</p>
      )}
      <div className="flex flex-wrap gap-2">
        {startsNew && newFolder}
        <Button icon={<FolderOpen />} onClick={() => openAddProject("start", machine, "existing")}>
          Another folder
        </Button>
        <Button icon={<GitBranch />} onClick={() => openAddProject("start", machine, "github")}>
          From GitHub
        </Button>
        {offersNew && !startsNew && newFolder}
      </div>
    </div>
  );
}
