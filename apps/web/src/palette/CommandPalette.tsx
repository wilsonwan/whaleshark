import {
  useDeliveryChoice,
  useMergeArchive,
  useServerDiscovery,
  useAutoPullAvailable,
  useTitleInstructionsAvailable,
  useWindowsShellTarget,
} from "../settings";
import { useFolderCommands } from "../commands";
import { startTerminal, canCreate, useCanCreate, terminalFocus } from "../terminals";
import { useOrderedFolders } from "../folder-pins";
import { useSavedSetting } from "../saved-settings";
import { downloadAction } from "../update/current";
import { useAgentPickerAvailable } from "../agent-line/picker";
import { directorySummary, machineDescription, useDesktop } from "../connection";
import { AgentMark } from "../agent-line/AgentMark";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { useFileMatches, openFile, viewerTarget } from "../files";
import { plainText, splitPath } from "../git/paths";
import { PathText } from "../git/PathText";
import { type Highlight, useKeptHighlight } from "./kept-highlight";
import {
  missionGroups,
  type MissionItem,
  missionItemKey,
  missionItemText,
  openFoundMission,
  openFoundThread,
  openText,
  WayIn,
  waysInto,
  type Within,
} from "./missions";
import { ArrowLeft, Check, ChevronDown, ChevronRight, FileText, Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  useReducer,
} from "react";
import { captureStopTarget } from "../composer/StopDialog";
import {
  commandMatches,
  commands,
  holdsWords,
  runCommand,
  titleMatchesFirst,
  type Command,
} from "../commands/registry";
import { useMachinesStore } from "../machines/context";
import { filterCommands } from "../machines/filter";
import { useSeveralMachines } from "../machines/several";
import { composerOf, focusComposer } from "../composer/focus";
import {
  useSource,
  useSourceState,
  type SessionSource,
  projectName,
  type SourceState,
  sinceText,
  openSession,
  matchingSessions,
  type FoundInside,
  openSessionAt,
  shownAs,
  type SessionMatch,
  families,
  ownerBadge,
  displayTitle,
  queryWords,
  useAgentRestarts,
} from "../sessions";
import { openedSession } from "../sessions/current";
import { newSessionTitle, TitleText, visitableSessions } from "../sessions";
import { closePalette, focusAfterClose, openSettings, useOverlays } from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { cx } from "../ui/classes";
import { DialogFrame } from "../ui/Dialog";
import { KeyHint } from "../ui/KeyHint";
import { useAutomationNames } from "./automations";
import { limitGroups } from "./groups";
import { commandsFor } from "./place";
import { ProjectIcon } from "../projects";
import { currentView, useHistory } from "../history";
import { canActOnOpenSession } from "../sessions/open-actions";
import { findSettings } from "../settings/search";
import {
  findMissions,
  findWithin,
  type KnownMission,
  missionChoices,
  MissionFound,
  MissionIcon,
  missionIn,
  ThreadFound,
  useMissionSearch,
  useMissionWithin,
  type MissionWithin,
} from "../missions";
import { linkedProject } from "../markdown";
import { FoundName } from "../ui/FoundName";
import { commandIcon } from "./icons";
import { FoundLine, insideNotes, useInside, useSettled } from "./inside";
import { byUse, noteCommand, openedSessions, recentSessions } from "./recent";
import {
  appearanceChoices,
  snoozeChoiceList,
  automationChoice,
  connectionChoices,
  newSessionFolders,
  projectChoice,
  projectGroups,
  projectPageGroups,
  settingChoice,
  stepCommand,
  stepOf,
  stepTitles,
  type Choice,
  type Step,
} from "./steps";

type PaletteItem =
  | { kind: "file"; path: string }
  | { kind: "command"; command: Command }
  | ({ kind: "session" } & SessionMatch)
  | {
      kind: "inside";
      place: FoundInside;
      project: string;
      title: string;
      badge: string | undefined;
      /** The project whose chat this is. */
      chat: KnownMission | undefined;
    }
  | MissionItem
  | { kind: "choice"; choice: Choice }
  | { kind: "more"; group: string; count: number }
  | { kind: "all-commands" };

interface PaletteGroup {
  value: string;
  items: PaletteItem[];
}

