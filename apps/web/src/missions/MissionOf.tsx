import { openMission, openMissionWithThread, SourceProvider, useSource } from "../sessions";
import { useMission } from "./use";

interface MissionOfProps {
  machine: string;
  id: string;
  /** The thread that the session belongs to, when it is the session of that. */
  thread: string | undefined;
}

/** Leads from a session of a project back to the project, and to its thread there. */
export function MissionOf(props: MissionOfProps) {
  const source = useSource();
  return (
    <SourceProvider source={source.forMachine?.(props.machine) ?? source}>
      <Named {...props} />
    </SourceProvider>
  );
}

function Named({ machine, id, thread }: MissionOfProps) {
  const title = useMission(id)?.row.data.title;
  return (
    <button
      type="button"
      aria-label={`Project: ${title ?? "unknown"}`}
      className="max-w-full truncate rounded-row hover:text-primary"
      onClick={() =>
        thread === undefined ? openMission(machine, id) : openMissionWithThread(machine, id, thread)
      }
    >
      {title ?? "Project"}
    </button>
  );
}
