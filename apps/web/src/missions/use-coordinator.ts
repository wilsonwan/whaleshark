import { useMemo, useSyncExternalStore } from "react";
import { focusComposer } from "../composer";
import { uncoverChat } from "../layout";
import { coordinatorOf, missionsOf, openMission, type Session, useSource } from "../sessions";

const nothing = () => () => {};

/** Who coordinates the project that a session is a thread of. Null for every other session. */
export function useCoordinator({ machine, mission, parent }: Session) {
  const source = useSource();
  const id = mission?.part !== undefined && parent == null ? mission.id : null;
  const store = missionsOf(source, machine);
  const read = () =>
    id === null ? undefined : coordinatorOf(source, { kind: "mission", machine, id });
  const session = useSyncExternalStore(store?.subscribe ?? nothing, read, read);
  return useMemo(
    () =>
      id === null || session === undefined
        ? null
        : {
            session,
            showChat() {
              openMission(machine, id, () => {
                uncoverChat();
                requestAnimationFrame(() => focusComposer(session));
              });
            },
          },
    [machine, id, session],
  );
}
