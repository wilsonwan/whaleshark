import { goOnFeature, installDeviceToolsName, type SessionLinks } from "@whaleshark/protocol";
import { AgentToolsProgress } from "../devices";
import { PageHeader } from "../shell";
import { CitationIcons, cachedIcons } from "../markdown";
import { PicturesSession, ThreadLinks } from "../pictures";
import { ReadingSession, ReadingFollower, useReadAloud, useReadFromHere } from "../read-aloud";
import { useModelList } from "../new-session/models";
import { GuestEye } from "../guests";
import { MessageActionsContext, useMessageActions, WentBack } from "../going-back";
import { composerColumn, machineOf, sessionDraft, SelectionBar, useWordActions } from "../composer";
import { reportFolds, withReports } from "./report-folds";
import { conversationRows, withTurnWork } from "./conversation-rows";
import { readerRows, turnNames } from "./reader";
import { useSavedSetting } from "../saved-settings";
import { DockedLimit, FailedEnd } from "./FailedEnd";
import { FolderRecoveryCard } from "../projects";
import { ActivityLine } from "./ActivityLine";
import { ClockAhead, clockAhead } from "./Jobs";
import { goOnText, resumableEnd, SendAgainProvider, sendAgain } from "./send-again";
import { createMotion } from "./motion";
import { SessionAgentProvider } from "./session-agent";
import { SessionFolderProvider, useSessionFolder } from "./session-folder";
import { useWaitingStepsOf, WaitingStepsProvider } from "./waiting";
import { LoaderCircle } from "lucide-react";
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
import {
  CardSlotsContext,
  ChatCardsView,
  ChatThreadsContext,
  NewCards,
  ProjectGreeting,
  SuggestedCards,
  SuggestedNews,
  ThreadCard,
  threadWords,
  useChatThreads,
  useCoordinator,
  useGreeting,
} from "../missions";
import { recoverAnswers, separateApproval, waitingTogether } from "../requests";
import {
  arrivedAt,
  canRecover,
  useFolderRecovery,
  clearOpeningRead,
  watchVisible,
  connectionId,
  isBack,
  openSessionAt,
  useConnection,
  useShownPlace,
  useSource,
  type Outcome,
  type Session,
} from "../sessions";
import { SubagentStopContext } from "./SubagentLine";
import { watchScrollIntent, distanceFromEnd, nextFollowing, type FollowInput } from "./follow";
import { KeepInPlaceContext, ScrollRootContext } from "../ui/keep-in-place";
import { createRowKeeper } from "./keep-rows";
import { madeFiles } from "./made-files";
import { FindContext, useConversationFind, withFound } from "./ConversationFind";
import { PageError, MessageList, MessageListItem, ownMessages } from "./MessageList";
import { WayButtons } from "./WayButtons";
import { ShowRequest } from "./RequestButton";
import { RequestDock } from "./RequestDock";
import { SendingMessages, useSendingMessages } from "./SendingMessages";
import { openedPulls } from "./opened-pulls";
import { PullsReader } from "./OpenedPulls";
import { createRestReader } from "./rest";
import { createRowGrouper, placeOf, type RowGroup } from "./row-groups";
import { hasCard, RowGroupView } from "./RowGroupView";
import { AskContext, QuoteAction } from "./selection";
import {
  firstRow,
  lastRow,
  nextRow,
  previousRow,
  rowBelow,
  rowsBetween,
  rowsOf,
} from "./rows-on-page";
import { foldEarlier } from "./news";
import { firstLines } from "./thread-notes";
import { type Coordinator, CoordinatorContext } from "./CoordinatorMessage";
import { StepsItem } from "./StepsItem";
import { useCards } from "./use-cards";
import { useNewLine } from "./use-new-line";
import { useFailures, useHidesSteps, useStepsInPlace } from "./use-project-steps";
import { itemsOf, type StepRow } from "./work";
import { useTarget, useQuoteAction, useArrival } from "./use-place";
import { useConversationFeed, useSubagentStop } from "./use-feed";
import { pageSize, type TimelineItem, type UserMessage } from "./model";
import { keepPlace, keptPlace, type KeptPlace } from "./kept-place";

const intentWindow = 250;
const targetMargin = 48;
const screensAhead = 5;
const noSteps: readonly StepRow[] = [];

