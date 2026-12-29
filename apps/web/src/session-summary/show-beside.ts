import { openSessionPage, type Session, useSource } from "../sessions";
import { useToolsPaneBeside } from "../shell";

/** Runs what shows something in the tools pane, on the page of the session when there is no such pane here. */
export function useShowBeside(session: Session) {
  const source = useSource();
  const isBeside = useToolsPaneBeside();
  return (show: () => void) => {
    if (isBeside) show();
    else openSessionPage(source, session, show);
  };
}
