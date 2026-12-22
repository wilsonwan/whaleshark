import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Session } from "../sessions/model";
import { Revealed } from "../ui/Revealed";
import { forgeRegion } from "../git/PullRequestSection";
import { Item } from "./Item";
import { ReviewLeaveGuard } from "./LeaveGuard";
import { forgeNavigation, type ForgeView } from "./navigation";
import { ForgeContext } from "./reads";
import { projectWork } from "./work";

const noLinks = () => {};

export interface PullLink {
  number: number;
  url: string | null;
  /** The key of the repository the item must be in. */
  repository: string;
  linked: () => boolean;
}

/**
  The Forge item view of the session's pull request, for the Pull request tab, with `extras` under
  its header. It reads and writes through the same Forge code and guards, and gives way when the
  session's link changes. It stays hidden until the item is read; `onShown` says when it shows.
*/
export function SessionPull({
  session,
  link,
  extras,
  onShown,
  onRefresh,
}: {
  session: Session;
  /** One of the session's pull requests. The main one when absent. */
  link?: PullLink;
  extras?: ReactNode;
  onShown?: (shown: boolean) => void;
  onRefresh?: () => void;
}) {
  const number = link ? link.number : session.pullRequest?.number;
  if (number === undefined) return null;
  return (
    <Linked
      key={session.id + "#" + number}
      session={session}
      number={number}
      link={link}
      extras={extras}
      onShown={onShown}
      onRefresh={onRefresh}
    />
  );
}

function Linked({
  session,
  number,
  link,
  extras,
  onShown,
  onRefresh,
}: {
  session: Session;
  number: number;
  link?: PullLink;
  extras?: ReactNode;
  onShown?: (shown: boolean) => void;
  onRefresh?: () => void;
}) {
  const [shown, setShown] = useState(false);
  const show = useCallback(
    (next: boolean) => {
      setShown(next);
      onShown?.(next);
    },
    [onShown],
  );
  useEffect(() => () => onShown?.(false), [onShown]);
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  const latest = useRef({ state, session });
  latest.current = { state, session };
  const { url = null, repository } = link ?? {};
  const view = useMemo<ForgeView>(
    () => ({
      kind: "forge",
      machine: session.machine,
      project: session.project,
      tab: "pullRequests",
      item: String(number),
      ...(repository !== undefined && { repository }),
      origin: { session: session.id, url },
    }),
    [session.machine, session.project, session.id, number, repository, url],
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
      !!linked &&
      (link ? link.linked() : linked.pullRequest?.number === number) &&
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
      hidden={!shown}
      aria-label={forgeRegion(number)}
      className="flex flex-col gap-3 px-3 py-3 wrap-anywhere"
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
        <ReviewLeaveGuard work={() => work}>
          <Item remember={noLinks} extras={shown && extras} onShown={show} onRefresh={onRefresh} />
        </ReviewLeaveGuard>
      </ForgeContext.Provider>
    </section>
  );
}
