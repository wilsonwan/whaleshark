import {
  BookOpen,
  CalendarClock,
  Maximize2,
  MessagesSquare,
  Minimize2,
  Plus,
  Scale,
  ScrollText,
  type LucideIcon,
} from "lucide-react";
import { Activity, memo, useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import type { MissionPlace } from "../history";
import { changeProjectPane, coverChat, uncoverChat, type ProjectPaneChoice } from "../layout";
import { leaveThread, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Mark } from "../ui/Mark";
import { Menu, MenuItem } from "../ui/Menu";
import { Tabs, type TabItem } from "../ui/Tabs";
import { beginMessage, openById } from "./act";
import { ContextTab } from "./ContextTab";
import { Decisions } from "./Decisions";
import { GoalCard, GoalOf } from "./Goal";
import { NeedsYou } from "./NeedsYou";
import { showCard } from "../requests";
import { Rules } from "./Rules";
import { openProjectSettings } from "./settings";
import { Scheduled } from "./Scheduled";
import { useHasScheduled } from "./scheduled-reader";
import type { MissionDetail } from "../sessions";
import { useThreadDesk } from "./thread-desk";
import { FloatRoom, NoticeClock, ThreadFloat } from "./ThreadFloat";
import { ThreadList } from "./ThreadList";
import { ThreadPane, type DrawThread } from "./ThreadPane";
import {
  useMission,
  useSessionsOf,
  useThreads,
  useWaitingAwayOf,
  type ShownMission,
  type WaitingSession,
} from "./use";

type Tab = "threads" | "context" | "rules" | "scheduled" | "decisions";

interface Read {
  /** The key under which the choices for the project are kept. */
  project: string;
  shown: ShownMission;
  detail: MissionDetail;
  sessions: ReturnType<typeof useSessionsOf>;
  away: readonly WaitingSession[];
  disabled: boolean;
  /** Begins a message to the coordinator, while it can get one. */
  write: ((text: string) => void) | undefined;
  /** Shows the rules, with the focus on their tab. */
  openRules: () => void;
}

interface PaneTab {
  value: Tab;
  label: string;
  Icon: LucideIcon;
  /** Whether it is there without being opened by hand. */
  isThere: (shown: ShownMission, hasScheduled: boolean) => boolean;
  /** Whether it can be opened at all. Always when missing. */
  isOffered?: (shown: ShownMission) => boolean;
  /** What is counted on it. `name` says the number in words. */
  count?: (
    shown: ShownMission,
    away: number,
  ) => { count: number; tone: "asks" | "accent"; name: string };
  Panel: (read: Read) => ReactNode;
  /** Whether it comes back at the same place after another page was shown. */
  keepsPlace?: true;
}

const paneTabs: readonly PaneTab[] = [
  {
    value: "threads",
    label: "Threads",
    Icon: MessagesSquare,
    isThere: () => true,
    count: ({ row }, away) => {
      const count = row.data.needsYou + away;
      return { count, tone: "asks", name: `Threads, ${count} for you` };
    },
    Panel: Threads,
  },
  {
    value: "context",
    label: "Context",
    Icon: BookOpen,
    isThere: ({ hasLibrary }) => hasLibrary,
    isOffered: ({ hasLibrary }) => hasLibrary,
    Panel: ContextTab,
    keepsPlace: true,
  },
  {
    value: "rules",
    label: "Rules",
    Icon: ScrollText,
    isThere: ({ hasLibrary }) => !hasLibrary,
    Panel: ({ shown: { store, offline }, detail, disabled }) => (
      <>
        {!hasCard(detail) && <GoalOf mission={detail.mission} />}
        <Rules store={store} detail={detail} offline={offline} disabled={disabled} />
      </>
    ),
  },
  {
    value: "scheduled",
    label: "Scheduled",
    Icon: CalendarClock,
    isThere: (_, hasScheduled) => hasScheduled,
    Panel: Scheduled,
    keepsPlace: true,
  },
  {
    value: "decisions",
    label: "Decisions",
    Icon: Scale,
    isThere: ({ row, detail }) => row.data.newDecisions > 0 || !!detail?.decisions.length,
    count: ({ row }) => {
      const count = row.data.newDecisions;
      return { count, tone: "accent", name: `Decisions, ${count} new` };
    },
    Panel: ({ shown: { store }, detail, disabled, write }) => (
      <Decisions
        store={store}
        detail={detail}
        disabled={disabled}
        onChange={write && (({ what }) => write(`About your decision “${what}”: `))}
      />
    ),
  },
];

const hasCard = ({ mission }: MissionDetail) => !mission.endless || mission.reached !== null;

const countColors = { asks: "text-highlight-icon", accent: "text-working" };

/** How wide the pane must be for up to three tabs, or more, beside the buttons, and for their icons too. */
const barLooks = {
  browser: {
    few: {
      bar: "@max-[26rem]:flex-wrap @max-[26rem]:py-2 @max-[26rem]:[&>[data-tab-bar]]:order-last @max-[26rem]:[&>[data-tab-bar]]:basis-full",
      icon: "@max-[30rem]:hidden",
    },
    all: {
      bar: "@max-[31rem]:flex-wrap @max-[31rem]:py-2 @max-[31rem]:[&>[data-tab-bar]]:order-last @max-[31rem]:[&>[data-tab-bar]]:basis-full",
      icon: "@max-[37rem]:hidden",
    },
  },
  desktop: {
    few: {
      bar: "@max-[32rem]:flex-wrap @max-[32rem]:py-2 @max-[32rem]:[&>[data-tab-bar]]:order-last @max-[32rem]:[&>[data-tab-bar]]:basis-full",
      icon: "@max-[36rem]:hidden",
    },
    all: {
      bar: "@max-[39rem]:flex-wrap @max-[39rem]:py-2 @max-[39rem]:[&>[data-tab-bar]]:order-last @max-[39rem]:[&>[data-tab-bar]]:basis-full",
      icon: "@max-[45rem]:hidden",
    },
  },
};

export interface ProjectPaneProps {
  view: MissionPlace;
  /** The key under which the choices for it are kept. */
  project: string;
  tab: ProjectPaneChoice["tab"];
  added: ProjectPaneChoice["added"];
  /** Whether it stands in the place of the chat. */
  covers: boolean;
  /** Whether the window has room for it beside the chat. */
  hasRoom: boolean;
  desktop: boolean;
  /** Whether the person can see what it shows. */
  visible: boolean;
  conversation: DrawThread;
  /** Shown in front of the tabs. */
  start: ReactNode;
  /** The window's own controls, at the end of the bar. */
  controls: ReactNode;
}

/** What stands beside the chat of a project: its threads or one of them, its files, its rules and its decisions. */
export const ProjectPane = memo(function ProjectPane({
  view,
  project,
  tab,
  added,
  covers,
  hasRoom,
  desktop,
  visible,
  conversation,
  start,
  controls,
}: ProjectPaneProps) {
  const pane = useRef<HTMLDivElement>(null);
  const shown = useMission(view.id);
  const sessions = useSessionsOf(view.machine);
  const away = useWaitingAwayOf(view.machine, view.id);
  const hasScheduled = useHasScheduled(shown?.detail, sessions);
  const desk = useThreadDesk(view.machine, view.id);
  useLayoutEffect(() => {
    desk?.change({ hasPane: visible });
    return () => desk?.change({ hasPane: false });
  }, [desk, visible]);
  if (!shown || !desk) return null;
  const isThere = (entry: PaneTab) => entry.isThere(shown, hasScheduled);
  const offered = paneTabs.filter(({ isOffered }) => isOffered?.(shown) ?? true);
  const open = offered.filter(
    (entry) => isThere(entry) || entry.value === tab || added.includes(entry.value),
  );
  const closed = offered.filter((entry) => !open.includes(entry));
  const selected = open.find((entry) => entry.value === tab) ?? open[0]!;
  const choose = (next: Tab) => changeProjectPane(project, { tab: next });
  const chooseWithFocus = (change: Partial<ProjectPaneChoice>) => {
    changeProjectPane(project, change);
    requestAnimationFrame(() =>
      pane.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(),
    );
  };
  const openTab = (value: Tab) =>
    chooseWithFocus({ tab: value, added: [...new Set([...added, value])] });
  const openRules = () =>
    openProjectSettings(
      { machine: view.machine, id: view.id },
      { section: "general", part: "rules" },
      () => pane.current?.querySelector<HTMLElement>("[data-rules-card]") ?? null,
    );
  const body = (Panel: PaneTab["Panel"]) => {
    const { detail, store, row, failure, offline } = shown;
    if (detail) {
      const { session, archivedAt } = detail.mission;
      return (
        <Loaded
          {...{ project, shown, detail, sessions, away, Panel, openRules }}
          disabled={offline || archivedAt !== null}
          session={session}
        />
      );
    }
    return failure ? (
      <div role="alert" className="flex flex-col items-start gap-2 text-small">
        {failure}
        <Button size="small" onClick={() => store.retry(row.id)}>
          Try again
        </Button>
      </div>
    ) : (
      <p className="text-small text-muted">{offline ? "Disconnected." : "Loading…"}</p>
    );
  };
  const look = barLooks[desktop ? "desktop" : "browser"][open.length > 3 ? "all" : "few"];
  const isOnThreads = selected.value === "threads";
  const hasThread = view.thread !== undefined;
  const hasOneBar = hasThread && isOnThreads && !hasRoom;
  const threads = (list: ReactNode) => (
    <>
      <Activity mode={hasThread ? "hidden" : "visible"}>
        <DrawnWhenShown isShown={isOnThreads && !hasThread}>{list}</DrawnWhenShown>
      </Activity>
      {hasThread && (
        <ThreadPane
          view={view}
          visible={visible && isOnThreads}
          conversation={conversation}
          bar={hasOneBar ? { start, end: controls, drags: desktop } : null}
        />
      )}
    </>
  );
  const items = open.map((entry): TabItem<Tab> => {
    const { value, label, Icon, Panel } = entry;
    const counted = entry.count?.(shown, away.length);
    const isEmpty = !isThere(entry) && (!!shown.detail || added.includes(value));
    const page = (
      <Page key={value} place={entry.keepsPlace && `${project}/${value}`}>
        {body(Panel)}
      </Page>
    );
    return {
      value,
      icon: <Icon aria-hidden className={look.icon} />,
      label: (
        <>
          {label}
          {!!counted?.count && (
            <>
              <span className={`${countColors[counted.tone]} @max-[20rem]:hidden`}>
                {" "}
                {counted.count}
              </span>
              <Mark tone={counted.tone} className="ml-1.5 hidden @max-[20rem]:inline-block" />
            </>
          )}
        </>
      ),
      name: counted?.count ? counted.name : label,
      ...(isEmpty && {
        close: {
          label: `Close ${label}`,
          onClose: () =>
            chooseWithFocus({
              added: added.filter((name) => name !== value),
              ...(value === selected.value && { tab: "threads" }),
            }),
        },
      }),
      ...(value === "threads" ? { panel: threads(page), isKept: hasThread } : { panel: page }),
    };
  });
  return (
    <div ref={pane} className="@container relative flex min-h-0 flex-1 flex-col">
      <Tabs
        aria-label="Project"
        tabs={items}
        value={selected.value}
        onValueChange={choose}
        onChosenPress={(pressed) => {
          if (pressed === "threads") leaveThread();
        }}
        className="min-h-0 flex-1 gap-0! [&>[role=tabpanel]]:relative [&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col"
        bar={{
          drags: desktop,
          className: hasOneBar
            ? "hidden"
            : `min-h-(--bar-height) gap-y-0 px-(--bar-inset) ${look.bar}`,
          start: hasOneBar ? null : start,
          beside: closed.length > 0 && (
            <Menu
              finalFocus={() => false}
              trigger={<IconButton label="Open a tab" icon={<Plus />} className="shrink-0" />}
            >
              {closed.map(({ value, label, Icon }) => (
                <MenuItem key={value} icon={<Icon aria-hidden />} onClick={() => openTab(value)}>
                  {label}
                </MenuItem>
              ))}
            </Menu>
          ),
          end: (
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {hasRoom && (
                <IconButton
                  label={covers ? "Show the chat" : "Make wide"}
                  icon={covers ? <Minimize2 /> : <Maximize2 />}
                  shortcut={covers ? "Esc" : undefined}
                  onClick={() => (covers ? uncoverChat() : coverChat(project))}
                />
              )}
              {hasOneBar ? null : controls}
            </div>
          ),
        }}
      />
      <NoticeClock desk={desk} />
      {!(isOnThreads && hasThread) && <ThreadFloat desk={desk} />}
    </div>
  );
});

const DrawnWhenShown = memo(
  ({ children }: { isShown: boolean; children: ReactNode }) => children,
  (_, next) => !next.isShown,
);

function Loaded({
  Panel,
  session,
  ...read
}: Omit<Read, "write"> & { Panel: PaneTab["Panel"]; session: string | null }) {
  const source = useSource();
  const write =
    session === null || read.disabled
      ? undefined
      : (text: string) => {
          uncoverChat();
          beginMessage(source, read.sessions.whole(session), text);
        };
  return <Panel {...read} write={write} />;
}

function Threads({ shown: { store, row }, detail, sessions, away, disabled, write }: Read) {
  const source = useSource();
  const { machine, whole } = sessions;
  const open = useCallback((session: string) => openById(source, whole(session)), [source, whole]);
  const threads = useThreads(machine, row.id);
  const desk = useThreadDesk(machine, row.id);
  return (
    <>
      {hasCard(detail) && <GoalCard mission={detail.mission} data={row.data} write={write} />}
      <NeedsYou
        store={store}
        detail={detail}
        sessions={sessions}
        away={away}
        disabled={disabled}
        toChat={(card) => showCard({ machine, id: row.id, card })}
      />
      {desk && (
        <>
          <ThreadList desk={desk} threads={threads} onOpen={open} />
          <FloatRoom desk={desk} />
        </>
      )}
    </>
  );
}

/** How far each place was scrolled when it was last shown. */
const tops = new Map<string, number>();

function Page({ place, children }: { place: string | undefined; children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef((place && tops.get(place)) || 0);
  // This runs again when a closed pane opens. Not every browser keeps the place of what was hidden.
  useLayoutEffect(() => {
    if (scroller.current) scroller.current.scrollTop = top.current;
  }, []);
  return (
    <div
      ref={scroller}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto"
      onScroll={(event) => {
        top.current = event.currentTarget.scrollTop;
        if (place) tops.set(place, top.current);
      }}
    >
      <div className="mx-auto flex w-full max-w-[48rem] min-w-0 shrink-0 grow flex-col gap-5 px-4 pt-2 pb-5">
        {children}
      </div>
    </div>
  );
}
