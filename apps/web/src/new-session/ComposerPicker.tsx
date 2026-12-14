import { Slider } from "@base-ui/react/slider";
import { Popover } from "@base-ui/react/popover";
import antigravity from "@lobehub/icons-static-svg/icons/antigravity-color.svg";
import claudecode from "@lobehub/icons-static-svg/icons/claude-color.svg";
import codex from "@lobehub/icons-static-svg/icons/openai.svg";
import copilot from "@lobehub/icons-static-svg/icons/githubcopilot.svg";
import grok from "@lobehub/icons-static-svg/icons/grok.svg";
import opencode from "@lobehub/icons-static-svg/icons/opencode.svg";
import pi from "./pi.svg";
import { Bot, Check, Search, Shield, Star, Zap } from "lucide-react";
import { useState } from "react";
import { findModel, levelItems, modelItems, toChoice } from "../agent-line/choices";
import { modeItems } from "../permissions/ModePicker";
import { modeName, type PermissionMode } from "../permissions/modes";
import { useSource, type Agent } from "../sessions/data";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import type { AgentList } from "./agents";
import { canRun } from "./choose";
import { remember } from "./memory";
import type { ModelList } from "./models";

const marks = new Map(
  Object.entries({ antigravity, claudecode, codex, copilot, grok, opencode, pi }),
);

function agentName(agent: Agent) {
  return agent.id === "copilot" ? "GitHub Copilot" : agent.name;
}

function Mark({ agent }: { agent: Agent }) {
  const src = marks.get(agent.id);
  const className = "size-4 shrink-0";
  if (!src) return <Bot aria-hidden className={className} />;
  if (src === pi) return <img alt="" className={cx(className, "scale-[1.7]")} src={src} />;
  if (src === antigravity || src === claudecode)
    return <img alt="" className={className} src={src} />;
  return (
    <span
      aria-hidden
      className={cx(className, "bg-current")}
      style={{ mask: `url("${src}") center / contain no-repeat` }}
    />
  );
}

interface Favorite {
  agent: string;
  model: string;
  name: string;
}

function readFavorites(key: string): Favorite[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(rows)
      ? rows.filter(
          (row: unknown): row is Favorite =>
            typeof row === "object" &&
            row !== null &&
            "agent" in row &&
            "model" in row &&
            "name" in row &&
            typeof row.agent === "string" &&
            typeof row.model === "string" &&
            typeof row.name === "string",
        )
      : [];
  } catch {
    return [];
  }
}

const iconButton =
  "grid size-8 shrink-0 place-items-center rounded-md hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:text-accent disabled:opacity-40 [&_svg]:size-4";
const rowButton =
  "flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left hover:bg-hover aria-pressed:bg-accent-soft aria-pressed:text-accent disabled:opacity-45";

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
    allowed: (mode: PermissionMode) => boolean;
    changeMode: (mode: PermissionMode) => void;
  };
  fast: boolean;
  ultracode: boolean;
  toggleUltracode: () => void;
  disabled: boolean;
  retryAgents: () => void;
  retryModels: () => void;
}

