import { openAddProject } from "../shell";
import { Button } from "../ui/Button";

/** Says what the forge is for while no project has anything on GitHub. */
export function EmptyForge({ outside = false }: { outside?: boolean }) {
  return (
    <div className="m-auto flex flex-col items-center gap-3 p-4 text-center">
      <p className="max-w-80 text-balance text-muted">
        Forge shows the PRs, issues and runs of your projects on GitHub.
        {outside && " None of them is there yet."}
      </p>
      <Button
        onClick={() => openAddProject("elsewhere", undefined, outside ? "github" : undefined)}
      >
        {outside ? "Add one from GitHub" : "Add a project"}
      </Button>
    </div>
  );
}
