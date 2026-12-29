import { useLayoutEffect, useMemo } from "react";
import { useMachines, useMachinesStore } from "../machines";
import { hasSentList, useConnection, useSourceState } from "../sessions";
import {
  chooseShowOnly,
  dropMissingComputers,
  followAgentNames,
  resetShowOnly,
  toggled,
  useChosen,
} from "./show-only";
import type { ShowOnly, ShowOnlyKind } from "./show-only";

/** What the list is limited to here, together with the one computer the app is switched to. */
export function useShowOnly() {
  const chosen = useChosen();
  const state = useSourceState();
  const sessions = state?.sessions;
  const switched = state?.filter ?? null;
  useLayoutEffect(() => {
    if (sessions) followAgentNames(sessions);
  }, [sessions, chosen.agents]);
  const { loaded, machines } = useMachines();
  useLayoutEffect(() => {
    if (loaded) dropMissingComputers(new Set(machines.map(({ id }) => id)));
  }, [loaded, machines]);
  const store = useMachinesStore();
  const only = useMemo<ShowOnly>(
    () => (switched === null ? chosen : { ...chosen, computers: new Set([switched]) }),
    [chosen, switched],
  );
  const additional = useMemo<ShowOnly>(
    () => (switched === null ? chosen : { ...chosen, computers: new Set<string>() }),
    [chosen, switched],
  );
  const endSwitch = () => {
    if (switched !== null) store?.desktop.choose(null);
  };
  const connections = [useConnection(), ...(state?.machines ?? []).map((row) => row.connection)];
  return {
    only,
    /** Whether any computer has sent its list. Until then an empty list says nothing. */
    isListKnown: connections.some(hasSentList),
    /** Limits still to apply to rows already scoped to the switched computer. */
    additional,
    toggle: (kind: ShowOnlyKind, name: string) => {
      if (kind === "computers") endSwitch();
      chooseShowOnly({ [kind]: toggled(only[kind], name) }, sessions);
    },
    setWaiting: (waiting: boolean) => chooseShowOnly({ waiting }),
    clear: () => {
      endSwitch();
      resetShowOnly();
    },
  };
}
