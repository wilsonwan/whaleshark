import { useMemo } from "react";
import {
  ready,
  type JoinedProject,
  type Project,
  type SessionSource,
  type SourceMachine,
  useSource,
  useSourceState,
} from "../sessions";

/** A computer that the app knows, also while it is not connected. */
export interface Computer {
  id: string;
  name: string;
  isReady: boolean;
  source: SessionSource;
}

const none: readonly SourceMachine[] = [];

/** Every computer the app knows, or none while it only has the one. */
export function useComputers(): readonly Computer[] {
  const { forMachine } = useSource();
  const machines = useSourceState()?.machines ?? none;
  return useMemo(
    () =>
      !forMachine || machines.length < 2
        ? []
        : machines.map(({ id, name, active, connection }) => ({
            id,
            name,
            isReady: active && ready(connection),
            source: forMachine(id),
          })),
    [forMachine, machines],
  );
}

/** The projects of an entry that can be changed now, each with the source of its computer. */
export function changeable(
  root: SessionSource,
  machines: readonly SourceMachine[] | undefined,
  { projects }: Pick<JoinedProject, "projects">,
): { project: Project; source: SessionSource }[] {
  const { forMachine } = root;
  if (!forMachine) return projects.map((project) => ({ project, source: root }));
  return projects.flatMap((project) => {
    const machine = machines?.find(({ id }) => id === project.machine);
    return machine?.active && ready(machine.connection)
      ? [{ project, source: forMachine(project.machine) }]
      : [];
  });
}
