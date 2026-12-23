import { Check, FolderOpen, GitBranch } from "lucide-react";
import type { Project } from "../sessions";
import { openAddProject } from "../shell";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";

export function ProjectStep({
  projects,
  machine,
}: {
  projects: readonly Project[];
  machine: string | undefined;
}) {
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
      <div className="flex flex-wrap gap-2">
        <Button icon={<FolderOpen />} onClick={() => openAddProject("start", machine, "existing")}>
          Open a folder
        </Button>
        <Button icon={<GitBranch />} onClick={() => openAddProject("start", machine, "clone")}>
          Clone by URL
        </Button>
      </div>
    </div>
  );
}
