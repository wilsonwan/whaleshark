import { AppWindow, ArrowLeft, Ellipsis, ListTree, PanelBottom } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { commandById, runCommand } from "../commands";
import { composerOf } from "../composer";
import { plainText } from "../git";
import { currentView, dropThread, type MissionPlace, useHistory } from "../history";
import { projectOverlay, threadBarIsShort, useLayout } from "../layout";
import { ownRequestCard } from "../requests";
import {
  conversationOf,
  hidesRequest,
  isFocusUnmoved,
  leaveThread,
  noteConversationUsed,
  projectKey,
  type Session,
  sessionTitle,
  showDetails,
  threadSession,
  useSessionReference,
  useSource,
  useSourceState,
  useWantedThreadFocus,
  wantedThreadFocus,
  wantThreadFocus,
} from "../sessions";
import { useHeaderPlaces, useShortHeader } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { focusOnceShown } from "../ui/focus-once-shown";
import { IconButton } from "../ui/IconButton";
import { Marked } from "../ui/Mark";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { ArchivedBar } from "./ArchivedBar";
import { openPage } from "./thread-acts";
import { useThreadDesk, useThreadOf, wholeId } from "./thread-desk";
import { ThreadNotices } from "./ThreadFloat";
import { ThreadItems } from "./ThreadItems";
import { ThreadTitle } from "./ThreadTitle";
import { reasonOf } from "./threads";
import { useMission, useWaitsInMission } from "./use";

/** Moves the focus into a thread that was opened by hand, unless the person moved it meanwhile. */
function useThreadFocus(
  place: MissionPlace,
  session: Session | undefined,
  isWaiting: boolean,
  arrow: RefObject<HTMLButtonElement | null>,
) {
  const wanted = useWantedThreadFocus();
  const isMeant =
    !!wanted &&
    wanted.on !== "list" &&
    wanted.project === projectKey(place) &&
    wanted.thread === place.thread;
  const id = session?.id;
  const asks = session?.state === "needs-you" && !hidesRequest(session) && wanted?.on === "thread";
  useLayoutEffect(() => {
    if (!isMeant || isWaiting) return;
    const find = (isLast: boolean) => {
      if (id === undefined) return arrow.current ?? undefined;
      const card = asks ? ownRequestCard(id) : null;
      if (asks && !card && !isLast) return undefined;
      const conversation = wanted.on === "box" ? conversationOf(id) : null;
      return card ?? composerOf(id) ?? conversation ?? arrow.current ?? undefined;
    };
    return focusOnceShown(
      find,
      () => wantedThreadFocus() === wanted && isFocusUnmoved(wanted),
      (target) => {
        if (target && id !== undefined) noteConversationUsed(id);
        if (wantedThreadFocus() === wanted) wantThreadFocus(null);
      },
    );
  }, [wanted, isMeant, isWaiting, id, asks, arrow]);
}

/** What a bar that is too short for it leaves to the menu. */
function BarItems({ place, onLeave }: { place: MissionPlace; onLeave: () => void }) {
  const drawn = threadSession(useSource(), place);
  const bottomPane = commandById("layout.bottom");
  return (
    <>
      <MenuItem
        icon={<PanelBottom />}
        hint={bottomPane.shortcut}
        onClick={() => runCommand(bottomPane)}
      >
        Bottom pane
      </MenuItem>
      <MenuItem
        icon={<ListTree />}
        disabled={drawn === undefined}
        onClick={() => {
          onLeave();
          showDetails(drawn ?? null);
        }}
      >
        Session summary
      </MenuItem>
      <MenuSeparator />
    </>
  );
}

/** The menu of the open thread. `children` are the items of its conversation. */
function ThreadMenu({ children }: { children?: ReactNode }) {
  const isNarrow = projectOverlay(useLayout().window);
  const view = currentView(useHistory());
  const place = view.kind === "mission" ? view : undefined;
  const desk = useThreadDesk(place?.machine ?? "", place?.id);
  const button = useRef<HTMLButtonElement>(null);
  const isLeft = useRef(false);
  const isShort = useShortHeader() !== undefined;
  const id = place?.thread;
  const session = useThreadOf(desk, id).thread?.session;
  if (!place || !desk || id === undefined) return null;
  return (
    <>
      {!isNarrow && (
        <IconButton
          label="Open as a page"
          icon={<AppWindow />}
          className="order-3 @max-[26rem]:hidden"
          disabled={!session}
          focusableWhenDisabled
          onClick={() => session && openPage(desk, wholeId(desk, session))}
        />
      )}
      <Menu
        wide
        onOpenChange={(open) => {
          if (open) isLeft.current = false;
        }}
        finalFocus={() => (isLeft.current ? false : (button.current ?? true))}
        trigger={
          <IconButton
            ref={button}
            data-thread-menu=""
            label="Thread menu"
            icon={<Ellipsis />}
            className="order-3"
          />
        }
      >
        {isShort && <BarItems place={place} onLeave={() => (isLeft.current = true)} />}
        <ThreadItems
          desk={desk}
          id={id}
          at="open"
          from={() => button.current}
          onLeave={() => (isLeft.current = true)}
          onRename={() => desk.change({ renaming: { thread: id, at: "bar" } })}
        />
        <MenuSeparator />
        {children}
      </Menu>
    </>
  );
}

