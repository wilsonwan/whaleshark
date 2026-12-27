import { useEffect } from "react";
import { ownKept } from "../saved-settings";
import { ready, SourceProvider, useClones, useConnection, useSourceState } from "../sessions";
import { goOn, useBringing } from "./bringing";
import { forgetUnused, keysInUse } from "./forget-unused";
import { type Computer, useComputers } from "./computers";

/** Brings the projects that computers are to get, on each as soon as it is connected. */
export function BringingFollower() {
  return useComputers().map((computer) => (
    <SourceProvider key={computer.id} source={computer.source}>
      <BringTo computer={computer} />
    </SourceProvider>
  ));
}

function BringTo({ computer: { id, source } }: { computer: Computer }) {
  const list = useBringing();
  const connection = useConnection();
  const { clones, current, failure } = useClones();
  const projects = useSourceState()?.projects;
  useEffect(() => {
    if (!ready(connection) || !(current || failure) || !projects) return;
    const keys = projects.flatMap(({ machine, sharedKey }) =>
      machine === id && sharedKey !== undefined ? [sharedKey] : [],
    );
    goOn(source, id, current ? clones : undefined, new Set(keys));
  }, [id, source, list, connection, clones, current, failure, projects]);
  return null;
}

/** Keeps the settings that projects share from growing without end. */
export function UnusedProjectSettings() {
  const state = useSourceState();
  const bringing = useBringing();
  const [machines, projects] = [state?.machines, state?.projects];
  useEffect(() => {
    const keys = machines && projects && keysInUse(machines, projects, bringing);
    if (keys) forgetUnused(ownKept, keys);
  }, [machines, projects, bringing]);
  return null;
}
