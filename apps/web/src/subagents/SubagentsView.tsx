import { useMemo, useRef, useState } from "react";
import { agentRunning } from "../sessions/current";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { byLastActivity, type Session } from "../sessions/model";
import { openSession } from "../sessions/open";
import { stateText } from "../sessions/SessionRow";
import { families, sessionTitle } from "../sessions/subagents";
import { StopSubagent } from "../timeline/StopSubagent";
import { SubagentLine, SubagentStopContext } from "../timeline/SubagentLine";
import type { SubagentItem } from "../timeline/model";
import { useEarlier, useFeed, useSubagentStop } from "../timeline/use-feed";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { activity } from "./activity";

const itemsPerLook = 500;
/** Each one shown follows a timeline, and a connection follows a limited number of them. */
const followedSessions = 12;

const active = (session: Session) => agentRunning(session) || session.hold !== null;

function Doing({ session }: { session: string }) {
  const { view } = useFeed(session);
  const text = activity(view.timeline.items);
  return text ? <Revealed text={text} /> : null;
}

function SessionSubagent({ session, follow }: { session: Session; follow: boolean }) {
  const source = useSource();
  const connection = useConnection();
  const opener = useRef<HTMLButtonElement>(null);
  const title = sessionTitle(session);
  const online = connection.source === "sample" || connection.live;
  return (
    <article
      aria-label={title}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-y-1"
    >
      <button
        ref={opener}
        type="button"
        aria-label={`Open session ${title}`}
        onClick={() => openSession(source, session)}
        className="flex min-w-0 flex-col rounded-md px-1.5 py-1 text-left text-ui hover:bg-hover"
      >
        <span className="flex w-full items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">
            <bdi>{title}</bdi>
          </span>
          <Badge className="shrink-0">{stateText(session)}</Badge>
        </span>
        <span className="w-full truncate text-small text-muted">
          <Revealed text={session.agentName} />
          {session.archivedAt !== null && " · Archived"}
          {session.hold ? (
            <>
              {" · "}
              <Revealed text={session.hold.reason} />
            </>
          ) : session.state === "working" && follow ? (
            <>
              {" · "}
              <Doing session={session.id} />
            </>
          ) : null}
        </span>
      </button>
      {active(session) ? (
        <StopSubagent
          confirm
          name={title}
          enabled={online}
          stop={() => source.stop(session.id)}
          fallbackFocus={opener}
        />
      ) : null}
    </article>
  );
}

function byRunning<Entry>(entries: readonly Entry[], running: (entry: Entry) => boolean) {
  return [...entries.filter(running), ...entries.filter((entry) => !running(entry))];
}

export function SubagentsView({ session }: { session: Session }) {
  const state = useSourceState();
  const children = byRunning(
    byLastActivity(families(state?.sessions).descendants.get(session.id) ?? []),
    active,
  );
  const { view, feed, loadOlder } = useFeed(session.id);
  const { timeline, loadingOlder, reloads } = view;
  const target = useSubagentStop(session, feed, reloads);
  const stop = useMemo(() => target && { ...target, confirm: true }, [target]);
  const [looks, setLooks] = useState(1);
  const looking = timeline.items.length < looks * itemsPerLook;
  const { failed, retry } = useEarlier(timeline, loadingOlder, looking, loadOlder);
  const tasks = byRunning(
    timeline.items.filter((item): item is SubagentItem => item.kind === "subagent").reverse(),
    (item) => item.status === "running",
  );
  const searching = !timeline.loaded || (timeline.hasOlder && looking && !failed);
  return (
    <section
      aria-label="Subagents"
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3"
    >
      {children.map((child, index) => (
        <SessionSubagent key={child.id} session={child} follow={index < followedSessions} />
      ))}
      <SubagentStopContext.Provider value={stop}>
        <div className="flex flex-col gap-1 px-1.5">
          {tasks.map((item) => (
            <SubagentLine key={item.id} item={item} />
          ))}
        </div>
      </SubagentStopContext.Provider>
      {failed ? (
        <div role="alert" className="flex items-center gap-2 p-1.5 text-small">
          <span className="text-muted">Could not read the earlier conversation.</span>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : searching ? (
        <p role="status" className="p-1.5 text-small text-muted">
          Looking for subagents…
        </p>
      ) : (
        <>
          {children.length + tasks.length === 0 && (
            <p className="m-auto p-4 text-center text-muted">
              {timeline.hasOlder
                ? "No subagents in the newest part of this conversation"
                : "This session has no subagents"}
            </p>
          )}
          {timeline.hasOlder && (
            <Button className="self-center" onClick={() => setLooks(looks + 1)}>
              Look further back
            </Button>
          )}
        </>
      )}
    </section>
  );
}
