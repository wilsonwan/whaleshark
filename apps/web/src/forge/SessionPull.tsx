import { useEffect, useMemo, useRef, useState } from "react";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Session } from "../sessions/model";
import { Revealed } from "../ui/Revealed";
import { Item } from "./Item";
import { forgeNavigation, type ForgeView } from "./navigation";
import { ForgeContext } from "./reads";
import { projectWork } from "./work";

const noLinks = () => {};

/**
  The Forge item view of the session's pull request, for the Pull request tab. It reads and writes
  through the same Forge code and guards, and gives way when the session's link changes.
*/
export function SessionPull({ session }: { session: Session }) {
  const number = session.pullRequest?.number;
  if (number === undefined) return null;
  return <Linked key={session.id + "#" + number} session={session} number={number} />;
}

function Linked({ session, number }: { session: Session; number: number }) {
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  const latest = useRef({ state, session });
  latest.current = { state, session };
  const view = useMemo<ForgeView>(
    () => ({
      kind: "forge",
      machine: session.machine,
      project: session.project,
      tab: "pullRequests",
      item: String(number),
      origin: { session: session.id, url: null },
    }),
    [session.machine, session.project, session.id, number],
  );
  const forge = useMemo(() => source.forge(view.project), [source, view.project]);
  const [message, unavailable] = useState<string>();
  const [reads] = useState(() => new Set<() => void>());
  const [fallback] = useState(projectWork);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!ready(connection)) return null;
  const work = forgeNavigation()?.projectMemory(view.project, forge.current).work ?? fallback;
  const current = () => {
    const linked = latest.current.state?.sessions.find((s) => s.id === view.origin!.session);
    return (
      mounted.current &&
      source.getConnection() === connection &&
      (forge.current?.() ?? true) &&
      linked?.pullRequest?.number === number &&
      !!latest.current.state?.projects.some((p) => p.id === view.project)
    );
  };
  if (message)
    return (
      <p role="alert" className="px-3 py-2">
        <Revealed controls text={message} />
      </p>
    );
  return (
    <section
      aria-label={"Pull request #" + number + " on GitHub"}
      className="flex flex-col gap-3 border-t border-line px-3 py-3 wrap-anywhere"
    >
      <ForgeContext.Provider
        value={{
          reads,
          work,
          view,
          current,
          forge,
          unavailable,
          redirect: noLinks,
          scoped: true,
        }}
      >
        <Item remember={noLinks} />
      </ForgeContext.Provider>
    </section>
  );
}