function Arrow({
  view,
  session,
  isOnlyBar,
  button,
}: {
  view: MissionPlace;
  session: string | undefined;
  isOnlyBar: boolean;
  button: RefObject<HTMLButtonElement | null>;
}) {
  const { forPerson, hasNews } = useWaitsInMission(view.machine, view.id, session);
  const waits = !isOnlyBar ? undefined : forPerson ? "asks" : hasNews ? "accent" : undefined;
  const words = { asks: `, ${forPerson} for you`, accent: ", something new" };
  return (
    <IconButton
      ref={button}
      data-thread-arrow=""
      label={`Back to the threads${waits ? words[waits] : ""}`}
      icon={
        <Marked tone={waits}>
          <ArrowLeft />
        </Marked>
      }
      onClick={() => leaveThread()}
    />
  );
}

/** Draws the conversation of a thread, with something in place of its message box when that is given. */
export type DrawThread = (
  session: Session,
  visible: boolean,
  inPlaceOfComposer: ReactNode,
) => ReactNode;

/** The conversation of the open thread of a project, under a bar that leads back to the list. */
export function ThreadPane({
  view,
  visible,
  conversation,
  bar,
}: {
  view: MissionPlace;
  visible: boolean;
  conversation: DrawThread;
  /** What the only bar of the pane holds besides, where there is room for one. */
  bar: {
    start: ReactNode;
    /** Draws the controls of the window. A menu may hold the buttons of the panes. */
    end: ((inMenu: boolean) => ReactNode) | null;
    drags: boolean;
  } | null;
}) {
  const source = useSource();
  const state = useSourceState();
  const shown = useMission(view.id);
  const arrow = useRef<HTMLButtonElement>(null);
  const desk = useThreadDesk(view.machine, view.id);
  const { thread } = useThreadOf(desk, view.thread);
  const id = threadSession(source, view);
  useSessionReference(id);
  const session = id === undefined ? undefined : state?.sessions.find((row) => row.id === id);
  const { window } = useLayout();
  const isShort = bar !== null && session !== undefined && threadBarIsShort(window, bar.drags);
  const header = useHeaderPlaces(ThreadMenu, isShort);

  const { store, detail, failure, offline = false } = shown ?? {};
  const part = detail?.parts.find((one) => one.id === view.thread);
  const withoutSession = id === undefined && thread?.session === null;
  const deleted = withoutSession && !thread.on && thread.state === "resolved";
  const isGone =
    !!detail &&
    !part &&
    thread !== undefined &&
    !thread?.on &&
    !deleted &&
    !store!.isOutdated(view.id);
  useEffect(() => {
    if (isGone) dropThread(view);
  }, [isGone, view]);

  const hasFailed = !session && id === undefined && !detail && failure !== undefined;
  useThreadFocus(view, session, !session && !withoutSession && !hasFailed && !offline, arrow);

  const isArchived = typeof shown?.row.data.archivedAt === "number";
  const { machine, id: mission } = view;
  const archived = useMemo(
    () => (isArchived ? <ArchivedBar machine={machine} id={mission} session={id} /> : undefined),
    [isArchived, machine, mission, id],
  );
  const name = part?.title ?? thread?.title;
  const title = name ? plainText(name) : session ? sessionTitle(session) : "";
  const reason = part && reasonOf(part);
  return (
    <section
      data-thread-pane=""
      aria-label={title ? `Thread: ${title}` : "Thread"}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div
        data-drag-region={bar?.drags ? "" : undefined}
        className={cx(
          "flex shrink-0 items-center gap-1 px-(--bar-inset)",
          bar ? "h-(--bar-height)" : "h-9",
        )}
      >
        {bar?.start}
        <Arrow view={view} session={id} isOnlyBar={bar !== null} button={arrow} />
        <ThreadTitle desk={desk} id={view.thread!} title={title} />
        <div ref={header.setButtons} className="flex shrink-0 items-center gap-1 empty:hidden" />
        {bar?.end?.(isShort)}
      </div>
      <header.Provider value={header.places}>
        {session ? (
          conversation(session, visible, archived)
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-start gap-2 overflow-y-auto px-4 py-2 text-small text-muted">
            {hasFailed ? (
              <div role="alert" className="flex flex-col items-start gap-2 text-primary">
                {failure}
                <Button size="small" onClick={() => store?.retry(view.id)}>
                  Try again
                </Button>
              </div>
            ) : withoutSession && thread.on ? (
              <p>
                {thread.isOutOfReach
                  ? `${thread.on} cannot be reached now. The thread goes on there.`
                  : `This thread ${isArchived ? "ran" : "runs"} on ${thread.on}.`}
              </p>
            ) : deleted ? (
              <p>
                {thread.deletedWithFolder
                  ? "This thread’s conversation was deleted when its folder was removed from Whaleshark."
                  : "This thread’s conversation was deleted."}
              </p>
            ) : withoutSession ? (
              <>
                {(thread.state === "suggested" || thread.state === "queued") && (
                  <p>This thread has not started yet.</p>
                )}
                {reason && (
                  <p className="wrap-anywhere">
                    <Revealed text={reason} />
                  </p>
                )}
              </>
            ) : (
              <p>{offline ? "Disconnected." : "Loading the thread…"}</p>
            )}
            {desk && <ThreadNotices desk={desk} />}
          </div>
        )}
      </header.Provider>
    </section>
  );
}