function itemKey(item: PaletteItem) {
  switch (item.kind) {
    case "file":
      return "file:" + item.path;
    case "command":
      return "command:" + item.command.id;
    case "session":
      return "session:" + item.session.id;
    case "inside":
      return "inside:" + item.place.session.id;
    case "choice":
      return item.choice.key;
    case "more":
      return "more:" + item.group;
    case "all-commands":
      return item.kind;
    default:
      return missionItemKey(item);
  }
}

function itemText(item: PaletteItem) {
  switch (item.kind) {
    case "file":
      return item.path;
    case "command":
      return item.command.title;
    case "session":
      return item.session.title || newSessionTitle;
    case "inside":
      return item.title || newSessionTitle;
    case "choice":
      return item.choice.title;
    case "more":
      return `Show all ${item.count}`;
    case "all-commands":
      return allCommands;
    default:
      return missionItemText(item);
  }
}

const allCommands = "Show all commands";
const insideGroup = "In conversations";
const projectsGroup = "Projects";

const iconClass = "size-4 shrink-0 text-muted";

function Detail({ children }: { children: ReactNode }) {
  return <span className="max-w-[45%] shrink-0 truncate text-meta text-subtle">{children}</span>;
}

/** Where a row is: the name of its computer among several, and its state while it is away. */
function Computer({ id, several }: { id: string; several: boolean }) {
  const machine = useSourceState()?.machines.find((one) => one.id === id);
  if (!machine) return null;
  const { text, tone } = directorySummary(machine);
  const isAway = tone !== "connected";
  if (!several && !isAway) return null;
  return (
    <Detail>
      {isAway ? `${machine.name}, ${text}` : machine.name}
      <span className="sr-only">, {machineDescription(machine)}</span>
    </Detail>
  );
}

