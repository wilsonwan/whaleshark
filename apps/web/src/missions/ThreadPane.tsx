import { AppWindow, ArrowLeft, Ellipsis } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import { composerOf, focusComposer } from "../composer";
import { plainText } from "../git";
import { currentView, dropThread, getHistory, type MissionPlace } from "../history";
import { projectOverlay, useLayout } from "../layout";
import { ownRequestCard } from "../requests";
import {
  conversationOf,
  hidesRequest,
  isFocusUnmoved,
  leaveThread,
  noteConversationUsed,
  openSessionPage,
  projectKey,
  type Session,
  sessionTitle,
  threadSession,
  useSessionReference,
  useSource,
  useSourceState,
  useWantedThreadFocus,
  wantedThreadFocus,
  wantThreadFocus,
} from "../sessions";
import { useHeaderPlaces } from "../shell";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { focusOnceShown } from "../ui/focus-once-shown";
import { IconButton } from "../ui/IconButton";
import { Marked } from "../ui/Mark";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { ArchivedBar } from "./ArchivedBar";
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

const pageLabel = "Open as a page";

/** The menu of the open thread. `children` are the items of its conversation. */
function ThreadMenu({ children }: { children?: ReactNode }) {
  const source = useSource();
  const isNarrow = projectOverlay(useLayout().window);
  const openPage = () => {
    const view = currentView(getHistory());
    const id = view.kind === "mission" ? threadSession(source, view) : undefined;
    const session = source.getState()?.sessions.find((row) => row.id === id);
    if (!session) return;
    openSessionPage(source, session);
    requestAnimationFrame(() => focusComposer(session.id));
  };
  return (
    <>
      {!isNarrow && (
        <IconButton
          label={pageLabel}
          icon={<AppWindow />}
          className="order-3 @max-[26rem]:hidden"
          onClick={openPage}
        />
      )}
      <Menu trigger={<IconButton label="Thread menu" icon={<Ellipsis />} className="order-3" />}>
        <MenuItem icon={<AppWindow />} onClick={openPage}>
          {pageLabel}
        </MenuItem>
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
      onClick={leaveThread}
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
  bar: { start: ReactNode; end: ReactNode; drags: boolean } | null;
}) {
  const source = useSource();
  const state = useSourceState();
  const shown = useMission(view.id);
  const header = useHeaderPlaces(ThreadMenu);
  const arrow = useRef<HTMLButtonElement>(null);
  const id = threadSession(source, view);
  useSessionReference(id);
  const session = id === undefined ? undefined : state?.sessions.find((row) => row.id === id);

  const { store, detail, failure, offline = false } = shown ?? {};
  const part = detail?.parts.find((one) => one.id === view.thread);
  const isGone = !!detail && !part && !store!.isOutdated(view.id);
  useEffect(() => {
    if (isGone) dropThread(view);
  }, [isGone, view]);

  const hasFailed = !session && id === undefined && !detail && failure !== undefined;
  const notStarted = id === undefined && !!part;
  useThreadFocus(view, session, !session && !notStarted && !hasFailed && !offline, arrow);

  const isArchived = typeof shown?.row.data.archivedAt === "number";
  const { machine, id: mission } = view;
  const archived = useMemo(
    () => (isArchived ? <ArchivedBar machine={machine} id={mission} session={id} /> : undefined),
    [isArchived, machine, mission, id],
  );
  const title = part ? plainText(part.title) : session ? sessionTitle(session) : "";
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
        <h2 title={title} className="min-w-0 flex-1 truncate px-1 text-ui font-semibold">
          <bdi>
            <Revealed text={title} />
          </bdi>
        </h2>
        <div ref={header.setButtons} className="flex shrink-0 items-center gap-1 empty:hidden" />
        {bar?.end}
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
            ) : notStarted ? (
              <>
                <p>This thread has not started yet.</p>
                {reason && (
                  <p className="wrap-anywhere">
                    <Revealed text={reason} />
                  </p>
                )}
              </>
            ) : (
              <p>{offline ? "Disconnected." : "Loading the thread…"}</p>
            )}
          </div>
        )}
      </header.Provider>
    </section>
  );
}
