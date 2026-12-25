import { showView } from "../history";
import { SourceProvider, useSource } from "../sessions";
import { useMission } from "./use";

/** Leads from a session of a project back to the project. */
export function MissionOf({ machine, id }: { machine: string; id: string }) {
  const source = useSource();
  return (
    <SourceProvider source={source.forMachine?.(machine) ?? source}>
      <Named machine={machine} id={id} />
    </SourceProvider>
  );
}

function Named({ machine, id }: { machine: string; id: string }) {
  const title = useMission(id)?.row.data.title;
  return (
    <button
      type="button"
      aria-label={`Project: ${title ?? "unknown"}`}
      className="max-w-full truncate rounded-row hover:text-primary"
      onClick={() => showView({ kind: "mission", machine, id })}
    >
      {title ?? "Project"}
    </button>
  );
}
