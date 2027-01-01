import { copilotOptionsFeature } from "@whaleshark/protocol";
import { CopilotAgentsMenu, WindowMenu, size, type CopilotChoice } from "./CopilotChoices";
import type { AcpSelection, Result } from "@whaleshark/protocol";
import { Popover } from "@base-ui/react/popover";
import type { registerAgentPicker, PickerChoice } from "../agent-line";
import { AgentMark } from "../agent-line/AgentMark";
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Gauge,
  Search,
  Star,
  TriangleAlert,
  Zap,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  defaultChoice,
  defaultMark,
  defaultModel,
  findModel,
  hearsMark,
  levelItems,
  keptLevel,
  modelItems,
  modelProviders,
  toChoice,
  unsetLevel,
} from "../agent-line/choices";
import { ModeIcon, modeName, PermissionRow, type PermissionMode } from "../permissions";
import {
  ready,
  hasFeature,
  useConnection,
  useSource,
  useFromSource,
  type Agent,
  type Model,
} from "../sessions";
import {
  agentChoices,
  agentSetup,
  isOff,
  offeredAgents,
  pickerModels,
  type AgentChoices,
} from "../agents/preferences";
import { choiceName } from "../ui";
import { cx } from "../ui/classes";
import { ModelNotes } from "../ui/ModelNotes";
import { Revealed } from "../ui/Revealed";
import { listAgents, useKnownAgent, type AgentList } from "./agents";
import { openAgentSettings } from "../agents/open";
import { states } from "../agents/setup";
import { canRun, pickable } from "./choose";
import { isFavorite, useModelFavorites } from "./favorites";
import { modelSections, openAllLimit, searchModels, type ModelRow } from "./model-sections";
import { listModels, useModelLists, useRefreshModelLists, type ModelList } from "./models";
import type { AgentChoice } from "./starting";

export const sessionAgentLabel = "Each session's agent";

function agentName(agent: Agent) {
  return agent.id === "copilot" && agent.usualName === undefined ? "GitHub Copilot" : agent.name;
}

const iconButton =
  "grid size-8 shrink-0 place-items-center rounded-row hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:text-accent disabled:opacity-40 [&_svg]:size-4";
const rowButton =
  "flex min-w-0 flex-1 items-center gap-2 rounded-row px-2 py-2 text-left hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:text-accent disabled:opacity-45";

const inUseMark =
  "relative aria-current:before:absolute aria-current:before:inset-y-2 aria-current:before:-left-1.5 aria-current:before:w-0.75 aria-current:before:rounded-full aria-current:before:bg-accent";

const navigable = "button[data-model-stop]:not(:disabled)";

/** Moves the focus over the rows and headings that show, and from the first back to the search. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>, search: HTMLInputElement | null) {
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
  const stops = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(navigable)];
  const active = document.activeElement;
  const at = stops.findIndex(
    (stop) => stop === active || stop.closest("[data-model-row]")?.contains(active),
  );
  const target = {
    ArrowDown: stops[Math.min(stops.length - 1, at + 1)],
    ArrowUp: at > 0 ? stops[at - 1] : search,
    Home: stops[0],
    End: stops.at(-1),
  }[event.key];
  if (!target) return;
  event.preventDefault();
  target.focus();
}

function showSelected(list: HTMLDivElement | null) {
  const row = list?.querySelector("[data-model-stop][aria-pressed=true]");
  if (!list || !row) return;
  const view = list.getBoundingClientRect();
  const place = row.getBoundingClientRect();
  if (place.top < view.top || place.bottom > view.bottom)
    list.scrollTop += place.top - view.top - (view.height - place.height) / 2;
}

interface Props {
  comparison?: { rows: ModelRow[] | null; set: (rows: ModelRow[] | null) => void };
  copilot?: CopilotChoice;
  project?: string;
  acpOptions?: AcpSelection;
  pickOptions?: (options: AcpSelection) => void;
  register?: typeof registerAgentPicker;
  list: AgentList;
  agent: Agent | undefined;
  /** The agent that is chosen, also while it is not listed. */
  chosen?: string | undefined;
  models: ModelList;
  model: string | null;
  level: string | null;
  mode: string | null;
  sessionControls?: {
    id: string;
    session: string;
    name: string;
    switchReason?: string;
    switchAgent: (id: string, model: string | null) => void;
    changeModel: (
      model: string | null,
      level: string | null,
      fast?: boolean,
      contextTier?: string,
    ) => void;
    /** The mode a switch that still runs goes to. */
    nextMode?: PermissionMode;
    /** Why the session may not use the mode, or undefined when it may. */
    modeRefusal: (mode: PermissionMode) => string | undefined;
    changeMode: (mode: PermissionMode) => void;
  };
  /** Takes a pick where the picker is not that of a session. */
  draftModels?: ReadonlyMap<string, AgentChoice>;
  onPick?: (choice: AgentChoice) => void;
  onPickMode?: (mode: PermissionMode) => void;
  onUseSessionAgent?: () => void;
  inheritLabel?: string;
  writerLabel?: string;
  onUseApi?: () => void;
  apiSelected?: boolean;
  /** What shows was not picked, so picking it counts as a change. */
  automatic?: boolean;
  /** Shown on the button in place of the model. */
  label?: string;
  /** Shows on the button that it opens a list, as a setting does. */
  arrow?: boolean;
  /** Looks like the other controls of a settings row. */
  filled?: boolean;
  /** Offers the models of its agent alone, without a session behind it. */
  keepsAgent?: boolean;
  /** Called when one of its lists opens or closes. */
  onOpenChange?: (open: boolean) => void;
  fast?: boolean;
  ultracode?: boolean;
  toggleUltracode?: () => void;
  disabled: boolean;
  retryAgents: () => void;
  retryModels: () => void;
}

