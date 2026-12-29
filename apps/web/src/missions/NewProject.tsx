import { Activity, useLayoutEffect, useState } from "react";
import { seenView, useHistory } from "../history/history";
import { newMachine } from "../new-session";
import { NewMission } from "./NewMission";
import { closeNewProject, setCanStartProject, useNewProjectOpen } from "./new-project";
import { useMissions } from "./use";

/** The form for a new project, wherever it was asked for. One that is not finished waits behind Settings. */
export function NewProject() {
  const { machines } = useMissions();
  const isOpen = useNewProjectOpen();
  const [chosen, choose] = useState<string>();
  const [machine, setMachine] = useState<string>();
  const isSettings = seenView(useHistory()).kind === "settings";
  const [beganInSettings, setBegan] = useState(false);
  const isPossible = machines.length > 0;
  useLayoutEffect(() => {
    setCanStartProject(isPossible);
    return () => setCanStartProject(false);
  }, [isPossible]);
  useLayoutEffect(() => closeNewProject, []);
  if (!isOpen && machine !== undefined) setMachine(undefined);
  if (isOpen && machine === undefined && isPossible) {
    setMachine([chosen, newMachine(), machines[0]].find((id) => id && machines.includes(id)));
    setBegan(isSettings);
  }
  if (!isOpen || machine === undefined) return null;
  return (
    <Activity mode={isSettings && !beganInSettings ? "hidden" : "visible"}>
      <NewMission
        machine={machine}
        machines={machines}
        onComputer={(id) => {
          choose(id);
          setMachine(id);
        }}
        onClose={closeNewProject}
      />
    </Activity>
  );
}
