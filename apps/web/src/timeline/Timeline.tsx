import { ArrowDown, LoaderCircle } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { capabilitiesOf, useCapabilities } from "../new-session/agents";
import { useConnection, useSource, type SessionSource } from "../sessions/data";
import { SubagentStopContext } from "./SubagentLine";
import type { Session } from "../sessions/model";
import { openFeed, type Feed, type FeedView } from "./feed";
import { distanceFromEnd, nextFollowing, type FollowInput } from "./follow";
import { KeepInPlaceContext, ScrollRootContext } from "../ui/keep-in-place";
import { isLine, isTurnPart, showsHeader, TimelineEntry, WorkingIndicator } from "./Items";
import type { SubagentItem, TimelineItem } from "./model";
import { emptyTimeline } from "./merge";

/** How long after a wheel, key or touch a scroll counts as the user's own. */
const intentWindow = 250;

/** How many announcements the live region keeps, so the same words can be said again. */
const announcementsKept = 3;

/** Reads the open session's timeline through a feed, for as long as the view shows it. */
function useFeed(session: string) {
  const source = useSource();
  const [held, setHeld] = useState<{
    source: SessionSource;
    session: string;
    feed: Feed;
    view: FeedView;
  } | null>(null);
  const [said, setSaid] = useState<ReadonlyArray<{ key: number; text: string }>>([]);

  useEffect(() => {
    let key = 0;
    const opened = openFeed(source, session, {
      announce: (text) =>
        setSaid((list) => [...list, { key: ++key, text }].slice(-announcementsKept)),
    });
    const update = () => setHeld({ source, session, feed: opened, view: opened.getView() });
    const unsubscribe = opened.subscribe(update);
    update();
    return () => {
      unsubscribe();
      opened.close();
    };
  }, [source, session]);
  const current = held?.source === source && held.session === session ? held : null;
  const feed = current?.feed;
  const view = current?.view ?? { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };
  const loadOlder = useCallback(() => feed?.loadOlder(), [feed]);
  return { view, feed, said, loadOlder };
}

function useSubagentStop({ id, agent }: Session, feed: Feed | undefined, reloads: number) {
  const source = useSource();
  const connection = useConnection();
  const { stopSubagent } = useCapabilities(source, agent);
  return useMemo(() => {
    if (!feed) return null;
    let route: [string, number] | null = null;
    if (connection.source === "server") {
      if (connection.state.state !== "connected") return null;
      route = [connection.state.machine, connection.state.connection];
    }
    return {
      key: JSON.stringify([id, agent, route, reloads]),
      enabled: stopSubagent && (connection.source !== "server" || connection.live),
      stop(item: SubagentItem) {
        const latest = feed.latest(item.id);
        const current = source.getState()?.sessions.find((session) => session.id === id);
        if (
          source.getConnection() !== connection ||
          current?.agent !== agent ||
          !capabilitiesOf(source, agent).stopSubagent ||
          feed.getView().reloads !== reloads ||
          latest?.kind !== "subagent" ||
          latest.status !== "running" ||
          latest.seq !== item.seq
        )
          return;
        return source.stopSubagent(id, item.id);
      },
    };
  }, [source, connection, id, agent, stopSubagent, feed, reloads]);
}

function useToday() {
  const today = new Date().setHours(0, 0, 0, 0);
  const [, refresh] = useReducer((tick: number) => tick + 1, 0);
  useEffect(() => {
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const timer = setTimeout(refresh, Math.max(0, tomorrow.getTime() - Date.now()));
    return () => clearTimeout(timer);
  }, [today]);
  return today;
}

/**
  The part of an item that holds its text. An agent message's header can come or go when the
  item before it loads, so what the user reads is kept in place by its text, not its top.
*/
const bodyOf = (entry: HTMLElement) => entry.querySelector<HTMLElement>("[data-body]") ?? entry;

const awayKeys = new Set(["ArrowUp", "PageUp", "Home"]);
const scrollKeys = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/** Each item with how it is drawn after the items before it. */
function drawnItems(items: readonly TimelineItem[]) {
  let speaker: TimelineItem | undefined;
  return items.map((item, index) => {
    const header = item.kind === "agent" && showsHeader(speaker, item);
    const tight = isLine(item) && isLine(items[index - 1]);
    if (!isTurnPart(item)) speaker = item;
    return { item, header, tight };
  });
}

/** What the session view can ask of its timeline. */
export interface TimelineHandle {
  /** Goes to the end at once, and follows it. */
  followEnd(): void;
}