function pickerAgents(list: AgentList, selected: string | undefined, writer: boolean) {
  if (list.status !== "listed") return [];
  const agents = writer
    ? list.agents.filter((item) => item.canWriteTitles)
    : pickable(list.agents, selected);
  return agents.toSorted((a, b) =>
    agentName(a).localeCompare(agentName(b), undefined, { sensitivity: "base" }),
  );
}

function offeredModelItems(listed: readonly Model[], offered: readonly Model[]) {
  const items = modelItems({ status: "listed", models: [...offered] });
  const defaultHidden =
    listed.some((model) => model.isDefault) && !offered.some((model) => model.isDefault);
  return defaultHidden ? items.filter((item) => item.value !== defaultChoice) : items;
}

/** The rows of an agent's own list. The model in `keep` stays in it though it is left out. */
function agentRows(
  agent: Agent,
  models: ModelList,
  choices: AgentChoices | undefined,
  keep: string | null,
  writer = false,
): ModelRow[] {
  if (!agent.capabilities.models || models.status !== "listed") return [];
  const providers = modelProviders(models);
  return offeredModelItems(
    models.models,
    writer ? models.models : pickerModels(models.models, agentSetup(choices, agent.id), keep),
  )
    .filter((item) => !writer || item.value !== defaultChoice)
    .map((item) => ({
      agent: agent.id,
      model: item.value,
      name: item.label,
      provider: providers.get(item.value),
    }));
}

