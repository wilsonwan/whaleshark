import { useMemo } from "react";
import { useMachinesStore } from "../machines";
import { useSourceState } from "../sessions";
import { chooseShowOnly, resetShowOnly, toggled, useChosen } from "./show-only";
import type { ShowOnly, ShowOnlyKind } from "./show-only";

/** What the list is limited to here, together with the one computer the app is switched to. */
export function useShowOnly() {
  const chosen = useChosen();
  const switched = useSourceState()?.filter ?? null;
  const store = useMachinesStore();
  const only = useMemo<ShowOnly>(
    () => (switched === null ? chosen : { ...chosen, computers: new Set([switched]) }),
    [chosen, switched],
  );
  const endSwitch = () => {
    if (switched !== null) store?.desktop.choose(null);
  };
  return {
    only,
    /** The same without that computer. */
    chosen,
    toggle: (kind: ShowOnlyKind, name: string) => {
      if (kind === "computers") endSwitch();
      chooseShowOnly({ [kind]: toggled(only[kind], name) });
    },
    setWaiting: (waiting: boolean) => chooseShowOnly({ waiting }),
    clear: () => {
      endSwitch();
      resetShowOnly();
    },
  };
}