/** The open session's conversation. It fills the session view's body and scrolls on its own. */
export function Timeline({ session, handle }: { session: Session; handle?: Ref<TimelineHandle> }) {
  const { view, feed, said, loadOlder } = useFeed(session.id);
  const stop = useSubagentStop(session, feed, view.reloads);
  const { items, loaded } = view.timeline;
  const now = useToday();
  const working = session.state === "working" || session.hold !== null;
  const empty = loaded && items.length === 0 && !view.loadingOlder;

  const scroller = useRef<HTMLElement>(null);
  /** The scroller, once drawn, for parts that need to know what is on screen. */
  const [scrollRoot, setScrollRoot] = useState<HTMLElement | null>(null);
  const scrollerRef = useCallback((element: HTMLElement | null) => {
    scroller.current = element;
    setScrollRoot(element);
  }, []);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [followingShown, setFollowingShown] = useState(true);
  /** The newest item's `seq` when following stopped. */
  const [newestAtStop, setNewestAtStop] = useState<number | null>(null);
  const newest = items.at(-1)?.seq ?? 0;
  const newestRef = useRef(newest);
  /** The first item on screen and its distance from the top of the view. */
  const anchor = useRef<{ seq: number; offset: number } | null>(null);
  const lastTop = useRef(0);
  const intentUntil = useRef(0);
  const dragging = useRef(false);

  const follow = useCallback((input: FollowInput) => {
    const next = nextFollowing(following.current, input);
    if (next === following.current) return;
    following.current = next;
    setFollowingShown(next);
    setNewestAtStop(next ? null : newestRef.current);
  }, []);

  const entries = () => content.current?.querySelectorAll<HTMLElement>(":scope > [data-seq]") ?? [];

  const recordAnchor = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    const top = element.getBoundingClientRect().top;
    const list = entries();
    let low = 0;
    let high = list.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (list[middle]!.getBoundingClientRect().bottom <= top) low = middle + 1;
      else high = middle;
    }
    const first = list[low];
    anchor.current = first
      ? { seq: Number(first.dataset.seq), offset: bodyOf(first).getBoundingClientRect().top - top }
      : null;
  }, []);

  const loadIfNearTop = useCallback(() => {
    const element = scroller.current;
    const oldest = entries()[0];
    if (!element || !oldest) return;
    const fromTop = oldest.getBoundingClientRect().top - element.getBoundingClientRect().top;
    if (fromTop > -element.clientHeight) loadOlder();
  }, [loadOlder]);

  /** Scrolls so the anchor is where it was taken. */
  const restoreAnchor = useCallback((element: HTMLElement) => {
    if (!anchor.current) return;
    const { seq, offset } = anchor.current;
    const entry = content.current?.querySelector<HTMLElement>(`:scope > [data-seq="${seq}"]`);
    if (!entry) return;
    const moved =
      bodyOf(entry).getBoundingClientRect().top - element.getBoundingClientRect().top - offset;
    if (Math.abs(moved) >= 0.5) element.scrollTop += moved;
  }, []);

  /** After any change of size: keep the end in view, or keep what the user reads in place. */
  const settle = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    if (following.current) {
      element.scrollTop = element.scrollHeight;
    } else if (element.scrollTop !== lastTop.current) {
      // The view scrolled since the anchor was taken, and its scroll event has not run yet.
      // Where the user scrolled to is what they read, so the anchor is taken again there.
      recordAnchor();
    } else {
      restoreAnchor(element);
    }
    lastTop.current = element.scrollTop;
    recordAnchor();
    loadIfNearTop();
  }, [recordAnchor, restoreAnchor, loadIfNearTop]);

  /**
    Opens or closes something in an item, such as a tool line's details, keeping what is above
    it in place. When following, the end is kept in view only while that moves nothing.
  */
  const keepInPlace = useCallback(
    (change: () => void) => {
      const element = scroller.current;
      if (!element) {
        change();
        return;
      }
      recordAnchor();
      flushSync(change);
      restoreAnchor(element);
      if (following.current) {
        if (distanceFromEnd(element) > 0) follow({ kind: "user-away" });
        else element.scrollTop = element.scrollHeight;
      }
      lastTop.current = element.scrollTop;
      recordAnchor();
    },
    [recordAnchor, restoreAnchor, follow],
  );

  useLayoutEffect(() => {
    newestRef.current = newest;
  }, [newest]);

  useLayoutEffect(() => {
    if (view.reloads > 0) follow({ kind: "jump" });
  }, [view.reloads, follow]);

  useLayoutEffect(settle, [settle, items, view.loadingOlder, working, loaded]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => settle());
    observer.observe(element);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
    // The column is a new element whenever the session stops or starts being empty.
  }, [settle, empty]);

  // The user's own scrolling: the wheel, the scrollbar, a touch or a key.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const intend = () => (intentUntil.current = performance.now() + intentWindow);
    const away = () => {
      if (element.scrollTop > 0) follow({ kind: "user-away" });
    };
    let touchY = 0;
    const onWheel = (event: WheelEvent) => {
      intend();
      if (event.deltaY < 0) away();
    };
    const onKey = (event: KeyboardEvent) => {
      if (!scrollKeys.has(event.key)) return;
      intend();
      if (awayKeys.has(event.key) || (event.key === " " && event.shiftKey)) away();
    };
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? 0;
      intend();
    };
    const onTouchMove = (event: TouchEvent) => {
      intend();
      const y = event.touches[0]?.clientY ?? touchY;
      if (y > touchY) away();
      touchY = y;
    };
    const onPointerDown = (event: PointerEvent) => {
      // Only a press on the scrollbar, which lies outside the client area.
      if (event.target !== element || event.offsetX < element.clientWidth) return;
      dragging.current = true;
      away();
    };
    const onPointerUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      intend();
      follow({
        kind: "user-scroll",
        previousTop: element.scrollTop,
        top: element.scrollTop,
        distanceFromEnd: distanceFromEnd(element),
      });
    };
    const onScroll = () => {
      const top = element.scrollTop;
      if (dragging.current || performance.now() < intentUntil.current) {
        follow({
          kind: "user-scroll",
          previousTop: lastTop.current,
          top,
          distanceFromEnd: distanceFromEnd(element),
        });
      }
      lastTop.current = top;
      recordAnchor();
      loadIfNearTop();
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("keydown", onKey);
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("keydown", onKey);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("scroll", onScroll);
    };
  }, [follow, recordAnchor, loadIfNearTop]);

  const jumpToLatest = () => {
    const element = scroller.current;
    follow({ kind: "jump" });
    if (!element) return;
    const reduced = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    if (!reduced && typeof element.scrollTo === "function") {
      element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    } else {
      element.scrollTop = element.scrollHeight;
    }
  };

  useImperativeHandle(
    handle,
    () => ({
      followEnd() {
        follow({ kind: "jump" });
        const element = scroller.current;
        if (element) element.scrollTop = element.scrollHeight;
      },
    }),
    [follow],
  );

  const indicator = working ? <WorkingIndicator hold={session.hold} now={now} /> : null;
  const dot = newestAtStop !== null && newest > newestAtStop;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <section
        ref={scrollerRef}
        aria-label="Conversation"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto outline-offset-[-2px] select-text [overflow-anchor:none] [scrollbar-gutter:stable_both-edges]"
      >
        {empty ? (
          <div
            key="empty"
            className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center"
          >
            <p className="text-muted">No messages yet</p>
            {indicator}
          </div>
        ) : (
          <div
            key="column"
            ref={content}
            data-column
            className="mx-auto flex w-full max-w-[calc(780px+32px)] min-w-0 flex-col gap-[16px] px-[16px] pt-4 pb-6"
          >
            {view.loadingOlder ? (
              <p className="flex items-center justify-center gap-1.5 text-small text-muted">
                <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
                Loading earlier messages
              </p>
            ) : null}
            <KeepInPlaceContext.Provider value={keepInPlace}>
              <ScrollRootContext.Provider value={scrollRoot}>
                <SubagentStopContext.Provider value={stop}>
                  {drawnItems(items).map(({ item, header, tight }) => (
                    <TimelineEntry
                      key={item.id}
                      item={item}
                      header={header}
                      tight={tight}
                      now={now}
                    />
                  ))}
                </SubagentStopContext.Provider>
              </ScrollRootContext.Provider>
            </KeepInPlaceContext.Provider>
            {indicator}
          </div>
        )}
      </section>
      {followingShown ? null : (
        <button
          type="button"
          onClick={jumpToLatest}
          className="floating-layer absolute bottom-4 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full px-3 text-small text-primary hover:bg-hover [&_svg]:size-3.5 [&_svg]:stroke-[1.75]"
        >
          <ArrowDown aria-hidden />
          Jump to latest
          {dot ? (
            <span data-new aria-hidden className="size-[6px] shrink-0 rounded-full bg-accent" />
          ) : null}
        </button>
      )}
      <div aria-live="polite" className="sr-only">
        {said.map((entry) => (
          <p key={entry.key}>{entry.text}</p>
        ))}
      </div>
    </div>
  );
}