function ItemContent({
  item,
  several,
  words,
}: {
  item: PaletteItem;
  several: boolean;
  /** What is searched for, to show it in the names. */
  words: readonly string[];
}) {
  if (item.kind === "file") {
    const { name, folder } = splitPath(item.path);
    return (
      <>
        <FileText aria-hidden className={iconClass} strokeWidth={1.75} />
        <span className="truncate">
          <PathText text={name} />
        </span>
        <span className="truncate text-muted">
          <PathText text={folder || "/"} />
        </span>
      </>
    );
  }
  if (item.kind === "command") {
    const step = stepOf(item.command);
    const refusal = item.command.refusal?.();
    return (
      <>
        {commandIcon(item.command.id, iconClass)}
        <span className="min-w-0 flex-1">
          <span className="block truncate">{item.command.title}</span>
          {refusal && <span className="block text-meta text-muted">{refusal}</span>}
        </span>
        {item.command.shortcut ? <KeyHint>{item.command.shortcut}</KeyHint> : null}
        {step ? <ChevronRight aria-hidden className={iconClass} strokeWidth={1.75} /> : null}
      </>
    );
  }
  if (item.kind === "choice") {
    const { choice } = item;
    return (
      <>
        {choice.icon}
        <span className="min-w-0 flex-1 truncate">{choice.title}</span>
        {choice.detail ? <Detail>{choice.detail}</Detail> : null}
        {choice.current ? <Check aria-hidden className={iconClass} strokeWidth={1.75} /> : null}
      </>
    );
  }
  if (item.kind === "more" || item.kind === "all-commands") {
    return (
      <>
        <ChevronDown aria-hidden className={iconClass} strokeWidth={1.75} />
        <span className="min-w-0 flex-1 truncate text-muted">{itemText(item)}</span>
      </>
    );
  }
  if (item.kind === "within") return <WayIn mission={item.mission} />;
  if (item.kind === "mission") {
    if (item.opens)
      return (
        <>
          <MissionIcon icon={item.mission.icon} color={item.mission.color} />
          <span className="min-w-0 flex-1 truncate">{openText}</span>
        </>
      );
    return (
      <MissionFound
        mission={item.mission}
        words={words}
        reason={item.reason}
        now={Date.now()}
        computer={<Computer id={item.mission.machine} several={several} />}
      />
    );
  }
  if (item.kind === "thread")
    return (
      <ThreadFound
        thread={item.thread}
        words={words}
        reason={item.reason}
        now={Date.now()}
        isWithin={!!item.isWithin}
      />
    );
  const { session } = item.kind === "inside" ? item.place : item;
  const title = item.kind === "inside" ? item.title : session.title;
  const time = item.kind === "inside" ? item.place.time : session.lastActivity;
  return (
    <>
      {item.kind === "inside" && item.chat ? (
        <MissionIcon icon={item.chat.icon} color={item.chat.color} />
      ) : (
        <ProjectIcon own project={session.project} name={item.project} />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cx("truncate", !title && "text-muted")}>
          {item.kind === "session" ? (
            <FoundName raw text={displayTitle(title)} words={words} />
          ) : (
            <TitleText title={title} />
          )}
        </span>
        {item.kind === "inside" ? (
          <FoundLine line={item.place.line} />
        ) : item.reason ? (
          <FoundLine line={[{ text: item.reason, found: false }]} />
        ) : null}
      </span>
      {item.badge ? <Badge className="max-w-[40%] shrink-0">{item.badge}</Badge> : null}
      <Computer id={session.machine} several={several} />
      <AgentMark agent={session.agent} size="size-3.5" />
      <span className="w-12 shrink-0 text-right text-meta text-muted">
        {time > 0 && sinceText(time, Date.now())}
      </span>
    </>
  );
}

function runFromPalette(command: Command) {
  if (runCommand(command) && command.id === "files.go") return;
  closePalette({ focus: command.focusAfter });
}

function useArchivedSearch(source: SessionSource, query: string, searchRevision?: number) {
  const request = useMemo(
    () => ({ source, query, searchRevision }),
    [source, query, searchRevision],
  );
  const [finished, setFinished] = useState<typeof request>();
  useEffect(() => {
    if (!request.query) return;
    let current = true;
    void request.source.searchArchived(request.query).then(() => {
      if (current) setFinished(request);
    });
    return () => {
      current = false;
      if (request.source.forMachine) void request.source.searchArchived("");
    };
  }, [request]);
  return !!query && finished !== request;
}

function sessionItems(matches: readonly SessionMatch[]): PaletteItem[] {
  return matches.map((match) => ({ kind: "session", ...match }));
}

function choiceItems(choices: readonly Choice[]): PaletteItem[] {
  return choices.map((choice) => ({ kind: "choice", choice }));
}

function choiceMatches(choice: Choice, query: string) {
  return holdsWords(choice.title, query);
}

/** Tells the lists apart that the palette shows, for what was highlighted and opened in each. */
const placeOf = (list: string, query: string) => `${list}\n${query}`;

const limited = (found: readonly PaletteGroup[], shown: ReadonlySet<string>): PaletteGroup[] =>
  limitGroups<PaletteItem, PaletteItem>(found, shown, (group, count) => ({
    kind: "more",
    group,
    count,
  }));

/** What is missing from the threads of the project that is searched in. */
function withinNotes(
  { isRead, isAway, failure }: MissionWithin,
  state: SourceState | undefined,
  machine: string,
): string[] {
  if (isAway) {
    const name = state?.machines.find(({ id }) => id === machine)?.name ?? "The computer";
    return [`Not searched: ${name} (not connected)`];
  }
  if (failure) return [`Could not read the project: ${failure}`];
  return isRead ? [] : ["Reading the project…"];
}

function unreachable(state: SourceState | undefined) {
  if (!state || state.machines.length < 2) return [];
  return state.machines
    .filter((machine) => directorySummary(machine).tone !== "connected")
    .map((machine) => machine.name);
}

export function CommandPalette() {
  useSavedSetting("keyboard.shortcuts");
  const { palette, fileMode } = useOverlays();
  useAgentRestarts(palette ? openedSession()?.source : undefined);
  const source = useSource();
  const state = useOrderedFolders();
  const machines = useMachinesStore();
  const { platform, browser } = useDesktop();
  const deliveryChoice = useDeliveryChoice();
  const mergeArchive = useMergeArchive();
  const serverDiscovery = useServerDiscovery();
  const titleInstructions = useTitleInstructionsAvailable();
  const windowsShell = useWindowsShellTarget();
  const autoPull = useAutoPullAvailable();
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [step, setStep] = useState<Step | null>(null);
  const [within, setWithin] = useState<Within | null>(null);
  const [start, setStart] = useState<Highlight>();
  const [expanded, setExpanded] = useState<{ key: string; groups: ReadonlySet<string> }>({
    key: "",
    groups: new Set(),
  });
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const list = useRef<HTMLDivElement>(null);
  const isWithin = !fileMode && within !== null;
  const commandsOnly = !fileMode && !step && !isWithin && query.startsWith(">");
  const text = commandsOnly ? query.slice(1).trim() : query.trim();
  const isLooking = palette && !fileMode && !step && !isWithin && !commandsOnly;
  /** A link to a project is that project, and no words to search for. */
  const isLink = isLooking && linkedProject(text) !== null;
  const searching = isLooking && !isLink;
  const settled = useSettled(searching || (palette && isWithin) ? text : "");
  const searchingArchive = useArchivedSearch(
    source,
    searching ? settled : "",
    state?.archived.searchRevision,
  );
  const inside = useInside(
    source,
    settled,
    state?.archived.searchRevision,
    within ? { machine: within.machine, mission: within.id } : undefined,
  );
  const missionSearch = useMissionSearch(
    state,
    palette,
    isWithin || step === "mission" || (isLooking && text !== ""),
  );
  const project = useMissionWithin(missionSearch, within, palette);
  const automations = useAutomationNames(
    palette && !fileMode && (step === "automation" || (searching && text !== "")),
  );
  const files = useFileMatches(palette, fileMode, fileMode ? query : "");
  useLayoutEffect(() => {
    if (palette && fileMode) input.current?.focus();
  }, [palette, fileMode]);
  const takeInput = useCallback((element: HTMLInputElement | null) => {
    input.current = element;
    element?.focus();
  }, []);
  const place = placeOf(within ? within.key : (step ?? ""), query);
  const highlighted = useKeptHighlight(list, place, start);
  const [openedFor, setOpenedFor] = useState("");
  const mode = palette ? (fileMode ? "files" : "commands") : "";
  const [sameStopTarget, setStopTarget] = useState<() => boolean>();
  const [download, setDownload] = useState<() => void>();
  const [current, setCurrent] = useState<string>();
  if (mode !== openedFor) {
    setOpenedFor(mode);
    if (palette) {
      setStopTarget(() => captureStopTarget());
      const action = downloadAction();
      setDownload(() => action);
      setCurrent(openedSession()?.session.id);
      setQuery("");
      setStep(null);
      setWithin(null);
    }
  }
  const openStep = (next: Step | null) => {
    setStep(next);
    setQuery("");
    setStart({ query: placeOf(next ?? "", ""), key: null });
  };
  useAgentPickerAvailable();
  const filters = filterCommands(state, machines);
  const steps = [
    stepCommand(
      "new-session",
      !!state?.projects.some((row) => !row.archived && !row.withoutFolder),
    ),
    stepCommand("project", (state?.projects.length ?? 0) > 0),
    stepCommand("appearance", true),
    stepCommand("automation", automations.any),
    stepCommand("connection", filters.length > 0),
    stepCommand(
      "mission",
      palette &&
        missionSearch.shelves.some(
          ({ machine, rows }) => rows.size > 0 && (!state?.filter || machine === state.filter),
        ),
    ),
    stepCommand("snooze", palette && canActOnOpenSession("snooze")),
  ].filter((command) => command.available());
  const known = commands.filter(
    (command) => palette && !command.unlisted && (command.available() || command.refusal?.()),
  );
  const folderCommands = useFolderCommands();
  const saved: Command[] = (useCanCreate() ? folderCommands : []).map(
    ({ id, command, shortcut }) => ({
      id,
      shortcut,
      title: command.name,
      words: ["Terminal", command.line],
      available: canCreate,
      run: () => startTerminal(command),
      focusAfter: terminalFocus,
    }),
  );
  const every = [...saved, ...known, ...steps, ...filters];
  const several = useSeveralMachines();
  const view = currentView(useHistory());
  const onScreen = palette ? missionIn(view, state?.sessions) : undefined;
  const expandedGroups = expanded.key === place ? expanded.groups : new Set<string>();
  const enter = ({ machine, id, key, name, icon, color }: KnownMission, row: string) => {
    const from = { query, step, key: row, expanded: expandedGroups };
    setWithin({ machine, id, key, name, icon, color, from });
    setStep(null);
    setQuery("");
    setStart({ query: placeOf(key, ""), key: null });
    input.current?.focus();
  };
  const leave = ({ from }: Within) => {
    const back = placeOf(from.step ?? "", from.query);
    setWithin(null);
    setStep(from.step);
    setQuery(from.query);
    setExpanded({ key: back, groups: from.expanded });
    setStart({ query: back, key: from.key });
  };
  const { index } = missionSearch;
  const insideItems = (shown?: KnownMission): PaletteItem[] => {
    const tree = families(state?.sessions);
    return inside.places.map((found): PaletteItem => {
      const { session } = found;
      const chat = index?.chatOf(session);
      const owner = chat
        ? ownerBadge(session, tree)
        : (index?.missionOf(session) ?? ownerBadge(session, tree));
      return {
        kind: "inside",
        place: found,
        project: projectName(state, session.project),
        title: chat?.name ?? index?.threadOf(session)?.name ?? session.title,
        badge: shown ? undefined : owner,
        chat,
      };
    });
  };
  const words = useMemo(() => queryWords(text), [text]);
  const groups: PaletteGroup[] = [];
  if (fileMode) {
    if (files?.paths?.length)
      groups.push({
        value: "Files in this session's folder",
        items: files.paths.map((path) => ({ kind: "file", path })),
      });
  } else if (within) {
    const { mission, threads } = project;
    if (mission && !text)
      groups.push({ value: "", items: [{ kind: "mission", mission, opens: true }] });
    const shown = findWithin(threads, text);
    const found: PaletteGroup[] = [];
    if (shown.length)
      found.push({
        value: "Threads",
        items: shown.map((one) => ({ kind: "thread", isWithin: true, ...one })),
      });
    if (text && inside.places.length)
      found.push({ value: insideGroup, items: insideItems(mission) });
    groups.push(...limited(found, text ? expandedGroups : new Set(["Threads"])));
  } else if (step) {
    const chosen =
      step === "mission"
        ? missionGroups(index ? missionChoices(index, onScreen, state?.filter) : [], enter)
        : step === "new-session"
          ? projectGroups(state)
          : step === "project"
            ? projectPageGroups(state)
            : step === "appearance"
              ? [{ value: "Colour mode", choices: appearanceChoices() }]
              : step === "automation"
                ? [
                    {
                      value: "Automations",
                      choices: automations.names.map((name) => automationChoice(state, name)),
                    },
                  ]
                : step === "snooze"
                  ? [{ value: "Snooze", choices: snoozeChoiceList(openedSession(), refresh) }]
                  : [{ value: "Connections", choices: connectionChoices(state, machines) }];
    for (const { value, choices } of chosen) {
      const shown = choices.filter((choice) => choiceMatches(choice, text));
      if (shown.length) groups.push({ value, items: choiceItems(shown) });
    }
  } else if (isLink) {
    const { missions } = index ? findMissions(index, text) : { missions: [] };
    if (missions.length)
      groups.push({
        value: projectsGroup,
        items: missions.map((one) => ({ kind: "mission", ...one })),
      });
  } else if (!text && !commandsOnly) {
    const listed = visitableSessions(state?.sessions);
    const recent = recentSessions(listed, openedSessions(), current);
    if (recent.length)
      groups.push({
        value: "Sessions",
        items: recent.map((session) => ({
          kind: "session",
          session,
          project: projectName(state, session.project),
          badge: null,
        })),
      });
    groups.push({
      value: "Commands",
      items: [
        ...[...saved, ...commandsFor(view.kind, every, onScreen !== undefined)].map((command) => ({
          kind: "command" as const,
          command,
        })),
        { kind: "all-commands" },
      ],
    });
  } else {
    const matched = text
      ? titleMatchesFirst(
          every.filter((command) => commandMatches(command, text)),
          text,
        )
      : byUse(every);
    const { missions, threads } =
      index && !commandsOnly
        ? findMissions(index, text, state?.filter)
        : { missions: [], threads: [] };
    const found: PaletteGroup[] = [];
    if (matched.length)
      found.push({
        value: "Commands",
        items: matched.map((command) => ({ kind: "command", command })),
      });
    if (!commandsOnly) {
      if (missions.length)
        found.push({
          value: projectsGroup,
          items: missions.map((one) => ({ kind: "mission", ...one })),
        });
      if (threads.length)
        found.push({
          value: "Threads",
          items: threads.map((one) => ({ kind: "thread", ...one })),
        });
      const sessions = matchingSessions(state, text, Date.now(), index);
      if (sessions.length) found.push({ value: "Sessions", items: sessionItems(sessions) });
      if (inside.places.length) found.push({ value: insideGroup, items: insideItems() });
      const projects = newSessionFolders(state)
        .filter(({ name }) => holdsWords(name, text))
        .map((entry) => projectChoice(state, entry));
      if (projects.length) found.push({ value: "Folders", items: choiceItems(projects) });
      const named = automations.names
        .map((name) => automationChoice(state, name))
        .filter((choice) => choiceMatches(choice, text));
      if (named.length) found.push({ value: "Automations", items: choiceItems(named) });
      const settings = findSettings(
        text,
        platform,
        deliveryChoice,
        mergeArchive,
        serverDiscovery,
        titleInstructions,
        !!windowsShell,
        autoPull,
      )
        .filter((item) => item.page !== "browser" || typeof browser?.pane?.website === "function")
        .map(settingChoice);
      if (settings.length) found.push({ value: "Settings", items: choiceItems(settings) });
    }
    const allShown = commandsOnly && !text ? new Set(["Commands"]) : expandedGroups;
    for (const group of limited(found, allShown)) {
      if (group.value === projectsGroup)
        group.items.push(...waysInto(missions.map(({ mission }) => mission)));
      groups.push(group);
    }
  }
  const notes = [
    ...(within ? withinNotes(project, state, within.machine) : []),
    ...insideNotes(inside),
  ];
  const isReading = within !== null && !project.isRead && !project.isAway && !project.failure;
  const stillSearching = within
    ? settled !== text || inside.waiting || isReading
    : searching && (settled !== text || searchingArchive || inside.waiting);
  const readingAutomations =
    automations.searching && (step === "automation" || (searching && text !== ""));
  const notSearched = (searching && text) || (isLink && !groups.length) ? unreachable(state) : [];
  const choose = (item: PaletteItem) => {
    if (item.kind === "file") {
      openFile(item.path);
      closePalette({ focus: viewerTarget });
      return;
    }
    if (item.kind === "all-commands") {
      setQuery(">");
      input.current?.focus();
      return;
    }
    if (item.kind === "more") {
      setExpanded({
        key: place,
        groups: new Set([...expandedGroups, item.group]),
      });
      return;
    }
    if (item.kind === "choice") {
      item.choice.run();
      return;
    }
    if (item.kind === "command") {
      const { command } = item;
      if (command.refusal?.()) return;
      noteCommand(command.id);
      const next = stepOf(command);
      if (next) {
        openStep(next);
        return;
      }
      if (command.id === "session.stop" && !sameStopTarget?.()) {
        closePalette();
        return;
      }
      runFromPalette(
        command.id === "update.download" && download
          ? {
              ...command,
              run: () => {
                download();
                openSettings("about");
              },
            }
          : command,
      );
      return;
    }
    if (item.kind === "within") {
      enter(item.mission, itemKey(item));
      return;
    }
    if (item.kind === "mission") {
      openFoundMission(item.mission);
      return;
    }
    if (item.kind === "thread") {
      openFoundThread(source, item.thread);
      return;
    }
    const { session } = item.kind === "inside" ? item.place : item;
    const id = session.id;
    if (item.kind === "inside") openSessionAt(source, session, item.place.seq);
    else openSession(source, session);
    if (shownAs(source, id) === "thread") return closePalette({ focus: () => null });
    focusComposer(id);
    closePalette({ focus: () => composerOf(id) });
  };
  const back = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!step && !isWithin) return;
    if (event.key === "Escape" || (event.key === "Backspace" && query === "")) {
      event.preventDefault();
      event.stopPropagation();
      if (within) leave(within);
      else openStep(null);
    }
  };
  const empty = within ? (
    text ? (
      <>
        No matches for “{text}” in{" "}
        <em>
          <FoundName text={within.name} />
        </em>
      </>
    ) : null
  ) : step ? (
    text ? (
      `No matches for “${text}”`
    ) : (
      "Nothing to choose"
    )
  ) : commandsOnly ? (
    "No command matches"
  ) : (
    `No matches for “${text}”`
  );
  return (
    <DialogFrame
      open={palette}
      onOpenChange={(open) => {
        if (!open) closePalette();
      }}
      aria-label="Command palette"
      initialFocus={input}
      finalFocus={focusAfterClose}
      className="palette-layer overflow-hidden"
    >
      <Autocomplete.Root
        open
        inline
        items={groups}
        filter={null}
        value={query}
        onValueChange={setQuery}
        itemToStringValue={itemText}
        autoHighlight="always"
        keepHighlight
        onItemHighlighted={(item: PaletteItem | undefined, { reason }) =>
          highlighted(item ? itemKey(item) : null, reason)
        }
      >
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
          {step || (isWithin && within) ? (
            <>
              <button
                type="button"
                aria-label="Back"
                onClick={() => {
                  if (within) leave(within);
                  else openStep(null);
                  input.current?.focus();
                }}
                className="-ml-1 flex size-6 shrink-0 items-center justify-center rounded-row text-muted outline-none hover:bg-hover hover:text-primary focus-visible:ring-2 focus-visible:ring-focus"
              >
                <ArrowLeft aria-hidden className="size-4" strokeWidth={1.75} />
              </button>
              {step ? (
                <span className="shrink-0 rounded-mark bg-control px-1.5 py-0.5 text-small text-primary">
                  {stepTitles[step]}
                </span>
              ) : (
                <span className="flex max-w-[40%] shrink-0 items-center gap-1.5 rounded-mark bg-control px-1.5 py-0.5 text-small text-primary">
                  <MissionIcon icon={within!.icon} color={within!.color} />
                  <span className="truncate">
                    <FoundName text={within!.name} />
                  </span>
                </span>
              )}
            </>
          ) : (
            <Search aria-hidden className="size-4 shrink-0 text-muted" strokeWidth={1.75} />
          )}
          <Autocomplete.Input
            ref={takeInput}
            aria-label={
              fileMode
                ? "Go to file"
                : within
                  ? `Search in ${plainText(within.name)}`
                  : step
                    ? stepTitles[step]
                    : "Search sessions and commands"
            }
            placeholder={
              fileMode
                ? "Go to file"
                : within
                  ? "Search in this project"
                  : step
                    ? "Search"
                    : "Search sessions and commands"
            }
            onKeyDown={back}
            className="h-full min-w-0 flex-1 bg-transparent text-ui text-primary outline-none placeholder:text-subtle"
          />
        </div>
        <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {searching && text && state?.filter !== undefined && (
            <>
              {!!state.archived.incomplete?.length && (
                <p className="px-2.5 text-muted">
                  Partial results. Incomplete on {state.archived.incomplete.join(", ")}.
                </p>
              )}
              {state.archived.searchFailure && (
                <p role="status" className="px-2.5 text-muted">
                  {state.archived.searchFailure}
                </p>
              )}
            </>
          )}
          {!files ? (
            <Autocomplete.Empty className="px-2.5 py-6 text-center text-muted empty:hidden">
              {groups.length === 0 && !stillSearching && !readingAutomations ? empty : null}
            </Autocomplete.Empty>
          ) : null}
          <Autocomplete.List aria-label={fileMode ? "Files" : undefined}>
            {(group: PaletteGroup) => (
              <Autocomplete.Group key={group.value} items={group.items}>
                {group.value && (
                  <Autocomplete.GroupLabel className="px-2.5 pt-1.5 pb-1 text-small text-muted">
                    {group.value}
                  </Autocomplete.GroupLabel>
                )}
                <Autocomplete.Collection>
                  {(item: PaletteItem) => (
                    <Autocomplete.Item
                      key={itemKey(item)}
                      data-key={itemKey(item)}
                      aria-label={item.kind === "file" ? plainText(item.path) : undefined}
                      disabled={item.kind === "command" && !!item.command.refusal?.()}
                      value={item}
                      onClick={() => choose(item)}
                      className="flex min-h-8 cursor-default items-center gap-2.5 rounded-row px-2.5 text-ui outline-none select-none data-highlighted:bg-hover data-[detail=true]:py-1"
                      data-detail={item.kind === "inside" || ("reason" in item && !!item.reason)}
                    >
                      <ItemContent item={item} several={several} words={words} />
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
          {readingAutomations || notes.length || notSearched.length ? (
            <div role="status" className="px-2.5 py-1 text-small text-subtle">
              {readingAutomations ? <p>Searching automations…</p> : null}
              {notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
              {notSearched.length ? (
                <p>Not searched: {notSearched.join(", ")} (not connected)</p>
              ) : null}
            </div>
          ) : null}
          {files ? (
            <div role="status" className="px-2.5 text-small text-muted">
              {files.message}
              {files.incomplete ? <p>Not every file was searched.</p> : null}
            </div>
          ) : null}
        </div>
      </Autocomplete.Root>
    </DialogFrame>
  );
}
