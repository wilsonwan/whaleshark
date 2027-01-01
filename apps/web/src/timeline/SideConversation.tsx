import { watchScrollIntent } from "./follow";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { type Ask, SelectionBar } from "../composer";
import { arrivedAt, useShownPlace, type Session } from "../sessions";
import { WorkingIndicator } from "./Items";
import { rowKey } from "./keep-rows";
import { readerRows } from "./reader";
import { StepView, WorkView } from "./Rows";
import { useTarget, useQuoteAction, useArrival } from "./use-place";
import { AskContext, QuoteAction } from "./selection";
import { SessionAgentProvider } from "./session-agent";
import { SessionFolderProvider, useSessionFolder } from "./session-folder";
import { useConversationFeed } from "./use-feed";
import { groupWork, itemsOf, type StepRow } from "./work";
import { PageError } from "./MessageList";
import { Button } from "../ui/Button";
import { KeepInPlaceContext, ScrollRootContext } from "../ui/keep-in-place";

const positions = new Map<string, number>();

const look = { mode: "Balanced", reasoning: false } as const;

/** The conversation of a side chat, small enough to stand beside its session. */
export function SideConversation({
  chat,
  empty,
  working,
  session,
  ask,
  children,
}: {
  chat: string;
  empty: boolean;
  /** Whether the agent is answering. */
  working: boolean;
  session: Session;
  ask: Ask;
  /** What shows in place of the messages while there are none. */
  children?: ReactNode;
}) {
  const [writer, setWriter] = useState(empty ? session.agent : undefined);
  const current = empty || writer === session.agent ? session.agent : undefined;
  if (writer !== current) setWriter(current);
  const { view, feed, said, loadOlder, loadTo, agent } = useConversationFeed(session, {
    id: chat,
    agent: current,
  });
  const { items, hasOlder } = view.timeline;
  const folder = useSessionFolder(session);
  const [today] = useState(() => new Date().setHours(0, 0, 0, 0));
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const pressed = useRef<Element | null>(null);
  const rows = useMemo(() => groupWork(readerRows(items, look.mode, working)), [items, working]);
  const keepInPlace = useCallback(
    (change: () => void) => {
      const line = pressed.current;
      const before = line?.getBoundingClientRect().top;
      flushSync(change);
      if (scroller && line?.isConnected && before !== undefined)
        scroller.scrollTop += line.getBoundingClientRect().top - before;
    },
    [scroller],
  );
  const toggle = useCallback(
    (steps: readonly StepRow[], open: boolean) =>
      keepInPlace(() =>
        setToggled((map) => {
          const next = new Map(map);
          for (const { id } of steps.flatMap(itemsOf)) next.set(id, open);
          return next;
        }),
      ),
    [keepInPlace],
  );
  const asked = items.findLast((item) => item.kind === "user");
  const since = asked?.time;
  const newest = items.at(-1);
  const pending = useRef<{ before: number; height: number } | null>(null);
  const previousEnd = useRef(0);
  const place = useShownPlace(chat);
  useLayoutEffect(() => {
    if (view.timeline.gap || (place && previousEnd.current > 0)) {
      if (
        [...view.timeline.versions.values()].some(
          (item) => item.kind === "user" && item.seq > previousEnd.current,
        )
      ) {
        pending.current = null;
        if (place) arrivedAt(place);
        feed?.returnToLatest();
      }
      if (view.timeline.gap) return;
    }
    if (scroller && asked && asked.seq > previousEnd.current) scroller.scrollTop = 0;
    previousEnd.current = newest?.seq ?? 0;
  }, [scroller, asked, newest, view.timeline, feed, place]);
  const address = JSON.stringify([session.machine, session.id, chat]);
  const ready = !!newest;
  useLayoutEffect(() => {
    if (!scroller || !ready) return;
    const saved = positions.get(address);
    if (saved !== undefined) scroller.scrollTop = saved;
    return () => {
      if (scroller.scrollTop) positions.set(address, scroller.scrollTop);
      else positions.delete(address);
    };
  }, [scroller, ready, address]);
  const [target, setTarget] = useTarget();
  const { quoteAction } = useQuoteAction(chat, view);
  const retryArrival = useArrival(chat, view, loadTo, {}, (seq) => {
    const row = scroller?.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
    if (!row || !scroller) return;
    scroller.scrollTop +=
      row.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 48;
    setTarget(seq);
  });
  useLayoutEffect(() => {
    if (!scroller || view.loadingOlder) return;
    const previous = pending.current;
    if (!view.retryNewer) pending.current = null;
    if (previous && previous.before !== view.timeline.gap?.before)
      scroller.scrollTop -= scroller.scrollHeight - previous.height;
    const gap = view.timeline.gap;
    if (!gap) return;
    const read = () => {
      if (scroller.scrollTop < -scroller.clientHeight) return;
      pending.current = { before: gap.before, height: scroller.scrollHeight };
      feed?.loadNewer();
    };
    const stopIntent = watchScrollIntent(scroller, read);
    scroller.addEventListener("scroll", read);
    if (previous?.before !== gap.before) read();
    return () => {
      scroller.removeEventListener("scroll", read);
      stopIntent();
    };
  }, [scroller, feed, view.timeline.gap, view.loadingOlder, view.retryNewer]);
  const retryNewer =
    view.retryNewer &&
    (() => {
      if (scroller && pending.current) pending.current.height = scroller.scrollHeight;
      view.retryNewer?.();
    });
  const last = rows.at(-1);
  const writing = newest?.kind === "agent" && newest.streaming;
  if (children) return children;
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PageError retry={retryArrival} retryNewer={retryNewer} />
      <section
        ref={setScroller}
        aria-label="Side chat messages"
        tabIndex={0}
        onClickCapture={(event) => {
          pressed.current = event.target instanceof Element ? event.target : null;
        }}
        className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto outline-offset-[-2px] select-text"
      >
        <div className="mb-auto flex w-full min-w-0 flex-col gap-4 px-4 pt-2 pb-4">
          {hasOlder && (
            <Button className="self-center" disabled={view.loadingOlder} onClick={loadOlder}>
              Show earlier messages
            </Button>
          )}
          <SessionAgentProvider value={agent}>
            <SessionFolderProvider value={folder}>
              <KeepInPlaceContext.Provider value={keepInPlace}>
                <ScrollRootContext.Provider value={scroller}>
                  <QuoteAction.Provider value={quoteAction}>
                    <AskContext.Provider value={ask}>
                      {rows.map((row) =>
                        row.kind === "work" ? (
                          <WorkView
                            key={rowKey(row)}
                            row={row}
                            {...look}
                            now={today}
                            working={working}
                            newest={row === last}
                            since={since}
                            toggled={toggled}
                            onToggle={toggle}
                          />
                        ) : row.kind === "entry" || row.kind === "files" ? (
                          <StepView
                            target={row.kind === "entry" && row.item.seq === target}
                            key={rowKey(row)}
                            row={row}
                            {...look}
                            now={today}
                          />
                        ) : null,
                      )}
                    </AskContext.Provider>
                  </QuoteAction.Provider>
                </ScrollRootContext.Provider>
              </KeepInPlaceContext.Provider>
            </SessionFolderProvider>
          </SessionAgentProvider>
          {working && !writing && last?.kind !== "work" && (
            <WorkingIndicator hold={null} now={today} since={since} />
          )}
        </div>
      </section>
      <SelectionBar root={scroller} ask={ask} />
      <div aria-live="polite" className="sr-only">
        {said.map((entry) => (
          <p key={entry.key}>{entry.text}</p>
        ))}
      </div>
    </div>
  );
}
