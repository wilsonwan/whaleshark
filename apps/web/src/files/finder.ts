import { useLayoutEffect, useRef, useState } from "react";
import { machineOf } from "../composer/drafts";
import { plainText } from "../git/paths";
import { currentView, useHistory } from "../history/history";
import { useConnection, useSource, useSourceState, type SessionSource } from "../sessions/data";
import { connectionId } from "./context";
import { maxFindQueryLength, maxFindPaths } from "./source";

type Reply = Awaited<ReturnType<SessionSource["findFiles"]>>;

export function useFileMatches(open: boolean, fileMode: boolean, query: string) {
  const source = useSource();
  const state = useSourceState();
  const view = currentView(useHistory());
  const session =
    view.kind === "session" && state?.sessions.some((s) => s.id === view.id) ? view.id : null;
  const fallback = useConnection();
  const owner = state?.sessions.find((s) => s.id === session)?.machine;
  const status = state?.machines.find((m) => m.id === owner)?.connection ?? fallback;
  const machine = machineOf(status);
  const connection = connectionId(status);
  const wanted = open && (fileMode || !!query);
  const tooLong =
    query.length > maxFindQueryLength * 2 || Array.from(query).length > maxFindQueryLength;
  const running = useRef(false);
  const waiting = useRef<(() => void) | null>(null);
  const [reply, setReply] = useState<Reply>();
  useLayoutEffect(() => {
    setReply(undefined);
    if (!wanted || !session || tooLong || connection === null) return;
    let active = true;
    const find = () => {
      running.current = true;
      waiting.current = null;
      void source.findFiles({ session }, query).then((result) => {
        if (active) setReply(result);
        running.current = false;
        waiting.current?.();
      });
    };
    if (running.current) waiting.current = find;
    else find();
    return () => {
      active = false;
      waiting.current = null;
    };
  }, [source, session, machine, connection, wanted, query, tooLong]);
  if (!wanted || (!session && !fileMode)) return null;
  if (!session) return { message: "Open a session to find its files" };
  if (tooLong) return { message: "No file matches." };
  if (connection === null) return { message: "Not connected" };
  if (!reply) return { message: "Finding files…" };
  if (!reply.ok) return { message: plainText(reply.failure.message) };
  const { paths, complete } = reply.value;
  return {
    paths: paths.slice(0, maxFindPaths),
    message: paths.length ? "" : "No file matches.",
    incomplete: !complete,
  };
}
