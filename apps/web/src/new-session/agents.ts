import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection, type Agent, type SessionSource } from "../sessions/data";

/** The agents a session can be started with, as the view last asked for them. */
export type AgentList =
  | { status: "loading" }
  | { status: "failed"; message: string }
  | { status: "listed"; agents: readonly Agent[] };

/**
  Lists the agents when the view is drawn and each time the app connects, and again on `reload`.
  The reply to an earlier listing is ignored.
*/
export function useAgentList(source: SessionSource): { list: AgentList; reload: () => void } {
  const [list, setList] = useState<AgentList>({ status: "loading" });
  const latest = useRef(0);
  const connection = useConnection();
  const connected =
    connection.source === "server" && connection.state.state === "connected"
      ? connection.state.connection
      : null;
  const reload = useCallback(() => {
    const listing = ++latest.current;
    setList({ status: "loading" });
    void source.listAgents().then((outcome) => {
      if (listing !== latest.current) return;
      setList(
        outcome.ok
          ? { status: "listed", agents: outcome.value }
          : { status: "failed", message: outcome.failure.message },
      );
    });
  }, [source]);
  useEffect(() => {
    reload();
    return () => {
      latest.current++;
    };
  }, [reload, connected]);
  return { list, reload };
}
