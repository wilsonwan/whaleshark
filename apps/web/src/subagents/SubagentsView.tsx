import { useMemo, useRef } from "react";
import { useConnection, useSource, type Session, openSession, sessionTitle } from "../sessions";
import { stateText } from "../sessions";
import { StopSubagent } from "../timeline/StopSubagent";
import { SubagentLine, SubagentStopContext } from "../timeline/SubagentLine";
import { useFeed, useSubagentStop } from "../timeline/use-feed";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { activity } from "./activity";
import { activeSubagent, useSubagents } from "./list";
import { useShownTask } from "./shown-task";

/** Each one shown follows a timeline, and a connection follows a limited number of them. */
const followedSessions = 12;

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
        className="flex min-w-0 flex-col rounded-row px-1.5 py-1 text-left text-ui hover:bg-hover"
      >
        <span className="flex w-full items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">
            <bdi>{title}</bdi>
          </span>
          <span className="shrink-0 text-small text-muted">{stateText(session)}</span>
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
      {activeSubagent(session) ? (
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

export function SubagentsView({ session }: { session: Session }) {
  const { children, tasks, feed, reloads, hasOlder, failed, searching, retry, lookFurther } =
    useSubagents(session);
  const target = useSubagentStop(session, feed, reloads);
  const asked = useShownTask();
  const stop = useMemo(() => target && { ...target, confirm: true }, [target]);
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
            <SubagentLine
              key={item.id}
              item={item}
              shown={asked?.id === item.id ? asked : undefined}
            />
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
              {hasOlder
                ? "No subagents in the newest part of this conversation"
                : "This session has no subagents"}
            </p>
          )}
          {hasOlder && (
            <Button className="self-center" onClick={lookFurther}>
              Look further back
            </Button>
          )}
        </>
      )}
    </section>
  );
}