function useWorkChoices(keepInPlace: (change: () => void) => void) {
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const onToggle = useCallback(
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
  return { toggled, onToggle };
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

/*
  Scrolling with the pointer over a visual reaches the conversation without its wheel or touch
  events, which only the visual's own document sees.
*/
const pointerOnVisual = (scroller: HTMLElement) => scroller.querySelector("webview:hover") !== null;

const bodyOf = (entry: HTMLElement) => entry.querySelector<HTMLElement>("[data-body]") ?? entry;

const isEntry = (child: Element | null | undefined): child is HTMLElement =>
  child instanceof HTMLElement && child.hasAttribute("data-seq");

/** The entry at `child`, or else the first one after it. */
function entryFrom(child: Element | null | undefined) {
  while (child && !isEntry(child)) child = nextRow(child);
  return child;
}

function entryAt(column: HTMLElement | null, seq: number) {
  let child = lastRow(column);
  while (child && child.getAttribute("data-seq") !== String(seq)) child = previousRow(child);
  return isEntry(child) ? child : null;
}

/** The entry that shows the item at `seq`: its own, or else the last one that starts before it. */
function seqShown(column: HTMLElement | null, seq: number) {
  let first: number | undefined;
  let before: number | undefined;
  for (const child of rowsOf(column)) {
    if (!isEntry(child)) continue;
    const own = Number(child.dataset.seq);
    if (own === seq) return seq;
    if (first === undefined || own < first) first = own;
    if (own < seq && (before === undefined || own > before)) before = own;
  }
  return before ?? first;
}

export interface TimelineHandle {
  /** Goes to the end at once, and follows it. */
  followEnd(): void;
  /** Sends only while this turn end is still current in the live conversation. */
  resume(end: string): Promise<Outcome<void>> | undefined;
  /** What the person wrote in the newest part of the conversation that is loaded. */
  written(): WrittenMessages;
  readonly ownMessages: typeof ownMessages;
  /** The folder the session works in, or null while it is not known. */
  readonly folder: string | null;
}

export interface WrittenMessages {
  /** Newest first. */
  messages: readonly UserMessage[];
  /** Where the part begins: Infinity before the first page. */
  from: number;
  hasOlder: boolean;
}

export function Timeline({
  session,
  handle,
  onStoppedChange,
  visible = false,
  foldsEarlier = false,
  keepsPlace = false,
  emptyText = "No messages yet",
}: {
  session: Session;
  handle?: Ref<TimelineHandle>;
  onStoppedChange?: (end: string | undefined) => void;
  visible?: boolean;
  /** Shows the days before today as one line that opens. */
  foldsEarlier?: boolean;
  /** Shows the place where it was left, for as long as the window is open. */
  keepsPlace?: boolean;
  /** Stands in place of the messages while there are none. */
  emptyText?: string;
}) {
  const [messagesOpen, setMessagesOpen] = useState(false);
  const folder = useSessionFolder(session);
  const chatThreads = useChatThreads(session);
  const [mode] = useSavedSetting("reader.mode");
  const [foldReports] = useSavedSetting("reader.foldReports");
  const [openedReports, setOpenedReports] = useState<ReadonlySet<string>>(new Set());
  const toggleReports = useCallback((id: string) => {
    setOpenedReports((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const hidesSteps = useHidesSteps(chatThreads) && mode !== "Minimal";
  const { view, feed, said, loadOlder, loadTo, agent } = useConversationFeed(
    session,
    undefined,
    hidesSteps,
  );
  const stop = useSubagentStop(session, feed, view.reloads);
  const { items: all, loaded, gap, versions } = view.timeline;
  const resumable =
    session.state === "stopped" && loaded && !gap && !view.catchingUp
      ? resumableEnd(all)
      : undefined;
  useLayoutEffect(() => {
    onStoppedChange?.(resumable);
  }, [onStoppedChange, resumable]);
  const live = useMemo(
    () =>
      gap
        ? [...versions.values()]
            .filter((item) => item.seq >= gap.tail)
            .sort((a, b) => a.seq - b.seq)
        : all,
    [all, gap, versions],
  );
  const now = useToday();
  const [earlierShown, setEarlierShown] = useState(false);
  useLayoutEffect(() => {
    if (foldsEarlier && gap) setEarlierShown(true);
  }, [foldsEarlier, gap]);
  const fold = useMemo(
    () =>
      foldsEarlier && !earlierShown && loaded && !gap
        ? foldEarlier(all, now, view.timeline.hasOlder)
        : null,
    [foldsEarlier, earlierShown, loaded, gap, all, now, view.timeline.hasOlder],
  );
  const items = useMemo(() => (fold ? all.slice(fold.from) : all), [all, fold]);
  const scroller = useRef<HTMLElement>(null);
  const find = useConversationFind(session, view, scroller, visible);
  const { matches, current } = find.selection;
  const { open: finding, loading: searching, failed: searchFailed, fail: failSearch } = find;
  const content = useRef<HTMLDivElement>(null);
  const { isHidden: areStepsHidden, restore: restoreSteps } = useStepsInPlace(
    hidesSteps,
    items,
    scroller,
    content,
  );
  const [reasoning] = useSavedSetting("reader.expandReasoning");
  const source = useSource();
  const citations = useMemo(
    () =>
      cachedIcons(async (host) => {
        const answer = await source.favicon(session.id, host);
        return answer.ok ? answer.value : null;
      }),
    [session.id, source],
  );
  const connection = useConnection();
  const connected = connectionId(connection);
  const { ask, askAside } = useWordActions(session);
  const canGoOn =
    connection.source === "sample" ||
    (connection.state.state === "connected" && connection.state.features.includes(goOnFeature));
  const again = useMemo(
    () =>
      sendAgain(
        source,
        {
          id: session.id,
          project: session.project,
          archivedAt: session.archivedAt,
          limitWait: session.limitWait,
          parent: session.parent,
          state: session.state,
        },
        gap ? live : items,
        canGoOn,
      ),
    [
      source,
      session.id,
      session.project,
      session.archivedAt,
      session.limitWait,
      session.parent,
      session.state,
      items,
      gap,
      live,
      canGoOn,
    ],
  );
  const lastTurn =
    session.state === "error" || session.limitWait
      ? live.findLast((item) => item.kind === "turn-end" || item.kind === "user")
      : null;
  const { recovery, state: recovering } = useFolderRecovery(session);
  const checkFolder = canRecover(source, session);
  const failed =
    lastTurn?.kind === "turn-end" &&
    lastTurn.outcome === "failed" &&
    !lastTurn.limit &&
    !lastTurn.signedOut &&
    !lastTurn.untrusted
      ? lastTurn.id
      : undefined;
  useEffect(() => {
    if (loaded && connected !== null)
      recovery.observe(
        source,
        session,
        failed,
        again?.repeatsMessage && again.end === failed ? again.send : undefined,
      );
  }, [source, recovery, session, loaded, connected, failed, again]);
  const retry =
    !again || recovering
      ? null
      : {
          ...again,
          checkedFolder: checkFolder,
          blocked: !!session.worktree && session.worktree.state !== "ready",
        };
  const missing = recovering?.phase === "missing";
  const stopped =
    lastTurn?.kind === "turn-end" && lastTurn.outcome === "failed" && lastTurn.limit
      ? lastTurn
      : null;
  const limit =
    session.limitWait ?? (stopped?.limit ? { ...stopped.limit, action: "none" as const } : null);
  const active = session.state === "working" || session.state === "needs-you";
  const { list: models } = useModelList(source, session.agent, false);
  const names = useMemo(() => turnNames(models), [models]);
  const request = session.state === "needs-you" ? session.request : null;
  const requestSeq = request?.seq;
  const requestId = request?.id;
  useEffect(() => {
    if (connected !== null && loaded && requestSeq !== undefined) feed?.loadRequest(requestSeq);
  }, [connected, loaded, requestSeq, feed, view.reloads]);
  const [selection, select] = useState<{ id: string } | null>(null);
  const showRequest = useCallback((id: string) => select({ id }), []);
  const requests = useMemo(
    () =>
      [...versions.values()]
        .filter((item) => item.kind === "request")
        .sort((a, b) => a.seq - b.seq),
    [versions],
  );
  useEffect(() => {
    if (
      selection &&
      selection.id !== requestId &&
      !requests.some((item) => item.outcome === "open" && item.request === selection.id)
    )
      select(null);
  }, [selection, requestId, requests]);
  const placeKey = JSON.stringify([source.routeKey, machineOf(connection), session.id]);
  useEffect(() => {
    if (connected !== null && loaded)
      recoverAnswers(source, placeKey, session.id, request, requests);
  }, [connected, loaded, source, placeKey, session.id, request, requests]);
  const together = useMemo(() => {
    if (!request) return undefined;
    const separate = separateApproval(source, placeKey, session.id, request);
    return waitingTogether(
      requests.filter((item) => !separate({ id: item.request, seq: item.seq })),
      request.id,
    );
  }, [requests, request, source, placeKey, session.id]);
  const { quoteAction } = useQuoteAction(session.id, view);
  const place = useShownPlace(session.id);
  const [lastRevealed, setLastRevealed] = useState<string>();
  const match = place && items.find((item) => item.seq === place.seq && item.kind === "agent");
  const revealed = place?.answer ?? match?.id ?? find.reply ?? lastRevealed;
  const activity = gap ? live : items;
  const waiting = useWaitingStepsOf(activity);
  const running = useMemo(
    () =>
      new Set(
        activity.filter(
          (item) =>
            active &&
            ((item.kind === "tool" && item.status === "running" && !waiting.has(item.id)) ||
              (item.kind === "thinking" && item.streaming)),
        ),
      ),
    [activity, active, waiting],
  );
  const steps = useMemo(
    () =>
      readerRows(
        [...running].filter((item) => matches.get(item.id)?.rev !== item.rev),
        "Full",
        true,
        names,
      ).filter((row): row is StepRow => row.kind !== "changes"),
    [running, names, matches],
  );
  const [keepRows] = useState(createRowKeeper);
  const [restOf] = useState(createRestReader);
  const rested = useMemo(
    () => restOf(all, { isActive: active, hasNewer: !!gap }),
    [restOf, all, active, gap],
  );
  const made = useMemo(() => madeFiles(all, rested), [all, rested]);
  const pulls = useMemo(() => (session.links ? openedPulls(items) : []), [session.links, items]);
  const [links, setLinks] = useState<SessionLinks | null>(null);
  const [groupRows] = useState(createRowGrouper);
  const working = session.state === "working" || session.hold !== null;
  const sending = useSendingMessages(session.id, machineOf(connection), items);
  const reading = useMemo(
    () => ({ session: session.id, machine: session.machine }),
    [session.id, session.machine],
  );
  const readFrom = useReadFromHere(reading);
  const player = useReadAloud()?.player;
  const stopFollowingReading = useCallback(() => {
    if (player?.state().target?.session === session.id) player.follow(false);
  }, [player, session.id]);
  const [scrollRoot, setScrollRoot] = useState<HTMLElement | null>(null);
  const scrollerRef = useCallback((element: HTMLElement | null) => {
    scroller.current = element;
    setScrollRoot(element);
  }, []);
  const following = useRef(true);
  const [followingShown, setFollowingShown] = useState(true);
  const [endInView, setEndInView] = useState(true);
  const endShown = useRef(true);
  const noteView = useCallback((element: HTMLElement) => {
    const inView = distanceFromEnd(element) < 1;
    if (inView === endShown.current) return;
    endShown.current = inView;
    setEndInView(inView);
  }, []);
  useLayoutEffect(() => {
    if (visible && scrollRoot) noteView(scrollRoot);
  }, [visible, scrollRoot, noteView]);
  const newest = live.at(-1)?.seq ?? 0;
  const atLatest = !finding && visible && loaded && !place && !gap && endInView;
  const { seen, clear: clearNew } = useNewLine(session, { visible, isAtEnd: atLatest, newest });
  const isInProject = !!session.mission;
  const hasOlder = view.timeline.hasOlder;
  const moments = useMemo(
    () => (isInProject ? { earlier: fold ? all.slice(0, fold.from) : [], hasOlder, seen } : null),
    [isInProject, all, fold, hasOlder, seen],
  );
  const shown = useMemo(() => {
    const found = matches.size
      ? items.filter((item) => {
          const hit = matches.get(item.id);
          return hit?.seq === item.seq && hit.rev === item.rev;
        })
      : [];
    const exposed = new Set(found);
    const rows = conversationRows({
      items:
        found.length || (mode !== "Minimal" && running.size)
          ? items.filter((item) => !exposed.has(item) && (mode === "Minimal" || !running.has(item)))
          : items,
      mode,
      active,
      rested,
      steps: !areStepsHidden,
      names,
      requestSeq,
      revealed,
      pulls,
      made,
      moments,
    });
    const grouped =
      mode === "Minimal"
        ? withTurnWork(
            rows,
            found.length ? all.filter((item) => !exposed.has(item)) : all,
            fold?.from,
          )
        : rows;
    return keepRows(withFound(grouped, found));
  }, [
    matches,
    keepRows,
    all,
    fold,
    items,
    running,
    mode,
    active,
    rested,
    areStepsHidden,
    names,
    requestSeq,
    revealed,
    pulls,
    made,
    moments,
  ]);
  const {
    store: cardStore,
    rows: withCards,
    placed,
    cards: cardPlaces,
  } = useCards(chatThreads, session.id, shown, {
    isLoaded: loaded,
    hasOlder: hasOlder || !!fold,
    hasNewer: !!gap,
    rested,
  });
  const foldedBefore = fold ? items[0]?.seq : undefined;
  const rows = useFailures(withCards, all, areStepsHidden, {
    active,
    hasNewer: !!gap,
    foldedBefore,
  });
  const unfinished =
    !!gap ||
    session.state === "error" ||
    session.state === "stopped" ||
    (active && (items.at(-1)?.seq ?? 0) > rested);
  const reports = useMemo(
    () =>
      !foldReports || isInProject || mode === "Full"
        ? []
        : reportFolds(items, unfinished, requestSeq),
    [foldReports, isInProject, mode, items, unfinished, requestSeq],
  );
  const closedReport = (seq: number) =>
    reports.find(
      ({ first, before, ids }) =>
        seq >= first.seq && seq < before && !ids.some((id) => openedReports.has(id)),
    );
  const groups = useMemo(
    () => groupRows(withReports(rows, reports, openedReports)),
    [groupRows, rows, reports, openedReports],
  );
  const greeting = useGreeting(chatThreads);
  const isBeforeHidden = areStepsHidden && items.length > 0 && (hasOlder || !!fold);
  const empty =
    !isBeforeHidden &&
    loaded &&
    !missing &&
    rows.length === 0 &&
    !view.loadingOlder &&
    sending.length === 0 &&
    greeting === null;
  const [newestAtStop, setNewestAtStop] = useState<number | null>(null);
  const newestRef = useRef(newest);
  const anchor = useRef<{ seq: number; offset: number } | null>(null);
  const lastTop = useRef(0);
  const intentUntil = useRef(0);
  const dragging = useRef(false);
  /** The place to go back to, until the messages there were read. */
  const returning = useRef<KeptPlace | null>(null);
  const askedForPlace = useRef(false);

  const follow = useCallback(
    (input: FollowInput) => {
      if (input.kind === "user-scroll" && feed?.getView().timeline.gap) return;
      const next = nextFollowing(following.current, input);
      if (next === following.current) return;
      following.current = next;
      setFollowingShown(next);
      setNewestAtStop(next ? null : newestRef.current);
    },
    [feed],
  );

  const leaveEnd = useCallback(() => follow({ kind: "user-away" }), [follow]);

  const [motion] = useState(() => createMotion(rowsBetween));
  /** Where an entry has its place on the screen, also while it still moves there. */
  const topOf = useCallback(
    (entry: HTMLElement) => bodyOf(entry).getBoundingClientRect().top - motion.offsetOf(entry),
    [motion],
  );

  const own = useMemo(() => {
    const seqs = ownMessages(items).map((item) => item.seq);
    return { seqs, notLoaded: !fold && view.timeline.hasOlder && seqs.length === 0 };
  }, [items, fold, view.timeline.hasOlder]);
  const ownRef = useRef(own);
  useLayoutEffect(() => {
    ownRef.current = own;
  }, [own]);
  const [ownAbove, setOwnAbove] = useState<number | "not-loaded" | null>(null);
  /** `scrolled` is how far the person scrolled since the last time. */
  const recordAnchor = useCallback(
    (scrolled = 0) => {
      const element = scroller.current;
      if (!element) return;
      cardPlaces.measure(element, content.current, scrolled);
      const top = element.getBoundingClientRect().top;
      const row = rowBelow(content.current, top);
      const cut = entryFrom(row);
      const firstSeq = cut ? Number(cut.dataset.seq) : Infinity;
      const { seqs, notLoaded } = ownRef.current;
      const bottom = top + element.clientHeight;
      const last = entryFrom(rowBelow(content.current, bottom));
      const inView = (seq: number) =>
        seq >= firstSeq &&
        (!last ||
          seq < Number(last.dataset.seq) ||
          (seq === Number(last.dataset.seq) && topOf(last) < bottom));
      setOwnAbove(
        !row || seqs.some(inView)
          ? null
          : (seqs.find((seq) => seq < firstSeq) ?? (notLoaded ? "not-loaded" : null)),
      );
      let next = entryFrom(cut && nextRow(cut));
      while (cut?.hasAttribute("data-loose") && next?.hasAttribute("data-loose"))
        next = entryFrom(nextRow(next));
      // A visual that starts above the view may change its height, and a line without a sentence may
      // still move to one, so what comes after them is kept.
      const isPassed = cut?.querySelector("[data-visual]")
        ? !cut.contains(document.activeElement) && cut.getBoundingClientRect().top < top
        : cut?.hasAttribute("data-loose");
      const first =
        cut && next && isPassed && next.getBoundingClientRect().top < top + element.clientHeight
          ? next
          : cut;
      anchor.current = first
        ? { seq: Number(first.dataset.seq), offset: topOf(first) - top }
        : null;
      return row;
    },
    [topOf, cardPlaces],
  );

  const askedFrom = useRef<number | null>(null);
  const askedNewer = useRef<number | null>(null);
  useLayoutEffect(() => {
    askedFrom.current = null;
    askedNewer.current = null;
  }, [connected, feed, view.reloads]);
  const loadNearEdge = useCallback(() => {
    const element = scroller.current;
    const oldest = entryFrom(firstRow(content.current));
    if (!element || fold || connected === null || !feed) return;
    const { timeline, loadingOlder } = feed.getView();
    if (loadingOlder || place) return;
    if (timeline.gap && distanceFromEnd(element) <= element.clientHeight) {
      if (askedNewer.current !== timeline.gap.before) {
        askedNewer.current = timeline.gap.before;
        feed.loadNewer();
      }
      return;
    }
    if (!timeline.hasOlder || askedFrom.current === timeline.from) return;
    if (oldest) {
      const fromTop = oldest.getBoundingClientRect().top - element.getBoundingClientRect().top;
      const ahead = following.current ? 1 : screensAhead;
      if (fromTop <= -element.clientHeight * ahead) return;
    } else if (!items.length) return;
    askedFrom.current = timeline.from;
    loadOlder();
  }, [connected, feed, loadOlder, items.length, fold, place]);

  /** `scrolled` is how far the view scrolled since the anchor was taken. */
  const restoreAnchor = useCallback(
    (element: HTMLElement, scrolled = 0, isPressed = false) => {
      const drift = cardPlaces.drift(element, scrolled, isPressed);
      if (drift !== null) {
        if (Math.abs(drift) >= 0.5) element.scrollTop += drift;
        return;
      }
      if (!anchor.current) return;
      const { seq, offset } = anchor.current;
      const entry = entryAt(content.current, seq);
      if (!entry) return;
      const moved = topOf(entry) - element.getBoundingClientRect().top - offset + scrolled;
      if (Math.abs(moved) >= 0.5) element.scrollTop += moved;
    },
    [topOf, cardPlaces],
  );

  /** Goes back to where the conversation was left. Returns whether it still waits for messages. */
  const goBack = useCallback(
    (element: HTMLElement) => {
      if (following.current || place) {
        returning.current = null;
        return false;
      }
      const { timeline, loadingOlder } = feed?.getView() ?? {};
      if (!timeline?.loaded) {
        returning.current ??= anchor.current && { ...anchor.current, newest: newestRef.current };
        return true;
      }
      const kept = returning.current;
      if (!kept) return false;
      if (loadingOlder) return true;
      if (kept.seq < timeline.from && timeline.hasOlder) {
        const upTo = Math.min(kept.seq + pageSize / 2, timeline.from - 1);
        const asks = !askedForPlace.current && loadTo(upTo);
        askedForPlace.current = asks;
        if (asks) return true;
        returning.current = null;
        follow({ kind: "jump" });
        return false;
      }
      if (foldedBefore !== undefined && kept.seq < foldedBefore) {
        setEarlierShown(true);
        return true;
      }
      const seq = seqShown(content.current, kept.seq);
      if (seq === undefined) return true;
      returning.current = null;
      askedForPlace.current = false;
      anchor.current = { seq, offset: kept.offset };
      restoreAnchor(element);
      lastTop.current = element.scrollTop;
      return false;
    },
    [feed, place, loadTo, foldedBefore, follow, restoreAnchor],
  );

  const settle = useCallback(() => {
    const element = scroller.current;
    const haveStepsChanged = restoreSteps();
    if (haveStepsChanged && endShown.current && !feed?.getView().timeline.gap)
      follow({ kind: "jump" });
    if (!element) return;
    if (keepsPlace && goBack(element)) {
      if (areStepsHidden && !entryFrom(firstRow(content.current))) loadNearEdge();
      return;
    }
    const scrolled = element.scrollTop - lastTop.current;
    const tall = cardPlaces.takeTall(element);
    if (following.current && !feed?.getView().timeline.gap) {
      element.scrollTop = element.scrollHeight;
      if (tall) {
        element.scrollTop += tall.getBoundingClientRect().top - element.getBoundingClientRect().top;
        follow({ kind: "user-away" });
      }
    } else if (!haveStepsChanged) {
      const cutShort = scrolled < 0 && distanceFromEnd(element) < 1;
      restoreAnchor(element, cutShort ? 0 : scrolled);
    }
    lastTop.current = element.scrollTop;
    noteView(element);
    recordAnchor(haveStepsChanged ? 0 : scrolled);
    loadNearEdge();
  }, [
    areStepsHidden,
    restoreSteps,
    recordAnchor,
    restoreAnchor,
    loadNearEdge,
    noteView,
    feed,
    keepsPlace,
    goBack,
    cardPlaces,
    follow,
  ]);

  const keepInPlace = useCallback(
    (change: () => void) => {
      const element = scroller.current;
      if (!element) {
        change();
        return;
      }
      const view = element.getBoundingClientRect();
      const before = motion.before(content.current, view);
      const row = recordAnchor(element.scrollTop - lastTop.current);
      const lineTop = row?.matches("[data-turn-work], [data-reports]")
        ? row.getBoundingClientRect().top
        : null;
      flushSync(change);
      if (lineTop !== null && row?.isConnected)
        element.scrollTop += row.getBoundingClientRect().top - lineTop;
      else restoreAnchor(element, 0, true);
      if (following.current) {
        if (distanceFromEnd(element) > 0) follow({ kind: "user-away" });
        else element.scrollTop = element.scrollHeight;
      }
      lastTop.current = element.scrollTop;
      noteView(element);
      recordAnchor();
      if (before) motion.after(content.current, view, before);
    },
    [recordAnchor, restoreAnchor, follow, noteView, motion],
  );

  const workChoices = useWorkChoices(keepInPlace);
  const turnChoices = useWorkChoices(keepInPlace);

  useLayoutEffect(() => {
    newestRef.current = newest;
  }, [newest]);

  const lastReload = useRef(0);
  useLayoutEffect(() => {
    if (view.reloads > lastReload.current && !finding) follow({ kind: "jump" });
    lastReload.current = view.reloads;
  }, [view.reloads, follow, finding]);

  const leftKey = keepsPlace ? `${session.machine}/${session.id}` : null;
  useLayoutEffect(() => {
    if (leftKey === null) return;
    const kept = keptPlace(leftKey);
    if (kept) {
      returning.current = kept;
      askedForPlace.current = false;
      following.current = false;
      setFollowingShown(false);
      setNewestAtStop(kept.newest);
    }
    return () => {
      const left = returning.current ?? anchor.current;
      keepPlace(
        leftKey,
        left && !following.current ? { newest: newestRef.current, ...left } : null,
      );
    };
  }, [leftKey]);

  const sent = items.findLast((item) => item.kind === "user")?.seq;
  const sentBefore = useRef<number | null>(null);
  const wasSending = useRef(false);
  useLayoutEffect(() => {
    const top = lastTop.current;
    settle();
    const shownBefore = wasSending.current;
    wasSending.current = sending.length > 0;
    if (!loaded || shownBefore) return;
    const before = sentBefore.current;
    sentBefore.current = sent ?? 0;
    const element = scroller.current;
    const entry = sent !== undefined && entryAt(content.current, sent);
    if (before === null || !entry || sent! <= before || !following.current || !element) return;
    motion.rise(content.current, element.getBoundingClientRect(), entry, element.scrollTop - top);
  }, [settle, rows, view.loadingOlder, working, loaded, sent, motion, sending.length]);

  useEffect(() => {
    if (!session.unread) {
      clearOpeningRead(session.id);
      return;
    }
    if (!atLatest || !scrollRoot || !feed) return;
    return watchVisible(
      source,
      session.id,
      () => feed.isCurrent(view.timeline) && distanceFromEnd(scrollRoot) < 1,
    );
  }, [source, session.id, session.unread, atLatest, scrollRoot, feed, view.timeline]);

  const before = useRef(session);
  useEffect(() => {
    const { id, unread, wokeAt } = before.current;
    before.current = session;
    const cameBack = isBack(session) && id === session.id && wokeAt !== session.wokeAt;
    if (!finding && cameBack && !unread && visible && document.hasFocus()) void source.markSeen(id);
  }, [source, session, visible, finding]);

  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => settle());
    observer.observe(element);
    if (content.current) observer.observe(content.current);
    return () => observer.disconnect();
  }, [settle, empty]);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const intend = () => {
      returning.current = null;
      intentUntil.current = performance.now() + intentWindow;
    };
    const towardEnd = () => {
      if (askedNewer.current === null || distanceFromEnd(element) > element.clientHeight) return;
      askedNewer.current = null;
      loadNearEdge();
    };
    const away = () => {
      const retry = askedFrom.current !== null;
      askedFrom.current = null;
      if (retry) loadNearEdge();
      if (element.scrollTop > 0) follow({ kind: "user-away" });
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
      if (
        dragging.current ||
        performance.now() < intentUntil.current ||
        (top !== lastTop.current && pointerOnVisual(element))
      ) {
        follow({
          kind: "user-scroll",
          previousTop: lastTop.current,
          top,
          distanceFromEnd: distanceFromEnd(element),
        });
      }
      const scrolled = top - lastTop.current;
      lastTop.current = top;
      noteView(element);
      recordAnchor(scrolled);
      loadNearEdge();
    };
    const stopIntent = watchScrollIntent(element, towardEnd, away, intend);
    element.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      stopIntent();
      element.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      element.removeEventListener("scroll", onScroll);
    };
  }, [follow, recordAnchor, loadNearEdge, noteView]);

  const [target, setTarget] = useTarget();
  const scrollTo = (entry: HTMLElement | null, margin: number) => {
    const element = scroller.current;
    if (!element || !entry) return;
    stopFollowingReading();
    returning.current = null;
    follow({ kind: "user-away" });
    element.scrollTop +=
      entry.getBoundingClientRect().top -
      motion.offsetOf(entry) -
      element.getBoundingClientRect().top -
      margin;
    if (!view.timeline.gap && distanceFromEnd(element) === 0) follow({ kind: "jump" });
    lastTop.current = element.scrollTop;
    noteView(element);
    recordAnchor();
  };
  const goTo = (seq: number) => {
    if (fold && items[0] && seq < items[0].seq) flushSync(() => setEarlierShown(true));
    const report = closedReport(seq);
    if (report) flushSync(() => toggleReports(report.first.id));
    scrollTo(entryAt(content.current, seq), targetMargin);
    setTarget(seq);
  };
  /** Shows a whole card, or its beginning. Returns whether it is on the page. */
  const revealCard = (card: string) => {
    const element = scroller.current;
    const host = cardPlaces.slots.host(card);
    if (!element || !host.isConnected) {
      if (feed?.getView().timeline.gap) feed.returnToLatest();
      return false;
    }
    const view = element.getBoundingClientRect();
    const { top, bottom, height } = host.getBoundingClientRect();
    if (top < view.top || bottom > view.bottom)
      scrollTo(host, height + 2 * targetMargin > element.clientHeight ? 0 : targetMargin);
    return true;
  };
  const foldedReport = place && closedReport(place.seq);
  const isPlaceFolded = !!place && !!fold && !!items[0] && place.seq < items[0].seq;
  useLayoutEffect(() => {
    if (foldedReport) setOpenedReports((current) => new Set(current).add(foldedReport.first.id));
  }, [foldedReport]);
  useLayoutEffect(() => {
    if (isPlaceFolded) setEarlierShown(true);
  }, [isPlaceFolded]);
  const isPlaceHidden = (seq: number) =>
    areStepsHidden && rows.every((row) => (placeOf(row) ?? Infinity) > seq);
  const arrival = { isFolded: isPlaceFolded || !!foldedReport, isHidden: isPlaceHidden };
  const retryArrival = useArrival(session.id, view, loadTo, arrival, (seq, answer) => {
    const shownAt = answer
      ? entryAt(content.current, seq)
        ? seq
        : undefined
      : seqShown(content.current, seq);
    if (shownAt !== undefined) {
      setLastRevealed(revealed);
      goTo(shownAt);
    }
  });

  const jumpSignal = useRef<AbortController | null>(null);
  const sought = useRef(false);
  const arrived = useRef(false);
  const targetSeq = current?.hit.seq;
  useLayoutEffect(() => {
    sought.current = false;
    arrived.current = false;
    if (targetSeq === undefined || !finding) return;
    const controller = new AbortController();
    jumpSignal.current = controller;
    return () => controller.abort();
  }, [
    targetSeq,
    current?.hit.item,
    current?.offset,
    finding,
    connection,
    find.selection.query,
    find.attempt,
    find.moves,
  ]);
  useLayoutEffect(() => {
    if (
      !finding ||
      !current ||
      !loaded ||
      view.loadingOlder ||
      searching ||
      searchFailed ||
      arrived.current
    )
      return;
    const hit = matches.get(current.hit.item) ?? current.hit;
    returning.current = null;
    leaveEnd();
    if (hit.seq > 0) {
      const item = all.find((entry) => entry.seq === hit.seq);
      if (
        (item?.id === hit.item && item.rev < hit.rev) ||
        (!gap && hit.seq > (all.at(-1)?.seq ?? 0))
      ) {
        const timer = setTimeout(() => failSearch(true), 5000);
        return () => clearTimeout(timer);
      }
      if (item?.id === hit.item && (item.rev > hit.rev || current.offset >= hit.count)) return;
      if (!item && !sought.current) {
        sought.current = true;
        const signal = jumpSignal.current?.signal;
        if (
          (signal && feed?.loadTo(hit.seq, { id: hit.item, rev: hit.rev, signal })) ||
          (gap && hit.seq >= gap.tail)
        )
          return;
      }
      if (!item || item.id !== hit.item || item.rev !== hit.rev) {
        failSearch(true);
        return;
      }
      if (fold && !items.includes(item)) {
        setEarlierShown(true);
        return;
      }
    }
    const mark =
      scroller.current?.parentElement?.querySelector<HTMLElement>("[data-current-match]");
    if (!mark) {
      failSearch(true);
      return;
    }
    arrived.current = true;
    mark.scrollIntoView?.({ block: hit.seq > 0 ? "center" : "nearest", inline: "nearest" });
    if (scroller.current) noteView(scroller.current);
    recordAnchor();
    lastTop.current = scroller.current?.scrollTop ?? 0;
  }, [
    finding,
    current,
    find.moves,
    matches,
    loaded,
    view.loadingOlder,
    searching,
    searchFailed,
    leaveEnd,
    all,
    feed,
    gap,
    failSearch,
    fold,
    items,
    noteView,
    recordAnchor,
  ]);

  const seekingFrom = useRef<number | null>(null);
  const seekOwn = () => {
    setEarlierShown(true);
    seekingFrom.current = view.timeline.from;
    loadOlder();
  };
  useLayoutEffect(() => {
    if (seekingFrom.current === null || view.loadingOlder) return;
    if (own.notLoaded && view.timeline.from !== seekingFrom.current) {
      seekOwn();
      return;
    }
    seekingFrom.current = null;
    const newestOwn = own.seqs[0];
    if (newestOwn !== undefined) goTo(newestOwn);
  });

  const jumpToLatest = () => {
    stopFollowingReading();
    if (place) arrivedAt(place);
    feed?.returnToLatest();
    const element = scroller.current;
    follow({ kind: "jump" });
    if (!element) return;
    element.focus({ preventScroll: true });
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
        stopFollowingReading();
        if (place) arrivedAt(place);
        feed?.returnToLatest();
        clearNew();
        follow({ kind: "jump" });
        const element = scroller.current;
        if (element) element.scrollTop = element.scrollHeight;
      },
      resume(end) {
        if (resumable !== end || !feed?.isCurrent(view.timeline)) return;
        return source.send(session.id, goOnText, "start");
      },
      written: () => ({
        messages: ownMessages(live),
        from: gap?.tail ?? view.timeline.from,
        hasOlder: !!gap || view.timeline.hasOlder,
      }),
      ownMessages,
      folder,
    }),
    [
      stopFollowingReading,
      follow,
      feed,
      place,
      clearNew,
      live,
      gap,
      view.timeline,
      folder,
      resumable,
      source,
      session.id,
    ],
  );

  const machine = machineOf(connection);
  const switched = live.findLast(
    (item) => item.kind === "agent-switch" || item.kind === "session-move",
  );
  useLayoutEffect(() => {
    if (!switched || !feed) return;
    const draft = sessionDraft(source, session.id);
    const target = draft.read().replaces;
    if (target && (feed.latest(target.item)?.seq ?? 0) < switched.seq)
      draft.update({ replaces: undefined, failure: null });
  }, [source, session.id, feed, switched]);
  const lastWritten = (gap ? live : items).findLast(
    (item) =>
      (!switched || item.seq > switched.seq) &&
      item.kind === "user" &&
      !item.from &&
      !item.automatic,
  )?.id;
  const asked = isInProject ? ownMessages(live)[0] : undefined;
  const newestBefore = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!loaded) return;
    if (asked && newestBefore.current !== null && asked.seq > newestBefore.current) clearNew();
    newestBefore.current = newest;
  }, [loaded, asked, newest, clearNew]);
  const isWhole = loaded && !hasOlder && !gap;
  const { item: firstItem, since: firstSince } = useMemo(
    () => (chatThreads && firstLines(shown, asked, isWhole)) || { item: null, since: 0 },
    [chatThreads, shown, asked, isWhole],
  );
  const first = useMemo(
    () => (firstItem === null ? null : { item: firstItem, since: firstSince }),
    [firstItem, firstSince],
  );
  const setupAfter =
    session.worktree && loaded && !hasOlder
      ? all.find((item) => item.kind === "user")?.id
      : undefined;
  const coordinator = useCoordinator(session);
  const task =
    coordinator && !hasOlder ? items.find((item) => item.kind === "user")?.id : undefined;
  const coordinating = useMemo<Coordinator | null>(
    () => coordinator && { ...coordinator, task },
    [coordinator, task],
  );
  const actions = useMessageActions(session, lastWritten, switched?.id);
  const since = session.workingSince ?? activity.findLast((item) => item.kind === "user")?.time;
  const isInstallingTools = activity.some(
    (item) =>
      item.kind === "tool" &&
      item.status === "running" &&
      item.tool.kind === "other" &&
      item.tool.name.endsWith(installDeviceToolsName),
  );
  const dot = newestAtStop !== null && newest > newestAtStop;

  const stepsShown = areStepsHidden ? noSteps : steps;
  const look = { mode, reasoning, now };

  const cards = { session, links };
  const holds = (group: RowGroup, match: (item: TimelineItem) => boolean) =>
    group.rows.some((row) => row.kind === "entry" && match(row.item));

  function showGroup(group: RowGroup) {
    return (
      <RowGroupView
        key={group.key}
        group={group}
        toggleReports={toggleReports}
        {...look}
        cards={hasCard(group) ? cards : null}
        target={target !== null && holds(group, (item) => item.seq === target) ? target : null}
        written={
          lastWritten !== undefined && holds(group, (item) => item.id === lastWritten)
            ? lastWritten
            : null
        }
        first={first && holds(group, (item) => item.id === first.item) ? first : null}
        setupAfter={
          setupAfter && holds(group, (item) => item.id === setupAfter) ? setupAfter : undefined
        }
        session={session.id}
        machine={machine}
        {...(mode === "Minimal" ? turnChoices : workChoices)}
      />
    );
  }

  return (
    <>
      <PageError retry={retryArrival} retryNewer={view.retryNewer} />
      <div className="relative flex min-h-0 flex-1 flex-col">
        <PageHeader
          menu={
            <>
              <MessageListItem onClick={() => setMessagesOpen(true)} />
              {find.menu}
              {chatThreads && <StepsItem />}
            </>
          }
        >
          <MessageList
            open={messagesOpen}
            setOpen={setMessagesOpen}
            timeline={
              gap
                ? { ...view.timeline, items: live, from: gap.tail, hasOlder: true }
                : view.timeline
            }
            loading={view.loadingOlder}
            loadOlder={() => feed?.loadOlder(gap?.tail)}
            now={now}
            onOpen={gap ? (seq) => openSessionAt(source, session, seq) : goTo}
          />
          <GuestEye session={session} />
        </PageHeader>
        {pulls.length > 0 && <PullsReader session={session} onRead={setLinks} />}
        <WayButtons
          finding={finding}
          toMessage={
            ownAbove === null
              ? null
              : () => (ownAbove === "not-loaded" ? seekOwn() : goTo(ownAbove))
          }
          toEnd={!view.timeline.gap && (followingShown || endInView) ? null : jumpToLatest}
          fresh={dot}
        />
        {find.bar}
        <FindContext.Provider value={find.selection}>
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
                <p className="text-muted">{emptyText}</p>
                <WentBack session={session} />
              </div>
            ) : (
              <div
                key="column"
                ref={content}
                data-column
                className="conversation-column mx-auto flex min-h-full w-full min-w-0 flex-col gap-[16px] overflow-y-clip px-[16px] pt-4 pb-6"
              >
                {fold ? (
                  <button
                    type="button"
                    className="-mx-1.5 min-h-7 w-fit rounded-row px-1.5 text-left text-small text-muted hover:bg-hover hover:text-primary"
                    onClick={() => keepInPlace(() => setEarlierShown(true))}
                  >
                    {fold.words}
                  </button>
                ) : view.loadingOlder ? (
                  <p className="flex items-center justify-center gap-1.5 text-small text-muted">
                    <LoaderCircle aria-hidden className="size-3.5 shrink-0 animate-spin" />
                    Loading earlier messages
                  </p>
                ) : isWhole && greeting && chatThreads ? (
                  <ProjectGreeting greeting={greeting} chat={chatThreads} session={session.id} />
                ) : null}
                <ClockAhead value={clockAhead(connection)}>
                  <SessionAgentProvider value={agent}>
                    <SessionFolderProvider value={folder}>
                      <KeepInPlaceContext.Provider value={keepInPlace}>
                        <ScrollRootContext.Provider value={scrollRoot}>
                          <QuoteAction.Provider value={quoteAction}>
                            <AskContext.Provider value={ask}>
                              <ReadingSession.Provider value={reading}>
                                <PicturesSession.Provider value={session.id}>
                                  <SubagentStopContext.Provider value={stop}>
                                    <DockedLimit
                                      value={
                                        connection.source === "server" && !connection.live
                                          ? null
                                          : (stopped?.id ?? null)
                                      }
                                    >
                                      <SendAgainProvider value={retry}>
                                        <WaitingStepsProvider value={waiting}>
                                          <MessageActionsContext.Provider value={actions}>
                                            <CitationIcons.Provider value={citations}>
                                              <ShowRequest.Provider
                                                value={request ? showRequest : null}
                                              >
                                                <ChatThreadsContext.Provider value={chatThreads}>
                                                  <CoordinatorContext.Provider value={coordinating}>
                                                    <ThreadLinks.Provider
                                                      value={chatThreads ? threadWords : undefined}
                                                    >
                                                      <CardSlotsContext.Provider
                                                        value={cardPlaces.slots}
                                                      >
                                                        <SuggestedCards
                                                          chat={chatThreads}
                                                          session={session}
                                                          items={items}
                                                          hasNewer={!!gap}
                                                        >
                                                          {groups.map(showGroup)}
                                                        </SuggestedCards>
                                                      </CardSlotsContext.Provider>
                                                      {chatThreads && cardStore && (
                                                        <ChatCardsView
                                                          threads={chatThreads}
                                                          chat={session.id}
                                                          cards={cardStore}
                                                          slots={cardPlaces.slots}
                                                          visible={visible}
                                                          placed={placed}
                                                          reveal={revealCard}
                                                        />
                                                      )}
                                                    </ThreadLinks.Provider>
                                                  </CoordinatorContext.Provider>
                                                </ChatThreadsContext.Provider>
                                              </ShowRequest.Provider>
                                            </CitationIcons.Provider>
                                          </MessageActionsContext.Provider>
                                        </WaitingStepsProvider>
                                      </SendAgainProvider>
                                    </DockedLimit>
                                  </SubagentStopContext.Provider>
                                </PicturesSession.Provider>
                              </ReadingSession.Provider>
                            </AskContext.Provider>
                          </QuoteAction.Provider>
                        </ScrollRootContext.Provider>
                      </KeepInPlaceContext.Provider>
                    </SessionFolderProvider>
                  </SessionAgentProvider>
                </ClockAhead>
                <SendingMessages messages={sending} />
                {missing && (
                  <>
                    {recovering.attempt.kind === "draft" && (
                      <FailedEnd
                        id={recovering.key}
                        error=""
                        why="Your message could not start. It’s still in the message box."
                      />
                    )}
                    <FolderRecoveryCard
                      key={recovering.key}
                      session={session.id}
                      recovery={recovery}
                    />
                  </>
                )}
                <WentBack session={session} />
                {isInstallingTools && <AgentToolsProgress />}
              </div>
            )}
          </section>
        </FindContext.Provider>
        {chatThreads && cardStore && <NewCards threads={chatThreads} cards={cardStore} />}
        {chatThreads && <SuggestedNews chat={chatThreads} />}
        {chatThreads && <ThreadCard chat={chatThreads} list={scroller} />}
        <SelectionBar readFrom={readFrom} root={scrollRoot} ask={ask} askAside={askAside} />
        <ReadingFollower scroller={scroller} session={session.id} leaveEnd={leaveEnd} />
        <div aria-live="polite" className="sr-only">
          {said.map((entry) => (
            <p key={entry.key}>{entry.text}</p>
          ))}
        </div>
      </div>
      <div className="shrink-0 overflow-hidden [scrollbar-gutter:stable_both-edges]">
        <div className={`${composerColumn} flex max-h-[50cqh] flex-col`}>
          <SessionFolderProvider value={folder}>
            <PicturesSession.Provider value={session.id}>
              <ClockAhead value={clockAhead(connection)}>
                <SessionAgentProvider value={agent}>
                  <ActivityLine
                    limit={limit}
                    session={session}
                    items={live}
                    steps={stepsShown}
                    stop={stop}
                    since={since}
                    onShow={workChoices.onToggle}
                  />
                </SessionAgentProvider>
              </ClockAhead>
              {request && (
                <RequestDock
                  session={session}
                  items={requests}
                  waiting={together ?? []}
                  selection={selection}
                  onNext={showRequest}
                />
              )}
            </PicturesSession.Provider>
          </SessionFolderProvider>
        </div>
      </div>
    </>
  );
}

export { SubagentOpenContext } from "./SubagentLine";
