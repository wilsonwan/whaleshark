import { useEffect } from "react";
import { useSource } from "./data";
export function ProjectBranch({
  project,
  running,
  report,
}: {
  project: string;
  running: boolean;
  report: (project: string, branch: string | undefined) => void;
}) {
  const source = useSource();
  useEffect(() => {
    let generation = 0;
    const refresh = () => {
      const request = ++generation;
      void source.listBases(project).then((result) => {
        if (request !== generation) return;
        const head = result.ok ? result.value.current : null;
        report(project, head?.branch ?? head?.commit?.slice(0, 8));
      });
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      generation++;
      window.removeEventListener("focus", refresh);
    };
  }, [source, project, running, report]);
  return null;
}
