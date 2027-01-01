import { useEffect, useMemo, useRef, useState } from "react";
import {
  useConnection,
  useSource,
  type Session,
  openSession,
  sessionTitle,
  stateText,
  sessionOn,
} from "../sessions";
import { StopSubagent } from "../timeline/StopSubagent";
import { SubagentLine, SubagentStopContext } from "../timeline/SubagentLine";
import { useFeed, useSubagentStop } from "../timeline/use-feed";
import { Ellipsis } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Menu, MenuItem, unlessInDialog } from "../ui/Menu";
import { Elapsed } from "../timeline/Jobs";
import type { SubagentItem } from "../timeline/model";
import { formatDuration } from "../timeline/tools";
import { identity } from "./hidden";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { activity } from "./activity";
import { activeSubagent, useSubagents } from "./list";
import { selectTask, useShownTask } from "./shown-task";

/** Each one shown follows a timeline, and a connection follows a limited number of them. */
const followedSessions = 12;

function Doing({ session }: { session: string }) {
  const { view } = useFeed(session);
  const text = activity(view.timeline.items);
  return text ? <Revealed text={text} /> : null;
}

function SessionSubagent({
  session,
  follow,
  last,
}: {
  session: Session;
  follow: boolean;
  last?: SubagentItem;
}) {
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
          {session.model && (
            <>
              {" "}
              · <Revealed text={session.model} />
            </>
          )}
          {session.workingSince !== undefined && (
            <>
              {" "}
              · <Elapsed start={session.workingSince} />
            </>
          )}
          {!activeSubagent(session) && last?.duration != null && (
            <> · {formatDuration(last.duration)}</>
          )}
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
          ) : session.line || last?.result ? (
            <>
              {" "}
              · <Revealed text={session.line?.text || last?.result || ""} controls />
            </>
          ) : null}
        </span>
      </button>
      {activeSubagent(session) && session.archivedAt === null ? (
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

type Entry = Session | SubagentItem;
const nameOf = (entry: Entry) =>
  "state" in entry ? sessionTitle(entry) : entry.name || entry.description || "Subagent";

const finished = (entry: Entry) =>
  "state" in entry ? !activeSubagent(entry) : entry.status !== "running";

const canHide = (entry: Entry) =>
  "state" in entry
    ? !entry.hold &&
      (entry.state === "done" || entry.state === "stopped" || entry.state === "error")
    : entry.status !== "running";

export function SubagentsView({ session }: { session: Session }) {
  const source = useSource();
  const {
    children,
    tasks,
    items,
    hidden,
    setHidden,
    feed,
    reloads,
    hasOlder,
    failed,
    searching,
    retry,
    lookFurther,
  } = useSubagents(session);
  const target = useSubagentStop(session, feed, reloads);
  const asked = useShownTask();
  const stop = useMemo(() => target && { ...target, confirm: true }, [target]);
  const [asking, ask] = useState<Entry>();
  const [showHidden, reveal] = useState(false);
  const [expanded, expand] = useState(true);
  const back = useRef<HTMLButtonElement>(null);
  const selected =
    asked &&
    [...tasks, ...hidden].find(
      (task): task is SubagentItem => !("state" in task) && task.id === asked.id && !task.on,
    );
  useEffect(() => () => selectTask(null), []);
  useEffect(() => {
    if (selected?.id) back.current?.focus();
  }, [selected?.id]);
  const entries: Entry[] = [...children, ...tasks];
  const ended = entries.filter(finished);
  const needsYou = (entry: Entry) => {
    const session = "state" in entry ? entry : sessionOn(source.getState(), entry.on).session;
    return !!session && session.state === "needs-you";
  };
  const active = entries
    .filter((entry) => !finished(entry))
    .sort((a, b) => Number(needsYou(b)) - Number(needsYou(a)));
  function hide(entry: Entry) {
    ask(undefined);
    const latest =
      "state" in entry
        ? source.getState()?.sessions.find((child) => child.id === entry.id)
        : feed?.latest(entry.id);
    if (
      latest &&
      (!("kind" in latest) || latest.kind === "subagent") &&
      canHide(latest) &&
      identity(latest) === identity(entry)
    )
      setHidden(entry, true);
  }
  function row(entry: Entry, index: number) {
    const name = nameOf(entry);
    return (
      <div key={identity(entry)} className="flex min-w-0 items-start gap-1">
        <div className="min-w-0 flex-1 px-1.5">
          {"state" in entry ? (
            <SessionSubagent
              session={entry}
              follow={index < followedSessions}
              last={items.findLast(
                (item): item is SubagentItem => item.kind === "subagent" && item.child === entry.id,
              )}
            />
          ) : (
            <SubagentLine item={entry} inspect={() => selectTask(entry.id)} />
          )}
        </div>
        {canHide(entry) && (
          <Menu
            align="end"
            finalFocus={unlessInDialog}
            trigger={
              <Button variant="quiet" size="small" aria-label={`More for ${name}`}>
                <Ellipsis />
              </Button>
            }
          >
            <MenuItem onClick={() => ask(entry)}>Hide from list</MenuItem>
          </Menu>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label="Subagents"
      className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-12"
      onKeyDown={(event) => {
        if (
          selected &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !document.querySelector('[role="dialog"]')
        ) {
          event.stopPropagation();
          event.preventDefault();
          selectTask(null);
        }
      }}
    >
      <SubagentStopContext.Provider value={stop}>
        {selected && asked ? (
          <div key={selected.id} className="flex flex-col gap-2 px-1.5">
            <Button
              ref={back}
              className="self-start"
              variant="quiet"
              onClick={() => selectTask(null)}
            >
              Back to list
            </Button>
            <SubagentLine item={selected} shown={asked} inspect={() => selectTask(null)} />
          </div>
        ) : (
          <>
            {active.map(row)}
            {ended.length > 0 && (
              <>
                <button
                  type="button"
                  className="rounded-row px-2 py-1.5 text-left text-small font-medium hover:bg-hover"
                  aria-expanded={expanded}
                  onClick={() => expand(!expanded)}
                >
                  {expanded ? "▾" : "▸"} Finished ({ended.length})
                </button>
                {expanded && ended.map(row)}
              </>
            )}
            {hidden.length > 0 && (
              <>
                <Button
                  className="self-start"
                  variant="quiet"
                  aria-expanded={showHidden}
                  onClick={() => reveal(!showHidden)}
                >
                  {showHidden ? "Close hidden" : "Show hidden"} ({hidden.length})
                </Button>
                {showHidden &&
                  hidden.map((entry) => (
                    <div
                      key={identity(entry)}
                      className="flex items-center justify-between gap-2 px-2 text-small"
                    >
                      <span className="truncate">
                        <Revealed text={nameOf(entry)} controls />
                      </span>
                      <Button
                        size="small"
                        onClick={() => {
                          setHidden(entry, false);
                          if (hidden.length === 1) reveal(false);
                        }}
                      >
                        Restore
                      </Button>
                    </div>
                  ))}
              </>
            )}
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
                {!entries.length && !hidden.length && (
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
          </>
        )}
      </SubagentStopContext.Provider>
      {asking && (
        <Dialog
          open
          onOpenChange={() => ask(undefined)}
          title="Hide from list?"
          footer={
            <>
              <Button onClick={() => ask(undefined)}>Cancel</Button>
              <Button variant="primary" onClick={() => hide(asking)}>
                Hide from list
              </Button>
            </>
          }
        >
          <p className="wrap-anywhere">
            Hide <Revealed text={nameOf(asking)} controls /> on this device? Its work remains in the
            conversation.
          </p>
        </Dialog>
      )}
    </section>
  );
}
