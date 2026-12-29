import { useMemo } from "react";
import {
  failed,
  ready,
  type JoinedProject,
  type Outcome,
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
    if (!machine?.active || !ready(machine.connection)) return [];
    const source = forMachine(project.machine);
    return ready(source.getConnection()) ? [{ project, source }] : [];
  });
}

/** Makes one change to a project on each of its computers that is connected. */
export function useChangeAll(entry: JoinedProject) {
  const root = useSource();
  const machines = useSourceState()?.machines;
  return async (
    change: (target: { project: Project; source: SessionSource }) => Promise<Outcome<void>>,
  ): Promise<Outcome<void>> => {
    const targets = changeable(root, machines, entry);
    if (!targets.length) {
      const names = entry.projects.map(
        ({ machine }) => machines?.find(({ id }) => id === machine)?.name ?? machine,
      );
      return failed(`${names.join(" and ")} is not connected.`);
    }
    const outcomes = await Promise.all(targets.map(change));
    return outcomes.find(({ ok }) => !ok) ?? outcomes[0]!;
  };
}
