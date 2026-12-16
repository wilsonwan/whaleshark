import { useState } from "react";
import { plainText } from "../git/paths";
import { useSource } from "../sessions/data";
import type { Project } from "../sessions/model";
import { EnvironmentVariables } from "./EnvironmentVariables";

export function ProjectVariables({ project, offline }: { project: Project; offline: boolean }) {
  const source = useSource();
  const [saveFailure, setSaveFailure] = useState<string | null>(null);
  return (
    <div role="group" aria-label="Variables" className="px-3.5 pb-3">
      <EnvironmentVariables
        description="Every agent in this project starts with these, over its own variables. A change reaches each session at its next message."
        rows={project.env ?? []}
        locked={offline}
        saveFailure={saveFailure}
        save={async (rows) => {
          const outcome = await source.setProjectVariables(project.id, rows);
          setSaveFailure(outcome.ok ? null : outcome.failure.message);
          return outcome.ok;
        }}
        setSecret={async (name, value) => {
          const outcome = await source.setProjectSecret(project.id, name, value);
          return outcome.ok ? null : plainText(outcome.failure.message);
        }}
      />
    </div>
  );
}
