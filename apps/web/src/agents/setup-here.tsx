import { useRef, useState, useSyncExternalStore } from "react";
import { listAgents, type AgentList } from "../new-session";
import { useConnection, useSource } from "../sessions";
import { SetupDialog, type Selection } from "./SetupDialog";
import { setupsOf } from "./setups";

/** What gets the agents of the source's computer ready, with the dialog of the run that is open. */
export function useSetupHere({
  list,
  place,
  focusInstead,
}: {
  list: AgentList;
  /** The computer the agents are on, as it reads inside a sentence. */
  place: string;
  /** Takes the focus after the dialog when the button that opened it is gone. */
  focusInstead: () => HTMLElement | null | undefined;
}) {
  const source = useSource();
  const connection = useConnection();
  const setups = setupsOf(
    source,
    connection.source === "server" ? (connection.state.machine ?? "") : "",
  );
  useSyncExternalStore(setups.subscribe, setups.snapshot, setups.snapshot);
  const [selection, select] = useState<Selection | null>(null);
  const opener = useRef<Element | null>(null);
  return {
    setups,
    open: (next: Selection | null) => {
      if (!selection) opener.current = document.activeElement;
      select(next);
    },
    failure: selection ? null : setups.error,
    dialog: selection && (
      <SetupDialog
        key={selection.run?.summary.id ?? selection.action}
        setups={setups}
        selection={selection}
        machine={place}
        select={select}
        list={list}
        reload={() => listAgents(source)}
        finalFocus={() => (!opener.current?.isConnected && focusInstead()) || true}
      />
    ),
  };
}
