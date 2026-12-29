import { useToolsPaneBeside } from "../shell";
import { useSource } from "./data";
import type { Session } from "./model";
import { openSessionPage } from "./open";

/** Opens the session page first when the current conversation has no room for its tools. */
export function useShowBeside(session: Session) {
  const source = useSource();
  const isBeside = useToolsPaneBeside();
  return (show: () => void) => {
    if (isBeside) show();
    else openSessionPage(source, session, show);
  };
}