export function ComposerPicker({
  list,
  agent,
  models,
  model,
  level,
  mode,
  fast,
  ultracode,
  toggleUltracode,
  disabled,
  retryAgents,
  retryModels,
  sessionControls: controls,
}: Props) {
  const source = useSource();
  const key = "whaleshark.favoriteModels." + (source.machineId ?? "local");
  const [favorites, setFavorites] = useState(() => readFavorites(key));
  const [stars, setStars] = useState(false);
  const [query, setQuery] = useState("");
  const [permissions, setPermissions] = useState(false);
  const agents =
    list.status === "listed"
      ? list.agents.toSorted((a, b) =>
          agentName(a).localeCompare(agentName(b), undefined, { sensitivity: "base" }),
        )
      : [];
  const entry = findModel(models, model);
  const current =
    entry ??
    (model === null && models.status === "listed"
      ? models.models.find((item) => item.isDefault)
      : undefined);
  const selectedLevel = level ?? current?.defaultLevel ?? "";
  const effort = current?.levels.find((item) => item.id === selectedLevel);
  const title =
    model && !current
      ? model
      : !agent && controls
        ? controls.name
        : agent
          ? (current?.name ?? agentName(agent))
          : list.status === "loading"
            ? "Loading agents"
            : "No agent available";
  const items: Favorite[] = stars
    ? favorites.filter((item) => !controls || item.agent === agent?.id)
    : agent && agent.capabilities.models && models.status === "listed"
      ? modelItems(models, null).map((item) => ({
          agent: agent.id,
          model: item.value,
          name: item.label,
        }))
      : [];
  const filtered = items.filter((item) =>
    [item.name, item.model].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())),
  );
  function toggleFavorite(item: Favorite) {
    const next = favorites.some((f) => f.agent === item.agent && f.model === item.model)
      ? favorites.filter((f) => f.agent !== item.agent || f.model !== item.model)
      : [...favorites, item];
    setFavorites(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      return;
    }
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
    if (switched || next !== model)
      remember({
        agent: id,
        ...(switched && { picked: undefined }),
        pickedModel: { agent: id, model: next, level: null },
      });
  }
  function update(next: string | null, speed: boolean) {
    if (controls) {
      if (current && speed !== fast) controls.changeModel(current.id, next, speed);
      else if (current && next !== level) controls.changeModel(current.id, next);
      return;
    }
    if (agent && current)
      remember({ pickedModel: { agent: agent.id, model: current.id, level: next, fast: speed } });
  }
  return (
    <Popover.Root
      open={controls?.open}
      onOpenChange={(open) => {
        controls?.setOpen(open);
        setQuery("");
        setStars(false);
        setPermissions(false);
      }}
    >
      <Popover.Trigger
        id={controls?.id}
        disabled={disabled}
        aria-label={`Agent and model, ${agent ? agentName(agent) : ""} ${title} ${effort?.name ?? ""}`}
        className="ml-auto flex h-7 min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 text-small hover:bg-hover data-popup-open:bg-hover"
      >
        {agent && <Mark agent={agent} />}
        <span className="truncate">
          <Revealed text={title} />
        </span>
        {effort && <span className="shrink-0 text-muted">{effort.name}</span>}
        {fast && <Zap aria-label="Fast mode" className="size-3.5 fill-current text-amber-500" />}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup
            aria-label="Agent and model"
            className="floating-layer flex max-h-[min(24rem,var(--available-height))] w-[min(492px,var(--available-width))] flex-col overflow-hidden rounded-xl text-small"
          >
            <div className="flex min-h-0 flex-1">
              <div className="flex w-13 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-line py-1.5">
                <button
                  className={iconButton}
                  aria-label="Favorite models"
                  title="Favorite models"
                  aria-pressed={stars}
                  onClick={() => {
                    setStars(!stars);
                    setQuery("");
                  }}
                >
                  <Star className={stars ? "fill-current" : ""} />
                </button>
                {agents.map((item) => (
                  <button
                    key={item.id}
                    className={iconButton}
                    title={
                      (item.id !== agent?.id && controls?.switchReason) ||
                      (item.message ? agentName(item) + " · " + item.message : agentName(item))
                    }
                    aria-label={agentName(item)}
                    disabled={
                      disabled ||
                      !canRun(item) ||
                      (!!controls?.switchReason && item.id !== agent?.id)
                    }
                    aria-pressed={!stars && item.id === agent?.id}
                    onClick={() => {
                      setStars(false);
                      setQuery("");
                      if (item.id !== agent?.id) choose(item.id, null);
                    }}
                  >
                    <Mark agent={item} />
                  </button>
                ))}
              </div>
              <div className="flex min-w-0 flex-1 flex-col">
                <label className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-3 text-muted focus-within:border-accent">
                  <Search className="size-4" />
                  <input
                    type="search"
                    aria-label="Search models"
                    placeholder="Search models…"
                    className="min-w-0 flex-1 bg-transparent text-primary outline-none"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                </label>
                <div
                  key={String(stars) + agent?.id + query}
                  className="h-69 min-h-0 overflow-y-auto overscroll-contain p-1.5"
                >
                  {list.status === "failed" ? (
                    <Failure message={list.message} retry={retryAgents} />
                  ) : list.status === "loading" ? (
                    "Loading agents…"
                  ) : !stars && agent?.capabilities.models && models.status === "failed" ? (
                    <Failure message={models.message} retry={retryModels} />
                  ) : !stars && agent?.capabilities.models && models.status === "loading" ? (
                    "Loading models…"
                  ) : !filtered.length ? (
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
                    filtered.map((item) => {
                      const owner = agents.find((candidate) => candidate.id === item.agent);
                      const selected = agent?.id === item.agent && (model ?? "") === item.model;
                      const saved = favorites.some(
                        (f) => f.agent === item.agent && f.model === item.model,
                      );
                      const available =
                        owner &&
                        canRun(owner) &&
                        owner.capabilities.models &&
                        (owner !== agent ||
                          models.status !== "listed" ||
                          !item.model ||
                          !!findModel(models, item.model));
                      return (
                        <div
                          key={JSON.stringify([item.agent, item.model])}
                          className={cx(
                            "flex items-center rounded-md",
                            selected && "bg-accent-soft",
                          )}
                        >
                          <button
                            className={rowButton}
                            disabled={disabled || !available}
                            aria-pressed={selected}
                            title={owner ? agentName(owner) + " · " + item.name : item.name}
                            onClick={() => choose(item.agent, toChoice(item.model))}
                          >
                            {stars && owner && <Mark agent={owner} />}
                            <span className="min-w-0 flex-1 truncate">
                              <Revealed text={item.name} />
                            </span>
                            {selected && <Check className="size-4" />}
                          </button>
                          {item.model && (
                            <button
                              className={iconButton}
                              aria-label={"Favorite " + item.name}
                              aria-pressed={saved}
                              onClick={() => toggleFavorite(item)}
                            >
                              <Star
                                className={saved ? "fill-current text-amber-500" : "text-subtle"}
                              />
                            </button>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-t border-line p-2">
              {current && current.levels.length > 0 && (
                <EffortSlider
                  key={current.id}
                  items={levelItems(current, null).filter(
                    (item) => item.value || !current.defaultLevel,
                  )}
                  selected={selectedLevel}
                  disabled={disabled}
                  onChoose={(value) =>
                    update(value === current.defaultLevel ? null : toChoice(value), fast)
                  }
                />
              )}
              {agent?.id === "claudecode" && (
                <button
                  type="button"
                  aria-pressed={ultracode}
                  disabled={disabled}
                  title="Ultracode requires Claude Code Workflows and a supported model"
                  className="ml-auto h-7 rounded-md border border-line-strong px-2 text-small font-medium hover:bg-hover aria-pressed:bg-active disabled:opacity-45"
                  onClick={toggleUltracode}
                >
                  <span className={ultracode ? "ultracode-shimmer" : undefined}>Ultracode</span>
                </button>
              )}
              {(!controls || agent?.id === "claudecode") && current?.fast && (
                <button
                  className={cx(iconButton, agent?.id !== "claudecode" && "ml-auto")}
                  aria-label="Fast mode"
                  disabled={disabled}
                  title="Fast mode"
                  aria-pressed={fast}
                  onClick={() => update(level, !fast)}
                >
                  <Zap className={fast ? "fill-current text-amber-500" : ""} />
                </button>
              )}
              {agent && mode && (
                <Popover.Root open={permissions} onOpenChange={setPermissions}>
                  <Popover.Trigger
                    className={cx(
                      iconButton,
                      agent.id !== "claudecode" && (!!controls || !current?.fast) && "ml-auto",
                    )}
                    aria-label="Permission mode"
                    title={modeName(mode)}
                  >
                    <Shield />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner side="top" align="end" sideOffset={6} className="z-50">
                      <Popover.Popup
                        aria-label="Permissions"
                        className="floating-layer max-h-(--available-height) overflow-auto rounded-lg p-1 text-small"
                      >
                        {modeItems(agent.modes ?? []).map((item) => (
                          <button
                            key={item.value}
                            className={cx(rowButton, "w-full")}
                            disabled={disabled || (!!controls && !controls.allowed(item.value))}
                            aria-pressed={mode === item.value}
                            onClick={() => {
                              if (controls) controls.changeMode(item.value);
                              else remember({ picked: { agent: agent.id, mode: item.value } });
                              setPermissions(false);
                            }}
                          >
                            <span className="flex flex-1 flex-col">
                              {item.label}
                              <span className="text-meta text-muted">{item.detail}</span>
                            </span>
                            {mode === item.value && <Check className="size-4" />}
                          </button>
                        ))}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
              )}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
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
  selected,
  disabled,
  onChoose,
}: {
  items: ReturnType<typeof levelItems>;
  selected: string;
  disabled: boolean;
  onChoose: (value: string) => void;
}) {
  const [preview, setPreview] = useState<number | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  if (!disabled && pending !== null) setPending(null);
  const index =
    preview ??
    pending ??
    Math.max(
      0,
      items.findIndex((item) => item.value === selected),
    );
  const last = items.length - 1;
  return (
    <Slider.Root
      className="flex min-w-0 flex-1 items-center gap-3 px-2"
      min={0}
      max={Math.max(1, last)}
      step={0.001}
      value={index}
      disabled={disabled || last === 0}
      onValueChange={setPreview}
      onValueCommitted={(next) => {
        setPreview(null);
        const item = items[Math.round(next)];
        if (item && item.value !== selected) {
          setPending(Math.round(next));
          onChoose(item.value);
        }
      }}
    >
      <span className="w-18 shrink-0 truncate text-small text-muted">
        {items[Math.round(index)]?.label}
      </span>
      <Slider.Control className="flex h-8 min-w-0 flex-1 touch-none items-center px-1.5 select-none">
        <Slider.Track className="relative h-3 w-full before:absolute before:inset-y-0 before:-inset-x-1.5 before:rounded-full before:bg-accent/25">
          <Slider.Indicator
            className={cx(
              "relative h-full bg-accent before:absolute before:inset-y-0 before:-left-1.5 before:w-1.5 before:rounded-l-full before:bg-accent",
              preview === null && "motion-safe:transition-[width] duration-150 ease-out",
            )}
          />
          {items.map((item, i) => (
            <span
              key={item.value}
              aria-hidden
              title={item.label}
              className={cx(
                "absolute top-1/2 size-1 -translate-1/2 rounded-full",
                i <= index ? "bg-accent-fg" : "bg-accent/70",
              )}
              style={{ left: (100 * i) / Math.max(1, last) + "%" }}
            />
          ))}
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
            getAriaValueText={(_, value) => items[Math.round(value)]?.label ?? ""}
            className={cx(
              "size-4.5 rounded-full border border-accent bg-elevated has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent",
              preview === null &&
                "motion-safe:transition-[inset-inline-start] duration-150 ease-out",
            )}
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}
