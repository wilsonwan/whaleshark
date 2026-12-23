import { Slider } from "@base-ui/react/slider";
import { Popover } from "@base-ui/react/popover";
import { AgentMark } from "../agent-line/AgentMark";
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronRight,
  Search,
  Star,
  TriangleAlert,
  Zap,
} from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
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
  modelItems,
  modelProviders,
  toChoice,
  unsetLevel,
} from "../agent-line/choices";
import { PermissionRow, type PermissionMode } from "../permissions";
import { useSource, useSourceState, type Agent, type Model } from "../sessions";
import {
  agentChoices,
  agentSetup,
  isOff,
  offeredAgents,
  pickerModels,
  type AgentChoices,
} from "../agents/preferences";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { listAgents, type AgentList } from "./agents";
import { openAgentSettings } from "../agents/open";
import { states } from "../agents/setup";
import { canRun, pickable } from "./choose";
import { isFavorite, useModelFavorites } from "./favorites";
import { modelSections, openAllLimit, searchModels, type ModelRow } from "./model-sections";
import { listModels, useModelLists, type ModelList } from "./models";
import type { AgentChoice } from "./starting";

export const sessionAgentLabel = "Each session's agent";

function agentName(agent: Agent) {
  return agent.id === "copilot" ? "GitHub Copilot" : agent.name;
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
  const at = stops.findIndex((stop) => stop.parentElement?.contains(document.activeElement));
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
  list: AgentList;
  agent: Agent | undefined;
  models: ModelList;
  model: string | null;
  level: string | null;
  mode: string | null;
  sessionControls?: {
    id: string;
    open: boolean;
    setOpen: (open: boolean) => void;
    name: string;
    switchReason?: string;
    switchAgent: (id: string) => void;
    changeModel: (model: string | null, level: string | null, fast?: boolean) => void;
    /** The mode a switch that still runs goes to. */
    nextMode?: PermissionMode;
    /** Why the session may not use the mode, or undefined when it may. */
    modeRefusal: (mode: PermissionMode) => string | undefined;
    changeMode: (mode: PermissionMode) => void;
  };
  /** Takes a pick where the picker is not that of a session. */
  onPick?: (choice: AgentChoice) => void;
  onPickMode?: (mode: PermissionMode) => void;
  onUseSessionAgent?: () => void;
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
  fast: boolean;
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
  const items = modelItems({ status: "listed", models: [...offered] }, null);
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
  list,
  agent,
  models,
  model,
  level,
  mode,
  onPick,
  onPickMode,
  onUseSessionAgent,
  onUseApi,
  apiSelected,
  automatic = false,
  label,
  arrow = false,
  filled = false,
  fast,
  ultracode = false,
  toggleUltracode,
  disabled,
  retryAgents,
  retryModels,
  sessionControls: controls,
}: Props) {
  const source = useSource();
  const {
    favorites,
    loading: favoritesLoading,
    toggleFavorite,
    refused,
    setRefused,
  } = useModelFavorites(source);
  const [openHere, setOpenHere] = useState(false);
  const opened = controls ? controls.open : openHere;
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
  const choices = agentChoices(useSourceState()?.settings);
  const writer = !!onUseSessionAgent;
  const pickerName = writer ? "Written by" : "Agent and model";
  const offered = writer ? list : offeredAgents(list, choices?.agentPreferences, agent?.id);
  const agents = pickerAgents(offered, agent?.id, writer);
  const current = model === null && !writer ? defaultModel(models) : findModel(models, model);
  const selectedLevel = level ?? current?.defaultLevel ?? "";
  const effort = current?.levels.find((item) => item.id === selectedLevel);
  const title =
    label ??
    (model && !current
      ? model
      : !agent && controls
        ? controls.name
        : agent
          ? (current?.name ?? agentName(agent))
          : list.status === "loading"
            ? "Loading agents"
            : "No agent available");
  const writerName = writer && agent && model !== null ? agentName(agent) : null;
  const displayTitle = writerName ? `${writerName} · ${title}` : title;
  const providers = modelProviders(models);
  const provider = current && providers.get(current.id);
  const listedFavorites = favorites.filter((item) => !controls || item.agent === agent?.id);
  /** Undefined while the models of the agent in use, which decide it, are being read. */
  function canChoose(item: ModelRow): boolean | undefined {
    const owner = agents.find((candidate) => candidate.id === item.agent);
    if (!owner?.capabilities.models || !canRun(owner)) return false;
    if (isOff(choices?.agentPreferences, owner.id)) return false;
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
  const stuck = !!agent && !canRun(agent);
  useEffect(() => {
    if (!opened || !agentId) return;
    if (stuck) listAgents(source, true, true);
    if (listsModels) listModels(source, agentId, "recent");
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
  const items: ModelRow[] = stars
    ? listedFavorites.map((item) =>
        item.agent === agent?.id && providers.has(item.model)
          ? { ...item, provider: providers.get(item.model) }
          : item,
      )
    : ownRows;
  const searching = query.trim() !== "";
  const found = searchModels(items, query);
  const beyond = opened && stars && searching && !found.length;
  const others = controls
    ? []
    : agents.filter(
        (item) =>
          item !== agent &&
          item.capabilities.models &&
          canRun(item) &&
          !isOff(choices?.agentPreferences, item.id),
      );
  const modelsOf = useModelLists(
    source,
    others.map((item) => item.id),
    beyond,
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
  if (opened && !stars && items.length > 0 && spread?.of !== agentId)
    setSpread({ of: agentId ?? "", open: !modelSections(items) || items.length <= openAllLimit });
  const isOpen = ({ provider, rows }: { provider?: string; rows: readonly ModelRow[] }) =>
    provider === undefined ||
    (toggled[provider] ?? (spread?.open || rows.some((row) => row.model === selectedModel)));
  /** So that choosing a model in one section does not close another. */
  function keepSections(changes: Readonly<Record<string, boolean>> = {}) {
    const open = sections?.flatMap((section) =>
      section.provider === undefined ? [] : [[section.provider, isOpen(section)] as const],
    );
    setToggled({ ...Object.fromEntries(open ?? []), ...changes });
  }
  function choose(id: string, next: string | null) {
    const switched = id !== agent?.id;
    if (controls) {
      if (switched) {
        controls.setOpen(false);
        controls.switchAgent(id);
      } else if (next !== model) controls.changeModel(next, level);
      return;
    }
    if (switched || automatic || next !== model)
      onPick?.({ agent: id, model: next, level: null, fast: false });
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
    const selected = agent?.id === item.agent && selectedModel === item.model;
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
        className={cx("flex items-center rounded-row", selected && "bg-accent-soft")}
      >
        <button
          data-model-stop
          className={rowButton}
          disabled={disabled || !available}
          aria-pressed={selected}
          title={[owner && agentName(owner), item.name, item.provider].filter(Boolean).join(" · ")}
          onClick={() => {
            keepSections();
            choose(item.agent, toChoice(item.model));
          }}
        >
          {stars && owner && <AgentMark agent={owner.id} />}
          <span className="min-w-0 truncate">
            <Revealed text={item.name} />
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
  return (
    <Popover.Root
      open={opened}
      onOpenChange={(open) => {
        setOpenHere(open);
        controls?.setOpen(open);
      }}
    >
      <Popover.Trigger
        id={controls?.id}
        disabled={disabled}
        aria-label={[
          `${pickerName},`,
          agent && !writer ? agentName(agent) : "",
          displayTitle + (provider ? `, ${provider}` : ""),
          effort?.name ?? "",
        ]
          .filter(Boolean)
          .join(" ")}
        title={provider ? `${displayTitle} · ${provider}` : undefined}
        className={cx(
          "ml-auto flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden",
          filled
            ? "h-8.5 rounded-full bg-control px-3.5 text-ui hover:bg-control-hover data-popup-open:bg-control-hover"
            : "h-7 rounded-row px-2 text-small hover:bg-hover data-popup-open:bg-hover",
          apiSelected && "max-w-64!",
        )}
      >
        {agent && <AgentMark agent={agent.id} size="size-3.5" />}
        <span className="truncate">
          {writerName && (
            <>
              <Revealed text={writerName} />
              <span className="px-0.5"> · </span>
            </>
          )}
          <Revealed text={title} />
        </span>
        {effort && <span className="shrink-0 text-muted">{effort.name}</span>}
        {fast && (
          <Zap aria-label="Fast mode" className="size-3.5 fill-current text-highlight-icon" />
        )}
        {arrow && <ChevronDown aria-hidden className="ml-1 size-3.5 shrink-0 text-muted" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup
            aria-label={pickerName}
            initialFocus={(openType) =>
              openType === "mouse" || openType === "keyboard" || openType === "pen"
                ? (search.current ?? true)
                : true
            }
            className="floating-layer flex max-h-[min(27.5rem,var(--available-height))] w-[min(492px,var(--available-width))] flex-col overflow-hidden rounded-card text-small"
          >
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
                    aria-pressed={label === sessionAgentLabel}
                    onClick={onUseSessionAgent}
                  >
                    {sessionAgentLabel}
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
                {agents.map((item) => (
                  <button
                    key={item.id}
                    className={writer ? cx(rowButton, "flex-none!") : cx(iconButton, inUseMark)}
                    title={
                      (item.id !== agent?.id && controls?.switchReason) ||
                      (item.message ? agentName(item) + " · " + item.message : agentName(item))
                    }
                    aria-label={agentName(item)}
                    disabled={disabled || (!!controls?.switchReason && item.id !== agent?.id)}
                    aria-pressed={view === "agent" && item.id === agent?.id}
                    aria-current={!writer && item.id === agent?.id ? "true" : undefined}
                    onClick={() => {
                      show("agent");
                      if (item.id !== agent?.id)
                        choose(
                          item.id,
                          writer ? null : (choices?.agentPreferences[item.id]?.startWith ?? null),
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
                  {agent && !canRun(agent) && (
                    <AgentProblem
                      agent={agent}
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
                        : [view, agent?.id, query, models.status].join(" ")
                    }
                    ref={openList}
                    data-show-selected={sections || stars ? "" : undefined}
                    onKeyDown={(event) => moveFocus(event, search.current)}
                    className="h-69 min-h-0 overflow-y-auto overscroll-contain p-1.5"
                  >
                    {writer && !searching && (
                      <button
                        data-model-stop
                        className={cx(rowButton, "w-full")}
                        disabled={disabled}
                        aria-pressed={model === null}
                        onClick={() => agent && choose(agent.id, null)}
                      >
                        Agent's own choice
                      </button>
                    )}
                    {list.status === "failed" ? (
                      <Failure message={list.message} retry={retryAgents} />
                    ) : list.status === "loading" ? (
                      "Loading agents…"
                    ) : !stars && agent?.capabilities.models && models.status === "failed" ? (
                      !canRun(agent) && models.message === agent.message ? null : (
                        <Failure message={models.message} retry={retryModels} />
                      )
                    ) : !view ||
                      (reading && !filtered.length) ||
                      (!stars && agent?.capabilities.models && models.status === "loading") ? (
                      "Loading models…"
                    ) : writer && !searching && !filtered.length ? null : !filtered.length ? (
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
                                      keepSections({ [section.provider!]: !isOpen(section) })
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
            </div>
            {refused && (
              <p role="alert" className="shrink-0 border-t border-line px-3 py-1.5 text-error">
                {refused}
              </p>
            )}
            <div className="flex shrink-0 flex-col gap-1 border-t border-line p-2 not-has-[button,input]:not-has-[[role=group]]:hidden">
              <div className="flex flex-wrap items-center gap-1 empty:hidden">
                {current && current.levels.length > 0 && (
                  <EffortSlider
                    key={current.id}
                    items={levelItems(current, null)}
                    chosen={level}
                    standard={current.defaultLevel}
                    disabled={disabled}
                    onChoose={(value) => update(value, fast)}
                  />
                )}
                {toggleUltracode && agent?.id === "claudecode" && (
                  <button
                    type="button"
                    aria-pressed={ultracode}
                    disabled={disabled}
                    title="Ultracode requires Claude Code Workflows and a supported model"
                    className="ml-auto h-7 rounded-full bg-control px-3 text-small font-medium hover:bg-control-hover aria-pressed:bg-chosen disabled:opacity-45"
                    onClick={toggleUltracode}
                  >
                    <span className={ultracode ? "ultracode-shimmer" : undefined}>Ultracode</span>
                  </button>
                )}
                {!writer && (!controls || agent?.id === "claudecode") && current?.fast && (
                  <button
                    className={cx(
                      iconButton,
                      !(toggleUltracode && agent?.id === "claudecode") && "ml-auto",
                    )}
                    aria-label="Fast mode"
                    disabled={disabled}
                    title="Fast mode"
                    aria-pressed={fast}
                    onClick={() => update(level, !fast)}
                  >
                    <Zap className={fast ? "fill-current text-highlight-icon" : ""} />
                  </button>
                )}
              </div>
              {agent && (mode || (onPickMode && agent.modes?.length)) && (
                <PermissionRow
                  agent={agent}
                  mode={mode}
                  next={controls?.nextMode}
                  disabled={disabled}
                  refusal={controls?.modeRefusal}
                  onChoose={controls?.changeMode ?? onPickMode}
                />
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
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

function EffortSlider({
  items,
  chosen,
  standard,
  disabled,
  onChoose,
}: {
  items: ReturnType<typeof levelItems>;
  chosen: string | null;
  /** The level that runs while none is chosen, when it is known. */
  standard: string | undefined;
  disabled: boolean;
  onChoose: (value: string) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  if (!disabled && pending !== null) setPending(null);
  const index =
    preview ?? pending ?? items.findIndex((item) => item.value === (chosen ?? standard));
  const unset = index < 0;
  const last = items.length - 1;
  const at = (position: number) => items[Math.min(last, Math.round(position))];
  const betweenSteps = 0.0001;
  const untouched = chosen === null && preview === null && pending === null;
  const position = untouched ? index + (index > 0 ? betweenSteps : -betweenSteps) : index;
  return (
    <Slider.Root
      className="flex min-w-0 flex-1 items-center gap-3 px-2"
      min={0}
      max={Math.max(1, last)}
      step={0.001}
      value={position}
      disabled={disabled || (last === 0 && !unset)}
      onValueChange={setPreview}
      onValueCommitted={(next) => {
        setPreview(null);
        const item = at(next);
        if (item && item.value !== chosen) {
          setPending(items.indexOf(item));
          onChoose(item.value);
        }
      }}
    >
      <span className="w-18 shrink-0 truncate text-small text-muted">
        {unset ? (chosen ?? unsetLevel) : at(index)?.label}
      </span>
      <Slider.Control
        className={cx(
          "flex h-8 min-w-0 flex-1 touch-none items-center rounded-row px-1.5 select-none",
          unset && "has-focus-visible:outline-2 has-focus-visible:outline-accent",
        )}
      >
        <Slider.Track className="relative h-3 w-full before:absolute before:inset-y-0 before:-inset-x-1.5 before:rounded-full before:bg-accent/25">
          {!unset && (
            <Slider.Indicator
              className={cx(
                "relative h-full bg-accent before:absolute before:inset-y-0 before:-left-1.5 before:w-1.5 before:rounded-l-full before:bg-accent",
                preview === null && "motion-safe:transition-[width] duration-150 ease-out",
              )}
            />
          )}
          {items.map((item, i) => {
            const left = (100 * i) / Math.max(1, last) + "%";
            return (
              <Fragment key={item.value}>
                <span
                  aria-hidden
                  title={item.label}
                  className={cx(
                    "absolute top-1/2 size-1 -translate-1/2 rounded-full",
                    i <= index ? "bg-accent-fg" : "bg-accent/70",
                  )}
                  style={{ left }}
                />
                {item.value === standard && (
                  <span
                    aria-hidden
                    className={cx(
                      "pointer-events-none absolute top-full mt-1 text-micro leading-none font-normal tracking-normal text-muted",
                      i === 0
                        ? "-ml-1.5"
                        : i === last
                          ? "ml-1.5 -translate-x-full"
                          : "-translate-x-1/2",
                    )}
                    style={{ left }}
                  >
                    {defaultMark}
                  </span>
                )}
              </Fragment>
            );
          })}
          <Slider.Thumb
            aria-label="Effort"
            onKeyDownCapture={(event) => {
              const delta = ["ArrowRight", "ArrowUp"].includes(event.key)
                ? 1
                : ["ArrowLeft", "ArrowDown"].includes(event.key)
                  ? -1
                  : 0;
              if (!delta) return;
              event.preventDefault();
              event.stopPropagation();
              const item = items[Math.round(index) + delta];
              if (item && !disabled) onChoose(item.value);
            }}
            getAriaValueText={(_, value) => {
              if (unset) return chosen ?? unsetLevel;
              const item = at(value);
              return item ? item.label + (item.value === standard ? ", default" : "") : "";
            }}
            className={cx(
              "size-4.5 rounded-full border border-accent bg-float has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent",
              preview === null &&
                "motion-safe:transition-[inset-inline-start] duration-150 ease-out",
              untouched && "pointer-events-none",
              unset && "opacity-0",
            )}
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}
