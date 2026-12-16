import { ProjectIcon } from "../projects/ProjectIcon";
import { useSourceState } from "../sessions/data";
import { useShownNumber, type ForgeView } from "./navigation";

/** The top bar's path for a Forge item: Forge, its project, then its number. */
export function ForgePath({ view }: { view: ForgeView }) {
  const state = useSourceState();
  const number = useShownNumber(view);
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  return (
    <nav aria-label="Path" className="flex min-w-0 items-center gap-1.5 px-1.5">
      <span className="shrink-0 font-semibold">Forge</span>
      {project && (
        <>
          <span aria-hidden className="text-subtle">
            /
          </span>
          <ProjectIcon project={project.id} name={project.name} />
          <span className="max-w-[40%] min-w-0 truncate text-muted">{project.name}</span>
        </>
      )}
      <span aria-hidden className="text-subtle">
        /
      </span>
      <span className="shrink-0 font-semibold">
        {view.tab !== "runs" ? "#" + view.item : number === undefined ? "Run" : "#" + number}
      </span>
    </nav>
  );
}