export function ComposerPicker({
  comparison,
  project,
  acpOptions,
  pickOptions,
  register,
  list,
  agent,
  chosen,
  models,
  model,
  level,
  mode,
  draftModels,
  onPick,
  onPickMode,
  onUseSessionAgent,
  inheritLabel = sessionAgentLabel,
  writerLabel = "Written by",
  onUseApi,
  apiSelected,
  automatic = false,
  label,
  arrow = false,
  filled = false,
  keepsAgent = false,
  onOpenChange,
  fast: selectedFast,
  ultracode = false,
  toggleUltracode,
  disabled,
  retryAgents,
  retryModels,
  sessionControls: controls,
  copilot,
}: Props) {
  const source = useSource();
  const canChangeSpeed =
    selectedFast !== undefined && (!controls || agent?.id === "claudecode" || agent?.id === "pi");
  const fast = canChangeSpeed && !!selectedFast;
  const {
    favorites,
    loading: favoritesLoading,
    toggleFavorite,
    refused,
    setRefused,
  } = useModelFavorites(source);
  const [active, setActive] = useState<PickerChoice | null>(null);
  const opened = active === "model";
  const isAnyOpen = active !== null;
  const tell = useRef(onOpenChange);
  useLayoutEffect(() => {
    tell.current = onOpenChange;
  });
  useEffect(() => {
    if (!isAnyOpen) return;
    tell.current?.(true);
    return () => tell.current?.(false);
  }, [isAnyOpen]);
  const [wasOpen, setWasOpen] = useState(false);
  /** Undefined until it is known whether a favorite can be chosen. It then holds until closing. */
  const [view, setView] = useState<"favorites" | "agent">();
  const [query, setQuery] = useState("");
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({});
  /** Whether the sections started open, so that models that come later close none. */
  const [spread, setSpread] = useState<{ of: string; open: boolean }>();
  const search = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const openList = useCallback((list: HTMLDivElement | null) => {
    rows.current = list;
    if (list?.hasAttribute("data-show-selected")) showSelected(list);
  }, []);
  const headings = useId();
  const agentId = agent?.id;
  const choices = agentChoices(useFromSource((state) => state?.settings));
  const writer = !!onUseSessionAgent;
  const pickerName = writer ? writerLabel : "Agent and model";
  const folder = list.status === "listed" && list.folder;
  const offered =
    writer || folder ? list : offeredAgents(list, choices?.agentPreferences, agent?.id);
  const agents = pickerAgents(offered, agent?.id, writer);
  const current = model === null && !writer ? defaultModel(models) : findModel(models, model);
  const selectedLevel = level ?? current?.defaultLevel ?? "";
  const effort = current?.levels.find((item) => item.id === selectedLevel);
  const known = useKnownAgent(source, chosen ?? "") ?? undefined;
  const kept = useModelLists(source)(agentId ?? chosen ?? "");
  const shownAgent = agent ?? (list.status === "loading" ? known : undefined);
  const named =
    current ?? (model === null ? !writer && defaultModel(kept) : findModel(kept, model));
  const connection = useConnection();
  const isReading =
    (connection.source !== "server" || ready(connection)) &&
    (list.status === "loading" || (!!agent?.capabilities.models && models.status === "loading"));
  const selectedRows = comparison?.rows;
  const [browse, setBrowse] = useState<string>();
  const browsing = selectedRows && browse ? (agents.find((a) => a.id === browse) ?? agent) : agent;
  const full = selectedRows?.map((r) => r.agent + " / " + r.name).join(", ");
  const title = selectedRows
    ? selectedRows.length
      ? selectedRows[0]!.name + (selectedRows.length > 1 ? " + " + (selectedRows.length - 1) : "")
      : "Choose models"
    : (label ?? titleOf());
  function titleOf() {
    if (model) return named ? named.name : isReading ? "Loading models" : model;
    if (shownAgent) return named ? named.name : agentName(shownAgent);
    if (controls) return controls.name;
    return list.status === "loading" ? "Loading agents" : "No agent available";
  }
  const writerName = writer && agent && model !== null ? agentName(agent) : null;
  const displayTitle = writerName ? `${writerName} · ${title}` : title;
  const providers = modelProviders(models);
  const provider = current && providers.get(current.id);
  const listedFavorites = favorites.filter(
    (item) =>
      (!folder || agents.some(({ id }) => id === item.agent)) &&
      ((!controls && !keepsAgent) || item.agent === agent?.id),
  );
  /** Undefined while the models of the agent in use, which decide it, are being read. */
  function canChoose(item: ModelRow): boolean | undefined {
    const owner = agents.find((candidate) => candidate.id === item.agent);
    if (!owner?.capabilities.models || !canRun(owner)) return false;
    if (!folder && isOff(choices?.agentPreferences, owner.id)) return false;
    if (owner !== agent) return true;
    return models.status === "loading" ? undefined : !!findModel(models, item.model);
  }
  function firstView() {
    if (writer) return "agent";
    if (favoritesLoading || list.status === "loading") return undefined;
    const choosable = listedFavorites.map(canChoose);
    if (choosable.includes(true)) return "favorites";
    return choosable.includes(undefined) ? undefined : "agent";
  }
  if (opened !== wasOpen) {
    setWasOpen(opened);
    if (opened) {
      setView(firstView());
      setQuery("");
      setRefused(undefined);
      setToggled({});
      setSpread(undefined);
    }
  } else if (opened && !view) {
    const known = firstView();
    if (known) setView(known);
  }
  const listsModels = !!agent?.capabilities.models;
  const showDefault = writer || (controls && agent?.acp && !listsModels && model !== null);
  const stuck = !!agent && !canRun(agent);
  useEffect(() => {
    if (!opened || !agentId) return;
    if (stuck) listAgents(source, true, true);
    if (listsModels) void listModels(source, agentId, "recent");
  }, [opened, agentId, listsModels, stuck, source]);
  function show(next: "favorites" | "agent") {
    setView(next);
    setToggled({});
    setQuery("");
  }
  const stars = view === "favorites";
  const ownRows = agent
    ? agentRows(agent, models, choices, model ?? current?.id ?? null, writer)
    : [];
  const modelsOf = useModelLists(source);
  const shownModels = browsing && browsing !== agent ? modelsOf(browsing.id) : models;
  const items: ModelRow[] = stars
    ? listedFavorites.map((item) => {
        const active = item.agent === agent?.id;
        const listed = findModel(active ? models : modelsOf(item.agent), item.model);
        return {
          ...item,
          name: choiceName(listed?.name ?? item.name),
          provider: active ? (providers.get(item.model) ?? item.provider) : item.provider,
        };
      })
    : browsing && browsing !== agent
      ? agentRows(browsing, shownModels, choices, null)
      : ownRows;
  const searching = query.trim() !== "";
  const found = searchModels(items, query);
  const beyond = opened && stars && searching && !found.length;
  const others =
    controls || keepsAgent
      ? []
      : agents.filter(
          (item) =>
            item !== agent &&
            item.capabilities.models &&
            canRun(item) &&
            (folder || !isOff(choices?.agentPreferences, item.id)),
        );
  useRefreshModelLists(
    source,
    others.map((item) => item.id),
    beyond || (opened && !!selectedRows),
  );
  const filtered = beyond
    ? searchModels(
        [
          ...ownRows,
          ...others.flatMap((item) => agentRows(item, modelsOf(item.id), choices, null)),
        ],
        query,
      )
    : found;
  const reading =
    beyond &&
    ((!!agent?.capabilities.models && models.status === "loading") ||
      others.some((item) => modelsOf(item.id).status === "loading"));
  const sections = stars || searching ? undefined : modelSections(items);
  const selectedModel = model ?? current?.id ?? "";
  if (opened && !stars && items.length > 0 && spread?.of !== browsing?.id)
    setSpread({
      of: browsing?.id ?? "",
      open: !modelSections(items) || items.length <= openAllLimit,
    });
  const isOpen = ({ provider, rows }: { provider?: string; rows: readonly ModelRow[] }) =>
    provider === undefined ||
    (toggled[provider] ??
      (spread?.open ||
        rows.some((row) =>
          selectedRows
            ? selectedRows.some((r) => r.agent === row.agent && r.model === row.model)
            : row.model === selectedModel,
        )));
  function setOpened(open: boolean) {
    setActive(open ? "model" : null);
  }
  function choose(id: string, next: string | null) {
    const switched = id !== agent?.id;
    if (controls) {
      if (switched) {
        setActive(null);
        controls.switchAgent(id, next);
      } else if (next !== model) {
        const keepFast = fast && findModel(models, next)?.fast;
        controls.changeModel(next, level, keepFast ? true : undefined);
      }
      return;
    }
    if (switched || automatic || next !== model) {
      const previous = draftModels?.get(id);
      const target = switched ? undefined : findModel(models, next);
      onPick?.(
        previous?.model === next
          ? previous
          : {
              agent: id,
              model: next,
              level: keptLevel(target, level),
              fast: fast && !!target?.fast,
            },
      );
    }
  }
  function update(next: string | null, speed: boolean) {
    if (controls) {
      if (current && speed !== fast) controls.changeModel(current.id, next, speed);
      else if (current && next !== level) controls.changeModel(current.id, next);
      return;
    }
    if (agent && current)
      onPick?.({ agent: agent.id, model: current.id, level: next, fast: speed });
  }
  function modelRow(item: ModelRow, withProvider: boolean) {
    const owner = agents.find((candidate) => candidate.id === item.agent);
    const matches = (row: ModelRow) => row.agent === item.agent && row.model === item.model;
    const selected = selectedRows
      ? selectedRows.some(matches)
      : agent?.id === item.agent && selectedModel === item.model;
    const runsUnchosen = agent?.id === item.agent && defaultModel(models)?.id === item.model;
    const saved = isFavorite(favorites, item);
    const hears = owner === agent && !!findModel(models, toChoice(item.model))?.audio;
    const available =
      owner &&
      owner.capabilities.models &&
      (owner !== agent ||
        models.status !== "listed" ||
        !item.model ||
        !!findModel(models, item.model));
    return (
      <div
        key={JSON.stringify([item.agent, item.model])}
        data-model-row
        className={cx("flex items-center rounded-row", selected && "bg-accent-soft")}
      >
        <button
          data-model-stop
          className={rowButton}
          disabled={
            disabled ||
            (selectedRows
              ? !selected && (!available || !item.model || selectedRows.length >= 4)
              : !available)
          }
          aria-pressed={selected}
          title={[owner && agentName(owner), item.name, item.provider].filter(Boolean).join(" · ")}
          onClick={() => {
            if (selectedRows) {
              comparison?.set(
                selected ? selectedRows.filter((row) => !matches(row)) : [...selectedRows, item],
              );
              return;
            }
            if (!showOptions) setOpened(false);
            choose(item.agent, toChoice(item.model));
          }}
        >
          {stars && owner && <AgentMark agent={owner.id} />}
          <span className="min-w-0 whitespace-normal wrap-anywhere">
            <span className="block">
              <Revealed text={item.name} />
            </span>
            <ModelNotes
              model={
                item.model
                  ? findModel(item.agent === agentId ? models : modelsOf(item.agent), item.model)
                  : undefined
              }
            />
          </span>{" "}
          <span className="flex min-w-0 flex-1 gap-2 text-meta text-muted">
            {withProvider && item.provider && (
              <>
                <span className="truncate">
                  <Revealed text={item.provider} />
                </span>{" "}
              </>
            )}
            {runsUnchosen && <span className="shrink-0">{defaultMark}</span>}
          </span>
          {hears && (
            <span role="img" aria-label={hearsMark} title={hearsMark} className="text-muted">
              <AudioLines aria-hidden className="size-3.5" />
            </span>
          )}
          {selected && <Check className="size-4" />}
        </button>
        {!writer && item.model && (
          <button
            className={iconButton}
            aria-label={"Favorite " + item.name + (item.provider ? `, ${item.provider}` : "")}
            aria-pressed={saved}
            onClick={() => void toggleFavorite(item)}
          >
            <Star className={saved ? "fill-current text-highlight-icon" : "text-subtle"} />
          </button>
        )}
      </div>
    );
  }
  const composer = !!register;
  const showOptions = !!(
    agent?.acp &&
    (controls || pickOptions) &&
    hasFeature(connection, "acp-offers")
  );
  const speed = canChangeSpeed && !!current?.fast;
  const ultra = agent?.id === "claudecode" && toggleUltracode;
  const levels = current ? levelItems(current) : [];
  const options =
    agentId === "copilot" && hasFeature(connection, copilotOptionsFeature) ? copilot : undefined;
  const windows =
    options && current && new Set(current.contextTiers?.map((t) => t.tokens)).size > 1
      ? current
      : undefined;
  const windowTier = windows?.contextTiers?.find((t) => t.id === options?.tier);
  const hasEffort = levels.length > 0 || speed || !!windows;
  const hasPermissions = !!(agent && (mode || (onPickMode && agent.modes?.length)));
  const canSwitch = !!controls && !controls.switchReason;
  const session = controls?.session;
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!register || disabled) return;
    return register({
      source,
      session,
      canSwitch,
      effort: hasEffort,
      permissions: hasPermissions,
      open(choice) {
        setActive(choice);
        return group.current?.querySelector<HTMLButtonElement>(`[data-picker="${choice}"]`) ?? null;
      },
    });
  }, [register, disabled, source, session, canSwitch, hasEffort, hasPermissions]);
  const effortName = levels.length
    ? (effort?.name ?? level ?? unsetLevel)
    : speed
      ? "Fast mode"
      : "Context window";
  const permission = mode === null ? "Not chosen yet" : modeName(mode);
  const next = controls?.nextMode;
  const triggerStyle = cx(
    "flex items-center gap-1.5 disabled:opacity-45",
    filled
      ? "h-8.5 rounded-full bg-control px-3.5 text-ui hover:bg-control-hover data-popup-open:bg-control-hover"
      : "h-7 rounded-row px-2 text-small hover:bg-hover data-popup-open:bg-hover",
  );
  function step(event: KeyboardEvent) {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = levels.findIndex((item) => item.value === selectedLevel);
    const at = {
      ArrowRight: index + 1,
      ArrowUp: index + 1,
      ArrowDown: index - 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: levels.length - 1,
    }[event.key];
    if (at === undefined) return;
    event.preventDefault();
    const item = levels[at];
    if (!item) return;
    event.currentTarget.querySelectorAll("button")[at]?.focus();
    if (item.value !== level) update(item.value, fast);
  }
  const ultraButton = ultra && (
    <button
      type="button"
      aria-label="Ultracode"
      aria-pressed={ultracode}
      disabled={disabled}
      className={
        hasEffort
          ? cx(rowButton, "w-full")
          : cx(triggerStyle, "shrink-0 aria-pressed:bg-chosen @max-[10.5rem]/pickers:px-1")
      }
      title="Ultracode requires Claude Code Workflows and a supported model"
      onClick={ultra}
    >
      {!hasEffort && <Zap aria-hidden className="size-3.5" />}
      <span
        className={cx(
          ultracode && "ultracode-shimmer",
          !hasEffort && "@max-[16rem]/pickers:hidden",
        )}
      >
        Ultracode
      </span>
    </button>
  );
  const modelPicker = (
    <Popover.Root open={opened} onOpenChange={setOpened}>
      <Popover.Trigger
        id={controls?.id}
        data-picker="model"
        disabled={disabled}
        aria-label={
          selectedRows
            ? pickerName + ", " + (full || title)
            : [
                `${pickerName},`,
                shownAgent && !writer ? agentName(shownAgent) : "",
                displayTitle + (provider ? `, ${provider}` : ""),
                effort?.name ?? "",
              ]
                .filter(Boolean)
                .join(" ")
        }
        title={full || [displayTitle, provider].filter(Boolean).join(" · ")}
        className={cx(
          triggerStyle,
          "min-w-0 overflow-hidden",
          composer &&
            agent &&
            "@max-[10.5rem]/pickers:px-1 @max-[19rem]/pickers:shrink-0 @max-[19rem]/pickers:gap-0",
          apiSelected && "max-w-64!",
        )}
      >
        {shownAgent && <AgentMark agent={shownAgent.id} size="size-3.5" />}
        <span
          className={cx(
            "truncate",
            !selectedRows && composer && agent && "@max-[19rem]/pickers:hidden",
          )}
        >
          {writerName && (
            <>
              <Revealed text={writerName} />
              <span className="px-0.5"> · </span>
            </>
          )}
          {selectedRows?.length ? (
            <>
              <span className="@max-[30rem]/pickers:hidden">
                <Revealed text={selectedRows.map((row) => row.name).join(", ")} />
              </span>
              <span className="@min-[30rem]/pickers:hidden">
                <Revealed text={title} />
              </span>
            </>
          ) : (
            <Revealed text={title} />
          )}
        </span>
        {arrow && <ChevronDown aria-hidden className="ml-1 size-3.5 shrink-0 text-muted" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup
            data-acp={showOptions ? "" : undefined}
            data-model-picker
            aria-label={pickerName}
            onKeyDownCapture={(event) => {
              if (
                !event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.metaKey ||
                !/^[1-9]$/.test(event.key)
              )
                return;
              const button = event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "[data-model-row] button[data-model-stop]",
              )[Number(event.key) - 1];
              if (button) {
                event.preventDefault();
                event.stopPropagation();
                button.click();
              }
            }}
            initialFocus={(openType) =>
              openType === "mouse" || openType === "keyboard" || openType === "pen"
                ? (search.current ?? true)
                : true
            }
            className="floating-layer flex max-h-[min(27.5rem,var(--available-height))] w-[min(492px,var(--available-width))] data-acp:w-[min(790px,var(--available-width))] flex-col overflow-hidden rounded-card text-small"
          >
            {comparison && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-2">
                {selectedRows ? (
                  <>
                    <span role="status">
                      {selectedRows.length} selected
                      {selectedRows.length === 4
                        ? " · Four is the limit. Uncheck one to change models."
                        : ""}
                    </span>
                    <button
                      className="text-accent"
                      disabled={selectedRows.length < 2}
                      onClick={() => setOpened(false)}
                    >
                      Done
                    </button>
                  </>
                ) : (
                  <button
                    className="text-accent"
                    onClick={() => {
                      setBrowse(undefined);
                      comparison.set(
                        agent && selectedModel
                          ? [
                              {
                                agent: agent.id,
                                model: selectedModel,
                                name: named ? named.name : selectedModel,
                              },
                            ]
                          : [],
                      );
                    }}
                  >
                    Compare models
                  </button>
                )}
              </div>
            )}
            <div className="flex min-h-0 flex-1">
              <div
                className={cx(
                  "flex shrink-0 flex-col gap-1 overflow-y-auto py-1.5",
                  writer ? (agent ? "w-2/5 px-1.5" : "w-full px-1.5") : "w-13 items-center",
                  (!writer || agent) && "border-r border-line",
                )}
              >
                {writer ? (
                  <button
                    className={cx(rowButton, "flex-none!")}
                    disabled={disabled}
                    aria-pressed={label === inheritLabel}
                    onClick={onUseSessionAgent}
                  >
                    {inheritLabel}
                  </button>
                ) : (
                  <button
                    className={iconButton}
                    aria-label="Favorite models"
                    title="Favorite models"
                    aria-pressed={stars}
                    onClick={() => show(stars ? "agent" : "favorites")}
                  >
                    <Star className={stars ? "fill-current" : ""} />
                  </button>
                )}
                {onUseApi && (
                  <button
                    className={cx(rowButton, "flex-none!")}
                    disabled={disabled}
                    aria-pressed={apiSelected}
                    onClick={onUseApi}
                  >
                    Model by API key
                  </button>
                )}
                {(keepsAgent ? agents.filter((item) => item === agent) : agents).map((item) => (
                  <button
                    key={item.id}
                    className={writer ? cx(rowButton, "flex-none!") : cx(iconButton, inUseMark)}
                    title={
                      (item.id !== agent?.id && controls?.switchReason) ||
                      (item.message ? agentName(item) + " · " + item.message : agentName(item))
                    }
                    aria-label={agentName(item)}
                    disabled={disabled || (!!controls?.switchReason && item.id !== agent?.id)}
                    aria-pressed={view === "agent" && item.id === browsing?.id}
                    aria-current={!writer && item.id === agent?.id ? "true" : undefined}
                    onClick={() => {
                      show("agent");
                      if (selectedRows) {
                        setBrowse(item.id);
                        return;
                      }
                      if (item.id === agent?.id) return;
                      const previous = draftModels?.get(item.id);
                      choose(
                        item.id,
                        previous
                          ? previous.model
                          : writer
                            ? null
                            : (choices?.agentPreferences[item.id]?.startWith ?? null),
                      );
                    }}
                  >
                    <span className="relative grid">
                      <AgentMark agent={item.id} />
                      {!canRun(item) && (
                        <TriangleAlert
                          aria-label={states[item.state]}
                          className="absolute -right-2 -bottom-1.5 size-3! fill-appr-badge-fg text-fill"
                        />
                      )}
                    </span>
                    {writer && (
                      <span className="ml-1.5 min-w-0 wrap-anywhere">
                        <Revealed text={agentName(item)} />
                      </span>
                    )}
                  </button>
                ))}
                {writer && !agent && list.status === "loading" && "Loading agents…"}
                {writer && !agent && list.status === "failed" && (
                  <Failure message={list.message} retry={retryAgents} />
                )}
              </div>
              {(!writer || agent) && (
                <div className="flex min-w-0 flex-1 flex-col">
                  {(!writer || items.length > 0) && (
                    <label className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3 text-muted focus-within:border-accent">
                      <Search className="size-4" />
                      <input
                        ref={search}
                        type="search"
                        aria-label="Search models"
                        placeholder="Search models…"
                        className="min-w-0 flex-1 bg-transparent text-primary outline-none"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.defaultPrevented) return;
                          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                          const first = rows.current?.querySelector<HTMLButtonElement>(navigable);
                          const inUse = rows.current?.querySelector<HTMLButtonElement>(
                            `${navigable}[aria-pressed=true]`,
                          );
                          if (event.key === "ArrowDown")
                            (searching ? first : (inUse ?? first))?.focus();
                          else if (event.key === "Enter" && searching) first?.click();
                          else return;
                          event.preventDefault();
                        }}
                      />
                    </label>
                  )}
                  {browsing && !canRun(browsing) && (
                    <AgentProblem
                      agent={browsing}
                      retry={() => {
                        retryAgents();
                        retryModels();
                      }}
                    />
                  )}
                  <div
                    key={
                      stars
                        ? `favorites ${query}`
                        : [view, browsing?.id, query, shownModels.status].join(" ")
                    }
                    ref={openList}
                    data-show-selected={sections || stars ? "" : undefined}
                    onKeyDown={(event) => moveFocus(event, search.current)}
                    className="h-69 min-h-0 overflow-y-auto overscroll-contain p-1.5"
                  >
                    {showDefault && !searching && (
                      <button
                        data-model-stop
                        className={cx(rowButton, "w-full")}
                        disabled={disabled}
                        aria-pressed={model === null}
                        onClick={() => {
                          if (!showOptions) setOpened(false);
                          if (agent) choose(agent.id, null);
                        }}
                      >
                        {writer ? "Agent's own choice" : "Agent's default"}
                      </button>
                    )}
                    {list.status === "failed" ? (
                      <Failure message={list.message} retry={retryAgents} />
                    ) : list.status === "loading" ? (
                      "Loading agents…"
                    ) : !stars &&
                      browsing?.capabilities.models &&
                      shownModels.status === "failed" ? (
                      !canRun(browsing) && shownModels.message === browsing.message ? null : (
                        <Failure
                          message={shownModels.message}
                          retry={
                            browsing === agent
                              ? retryModels
                              : () => void listModels(source, browsing.id, "recent")
                          }
                        />
                      )
                    ) : !view ||
                      (reading && !filtered.length) ||
                      (!stars &&
                        browsing?.capabilities.models &&
                        shownModels.status === "loading") ? (
                      "Loading models…"
                    ) : showDefault && !searching && !filtered.length ? null : !filtered.length ? (
                      <p className="p-2 text-muted">
                        {query
                          ? "No matching models"
                          : stars
                            ? "Star a model to save it here."
                            : agent
                              ? "This agent uses its default model."
                              : "No agent available"}
                      </p>
                    ) : (
                      <>
                        {beyond && (
                          <p className="px-2 pt-1 pb-1.5 text-meta text-muted">
                            Not in your favorites. From all models:
                          </p>
                        )}
                        {(sections ?? [{ provider: undefined, rows: filtered }]).map(
                          (section, at) =>
                            section.provider === undefined ? (
                              section.rows.map((item) => modelRow(item, true))
                            ) : (
                              <div
                                key={section.provider}
                                role="group"
                                aria-labelledby={headings + at}
                                className="not-first:mt-1"
                              >
                                <h3>
                                  <button
                                    id={headings + at}
                                    data-model-stop
                                    aria-expanded={isOpen(section)}
                                    aria-label={`${section.provider}, ${section.rows.length} ${section.rows.length === 1 ? "model" : "models"}`}
                                    className="flex w-full min-w-0 items-center gap-1.5 rounded-row px-2 py-1.5 text-left text-meta font-medium text-muted hover:bg-hover"
                                    onClick={() =>
                                      setToggled({
                                        ...toggled,
                                        [section.provider!]: !isOpen(section),
                                      })
                                    }
                                  >
                                    <ChevronRight
                                      aria-hidden
                                      className={cx(
                                        "size-3.5 shrink-0",
                                        isOpen(section) && "rotate-90",
                                      )}
                                    />
                                    <span className="min-w-0 truncate">
                                      <Revealed text={section.provider} />
                                    </span>
                                    <span className="shrink-0 font-normal text-subtle">
                                      {section.rows.length}
                                    </span>
                                  </button>
                                </h3>
                                {isOpen(section) &&
                                  section.rows.map((item) => modelRow(item, false))}
                              </div>
                            ),
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
              {showOptions && agent && (
                <OptionPanel
                  key={JSON.stringify([agent.id, model, project, controls?.session])}
                  agent={agent.id}
                  project={project}
                  session={controls?.session}
                  model={model}
                  level={level}
                  draft={acpOptions}
                  pick={pickOptions}
                />
              )}
            </div>
            {refused && (
              <p role="alert" className="shrink-0 border-t border-line px-3 py-1.5 text-error">
                {refused}
              </p>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
  return (
    <div
      ref={group}
      className={cx(
        "ml-auto flex min-w-0 max-w-full items-center justify-end gap-1",
        composer && "@container/pickers w-full flex-1",
      )}
    >
      {modelPicker}
      {options && (options.project || (session && options.agent)) && (
        <CopilotAgentsMenu
          key={session ?? options.project}
          choice={options}
          session={session}
          style={triggerStyle}
          disabled={disabled}
        />
      )}
      {!hasEffort && ultraButton}
      {hasEffort && (
        <Popover.Root
          open={active === "effort"}
          onOpenChange={(open) => setActive(open ? "effort" : null)}
        >
          <Popover.Trigger
            data-picker="effort"
            disabled={disabled}
            onKeyDown={step}
            aria-label={`Effort, ${effortName}${windowTier ? ", Context window " + size(windowTier) : ""}${fast && levels.length ? ", Fast mode" : ""}`}
            title={effortName}
            className={cx(triggerStyle, "shrink-0 text-muted @max-[10.5rem]/pickers:px-1")}
          >
            {fast && speed ? (
              <Zap aria-label="Fast mode" className="size-3.5 fill-current text-highlight-icon" />
            ) : (
              <Gauge aria-hidden className="size-3.5" />
            )}
            <span
              className={cx(
                "max-w-24 truncate",
                composer && "@max-[19rem]/pickers:max-w-14 @max-[16rem]/pickers:hidden",
              )}
            >
              {effortName}
            </span>
            {windowTier && <span>{size(windowTier)}</span>}
          </Popover.Trigger>
          <Choices name="Effort" className="w-[min(14rem,var(--available-width))]">
            {levels.length > 0 && (
              <div role="group" aria-label="Effort" onKeyDown={step}>
                {levels.map((item) => (
                  <button
                    type="button"
                    key={item.value}
                    className={cx(rowButton, "w-full")}
                    disabled={disabled}
                    aria-pressed={item.value === selectedLevel}
                    onClick={() => update(item.value, fast)}
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <Revealed text={item.label} />
                    </span>{" "}
                    {item.detail && <span className="text-meta text-muted">{item.detail}</span>}
                    {item.value === selectedLevel && (
                      <Check aria-hidden className="size-4 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            )}
            {speed && (
              <button
                type="button"
                className={cx(rowButton, "w-full")}
                aria-pressed={fast}
                disabled={disabled}
                onClick={() => update(level, !fast)}
              >
                <Zap
                  aria-hidden
                  className={cx("size-4", fast && "fill-current text-highlight-icon")}
                />{" "}
                Fast mode
              </button>
            )}
            {speed && agent?.id === "pi" && (
              <p className="px-2 pb-1 text-small text-muted">Faster answers may cost more.</p>
            )}
            {windows && (
              <WindowMenu
                model={windows}
                tier={windowTier}
                choose={(id) => {
                  if (controls) controls.changeModel(windows.id, level, undefined, id);
                  else options?.chooseTier?.(id, windows.id);
                  setActive(null);
                }}
              />
            )}
            {ultraButton}
          </Choices>
        </Popover.Root>
      )}
      {agent && hasPermissions && (
        <Popover.Root
          open={active === "permissions"}
          onOpenChange={(open) => setActive(open ? "permissions" : null)}
        >
          <Popover.Trigger
            data-picker="permissions"
            disabled={disabled}
            aria-label={`Permissions, ${permission}`}
            title={permission}
            className={cx(triggerStyle, "shrink-0 whitespace-nowrap @max-[10.5rem]/pickers:px-1")}
          >
            <ModeIcon mode={mode ?? ""} aria-hidden className="size-3.5" />
            <span
              data-permission-mode=""
              aria-live="polite"
              className={cx(mode !== "full-access" && "@max-[13.5rem]/pickers:hidden")}
            >
              {permission}
            </span>
          </Popover.Trigger>
          <Choices name="Permissions" className="w-[min(20rem,var(--available-width))]">
            {next && (
              <p role="status" className="px-2 py-1 text-muted">
                Changing to {modeName(next)}…
              </p>
            )}
            <PermissionRow
              agent={agent}
              mode={mode}
              disabled={disabled}
              refusal={controls?.modeRefusal}
              onChoose={controls?.changeMode ?? onPickMode}
            />
          </Choices>
        </Popover.Root>
      )}
    </div>
  );
}

function Choices({
  name,
  className,
  children,
}: {
  name: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <Popover.Portal>
      <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
        <Popover.Popup
          aria-label={name}
          className={cx(
            "floating-layer max-h-[var(--available-height)] overflow-y-auto rounded-card p-1.5 text-small",
            className,
          )}
        >
          {children}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}

function AgentProblem({ agent, retry }: { agent: Agent; retry: () => void }) {
  const source = useSource();
  return (
    <div
      role="note"
      aria-label={agentName(agent) + " problem"}
      className="flex shrink-0 gap-2 border-b border-line px-3 py-2"
    >
      <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0 text-appr-badge-fg" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="break-words whitespace-pre-line">
          <Revealed text={agent.message || states[agent.state]} />
        </p>
        <div className="flex gap-3 text-muted">
          <Popover.Close
            className="underline hover:text-primary"
            onClick={() => openAgentSettings(agent.id, source.machineId)}
          >
            Open in Settings
          </Popover.Close>
          <button className="underline hover:text-primary" onClick={retry}>
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="p-2">
      <Revealed text={message} />
      <button className={rowButton} onClick={retry}>
        Try again
      </button>
    </div>
  );
}

export function offeredChoices(
  options: Result<"agents.acpOffers">["options"],
  draft: AcpSelection,
) {
  return draft.filter(({ id, value }) =>
    options.some((row) => row.id === id && row.choices.some((choice) => choice.value === value)),
  );
}

function OptionPanel({
  agent,
  project,
  session,
  model,
  level,
  draft,
  pick,
}: {
  agent: string;
  project?: string;
  session?: string;
  model: string | null;
  level: string | null;
  draft?: AcpSelection;
  pick?: (items: AcpSelection) => void;
}) {
  const source = useSource();
  const [options, setOptions] = useState<Result<"agents.acpOffers">["options"]>();
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let current = true;
    setOptions(undefined);
    fail("");
    void source
      .acpOffers({
        agent,
        model,
        target: session ? { session } : project ? { project } : undefined,
      })
      .then((reply) => {
        if (!current) return;
        if (reply.ok) {
          setOptions(reply.value.options);
          fail("");
        } else fail(reply.failure.message);
      });
    return () => {
      current = false;
    };
  }, [agent, project, session, model, source, attempt]);
  async function choose(item?: AcpSelection[number]) {
    const items = item ? [item] : [];
    if (!session) {
      const keep = offeredChoices(options ?? [], draft ?? []).filter((old) => old.id !== item?.id);
      pick?.([...keep, ...items]);
      return;
    }
    wait(true);
    const reply = await source.setModel(
      session,
      model,
      level,
      undefined,
      undefined,
      undefined,
      items,
    );
    wait(false);
    if (!reply.ok) fail(reply.failure.message);
    else retry((n) => n + 1);
  }
  return (
    <div className="flex w-2/5 shrink-0 flex-col gap-3 overflow-y-auto border-l border-line p-3 wrap-anywhere">
      {error ? (
        <p role="alert">
          {error} <button onClick={() => retry((n) => n + 1)}>Try again</button>
        </p>
      ) : !options ? (
        "Loading options…"
      ) : !options.length ? (
        <>
          No other options
          {(session || !!draft?.length) && (
            <button className={rowButton} disabled={busy} onClick={() => void choose()}>
              Forget unavailable choices
            </button>
          )}
        </>
      ) : null}
      {options?.map((row) => {
        const saved = draft?.find((item) => item.id === row.id)?.value;
        const value = row.choices.some((item) => item.value === saved) ? saved : row.currentValue;
        return (
          <fieldset key={row.id} disabled={busy} className="min-w-0">
            <legend className="font-medium">{row.name}</legend>
            {row.description && <p className="text-muted">{row.description}</p>}
            {row.choices.map((item, index) => (
              <div key={item.value}>
                {item.group && row.choices[index - 1]?.group !== item.group && (
                  <p className="mt-1 text-muted">{item.group}</p>
                )}
                <button
                  className={cx(rowButton, "w-full flex-col items-start gap-0")}
                  aria-pressed={value === item.value}
                  onClick={() => void choose({ id: row.id, value: item.value })}
                >
                  {item.name}
                  {item.description && (
                    <span className="text-meta text-muted">{item.description}</span>
                  )}
                </button>
              </div>
            ))}
          </fieldset>
        );
      })}
    </div>
  );
}
