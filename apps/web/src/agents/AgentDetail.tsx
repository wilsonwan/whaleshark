import type { AgentPreference } from "@whaleshark/protocol";
import { ChevronRight, Ellipsis, GripVertical, Star } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { canRun } from "../new-session/choose";
import { isFavorite, useModelFavorites } from "../new-session/favorites";
import { listAgents } from "../new-session/agents";
import { listModels, useModelList } from "../new-session/models";
import { openAllLimit } from "../new-session/model-sections";
import { useSource, useSourceState, type Agent, type Model } from "../sessions";
import { agentPreferences } from "../settings/machine-settings";
import type { SettingState } from "../settings/setting";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { Menu, MenuItem } from "../ui/Menu";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";
import {
  added,
  canMove,
  groupOf,
  modelsSummary,
  moved,
  movedTo,
  orderedModels,
  removed,
  renamed,
  shown,
  withPreference,
  withVariables,
} from "./preferences";
import { EnvironmentVariables } from "../settings/EnvironmentVariables";
import { plainText } from "../git/paths";

const iconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-row text-muted hover:bg-hover disabled:opacity-50";

type Preferences = SettingState<NonNullable<ReturnType<typeof agentPreferences.read>>>;

function addedOnly(preference: AgentPreference | undefined): Model[] {
  return (preference?.added ?? []).map((model) => ({
    id: model.id,
    name: model.name ?? model.id,
    description: null,
    isDefault: false,
    added: true,
    levels: [],
  }));
}

function groups(models: readonly Model[]) {
  const found = new Map<string | undefined, Model[]>();
  for (const model of models) {
    const group = found.get(groupOf(model));
    if (group) group.push(model);
    else found.set(groupOf(model), [model]);
  }
  return [...found];
}

function matches(model: Model, query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const text = [model.name, model.id, model.provider ?? ""].join(" ").toLowerCase();
  return words.every((word) => text.includes(word));
}

/** " · 3 of 12 models shown", once the agent has listed its models. */
export function ShownModels({
  agent,
  counted,
  after,
}: {
  agent: Agent;
  /** Whether to ask the agent for its models. */
  counted: boolean;
  /** What stands between it and the text before it. */
  after: string;
}) {
  const source = useSource();
  const runs = agent.capabilities.models && canRun(agent);
  const { list } = useModelList(source, agent.id, runs && counted);
  const hidden = useSourceState()?.settings?.agentPreferences?.[agent.id]?.hidden;
  if (!runs || list.status !== "listed" || list.models.length === 0) return null;
  const total = list.models.length;
  const shown = list.models.filter((model) => !hidden?.includes(model.id)).length;
  return `${after}${shown} of ${total} ${total === 1 ? "model" : "models"} shown`;
}

/** How many providers the models of the agent come from, as far as they are known. */
export function useProviderCount(agent: Agent) {
  const { list } = useModelList(useSource(), agent.id, false);
  if (list.status !== "listed") return 0;
  return new Set(list.models.flatMap((model) => model.provider ?? [])).size;
}

export function AgentDetail({ agent, preferences }: { agent: Agent; preferences: Preferences }) {
  const preference = preferences.value?.[agent.id];
  const locked = preferences.disabled || preferences.value === undefined;
  const secrets = preferences.targets[0]?.source;
  const source = useSource();
  function recheck() {
    for (const each of new Set([source, ...preferences.targets.map((target) => target.source)])) {
      listAgents(each, true, true);
      listModels(each, agent.id);
    }
  }
  function change(edit: (preference: AgentPreference) => AgentPreference) {
    return preferences.write(withPreference(preferences.value, agent.id, edit));
  }
  return (
    <div className="flex flex-col gap-4">
      {preferences.lines.map((line) => (
        <p key={line} className="text-small text-muted">
          {line}
        </p>
      ))}
      {preferences.failure && (
        <p role="alert" className="text-small text-error whitespace-pre-line">
          {preferences.failure}
        </p>
      )}
      {agent.capabilities.models ? (
        <AgentModels agent={agent} preference={preference} locked={locked} change={change} />
      ) : (
        <p className="text-small text-muted">{agent.name} offers no choice of model.</p>
      )}
      <details className="group flex flex-col">
        <summary className="flex cursor-default items-center gap-1 text-ui font-semibold">
          <ChevronRight
            aria-hidden
            className="size-4 text-muted transition-transform group-open:rotate-90"
          />
          Advanced
        </summary>
        <div className="pt-2 pl-5">
          <EnvironmentVariables
            description={`${agent.name} starts with these, over the variables it inherits.`}
            rows={preference?.env ?? []}
            locked={locked || !secrets}
            saveFailure={preferences.failure}
            save={async (rows) => {
              const taken = await change((current) => withVariables(current, rows));
              if (taken) recheck();
              return taken;
            }}
            setSecret={async (name, value) => {
              if (!secrets) return "Connect to change this setting.";
              const outcome = await secrets.setAgentSecret(agent.id, name, value);
              if (!outcome.ok) return plainText(outcome.failure.message);
              recheck();
              return null;
            }}
          />
        </div>
      </details>
    </div>
  );
}

function AgentModels({
  agent,
  preference,
  locked,
  change,
}: {
  agent: Agent;
  preference: AgentPreference | undefined;
  locked: boolean;
  change: (edit: (preference: AgentPreference) => AgentPreference) => Promise<boolean>;
}) {
  const source = useSource();
  const runs = canRun(agent);
  const { list, reload } = useModelList(source, agent.id, runs);
  const { favorites, toggleFavorite, refused } = useModelFavorites(source);
  const [query, setQuery] = useState("");
  const [dragged, setDragged] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const headingId = useId();
  const listed = list.status === "listed";
  const models = orderedModels(listed ? list.models : addedOnly(preference), preference?.order);
  const hidden = new Set(preference?.hidden);
  const hiddenCount = models.filter((model) => hidden.has(model.id)).length;
  const starred = models.filter((model) =>
    isFavorite(favorites, { agent: agent.id, model: model.id, name: model.name }),
  ).length;
  const filtered = models.filter((model) => matches(model, query));
  const usable = runs && listed;
  async function changeThenList(edit: (preference: AgentPreference) => AgentPreference) {
    if (await change(edit)) reload();
  }
  function row(model: Model, siblings: readonly Model[]) {
    const label = model.name;
    const saved = isFavorite(favorites, { agent: agent.id, model: model.id, name: model.name });
    const up = canMove(models, preference, model.id, -1);
    const down = canMove(models, preference, model.id, 1);
    return (
      <li
        key={model.id}
        draggable={!locked && siblings.length > 1}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = "move";
          setDragged(model.id);
        }}
        onDragEnd={() => setDragged(null)}
        onDragOver={(event) => {
          if (dragged && siblings.some((sibling) => sibling.id === dragged)) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          if (dragged && dragged !== model.id)
            void change((current) => movedTo(current, models, dragged, model.id));
          setDragged(null);
        }}
        className={cx(
          "flex min-h-8 items-center gap-2 rounded-row px-1",
          dragged === model.id && "opacity-50",
          !usable && "text-muted",
        )}
      >
        <GripVertical
          aria-hidden
          className={cx("size-4 shrink-0 text-subtle", siblings.length > 1 && "cursor-grab")}
        />
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {renaming === model.id ? (
            <form
              className="flex min-w-0 flex-1 items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const name = new FormData(event.currentTarget).get("name");
                setRenaming(null);
                const text = typeof name === "string" ? name : "";
                void changeThenList((current) => renamed(current, model.id, text));
              }}
            >
              <Input
                name="name"
                aria-label={`Name of ${model.id}`}
                defaultValue={model.name === model.id ? "" : model.name}
                placeholder={model.id}
                autoFocus
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setRenaming(null);
                  }
                }}
              />
              <Button type="submit">Save</Button>
            </form>
          ) : (
            <span className="min-w-0 truncate" title={model.id}>
              {label}
            </span>
          )}
          {model.added && renaming !== model.id && <Badge>Added</Badge>}
          {model.isDefault && <span className="text-meta text-muted">Agent's default</span>}
          {!usable && renaming !== model.id && (
            <span className="text-meta text-muted">
              {runs ? "Not listed now" : "Sign in to use"}
            </span>
          )}
        </div>
        <Switch
          aria-label={`Show ${label} in the picker`}
          checked={!hidden.has(model.id)}
          disabled={locked}
          onCheckedChange={(next) => void change((current) => shown(current, [model.id], next))}
        />
        <button
          type="button"
          className={iconButton}
          aria-label={`Favorite ${label}`}
          aria-pressed={saved}
          onClick={() =>
            void toggleFavorite({
              agent: agent.id,
              model: model.id,
              name: model.name,
              ...(model.provider && { provider: model.provider }),
            })
          }
        >
          <Star
            className={cx("size-4", saved ? "fill-current text-highlight-icon" : "text-subtle")}
          />
        </button>
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              className={iconButton}
              aria-label={`Actions for ${label}`}
              disabled={locked}
            >
              <Ellipsis className="size-4" />
            </button>
          }
        >
          <MenuItem
            disabled={!up}
            onClick={() => void change((current) => moved(current, models, model.id, -1))}
          >
            Move up
          </MenuItem>
          <MenuItem
            disabled={!down}
            onClick={() => void change((current) => moved(current, models, model.id, 1))}
          >
            Move down
          </MenuItem>
          {model.added && (
            <>
              <MenuItem onClick={() => setRenaming(model.id)}>Rename</MenuItem>
              <MenuItem
                onClick={() => void changeThenList((current) => removed(current, model.id))}
              >
                Remove
              </MenuItem>
            </>
          )}
        </Menu>
      </li>
    );
  }
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h4 id={headingId} className="text-ui font-semibold">
          Models
        </h4>
        {models.length > 0 && (
          <>
            <span className="text-small text-muted">
              {modelsSummary(models, hiddenCount, starred)}
            </span>
            <span className="ml-auto flex gap-1">
              <Button
                disabled={locked || hiddenCount === 0}
                onClick={() =>
                  void change((current) =>
                    shown(
                      current,
                      models.map((model) => model.id),
                      true,
                    ),
                  )
                }
              >
                Show all
              </Button>
              <Button
                disabled={locked || hiddenCount === models.length}
                onClick={() =>
                  void change((current) =>
                    shown(
                      current,
                      models.map((model) => model.id),
                      false,
                    ),
                  )
                }
              >
                Hide all
              </Button>
            </span>
          </>
        )}
      </div>
      {!runs ? (
        <p className="text-small text-muted">
          {agent.state === "signed-out"
            ? `Sign in to ${agent.name} to list and use its models.`
            : `${agent.name} lists its models once it can run.`}
        </p>
      ) : list.status === "loading" ? (
        <p role="status" className="text-small text-muted">
          Loading models…
        </p>
      ) : list.status === "failed" ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-small">
          This agent did not list its models.
          <Button onClick={reload}>Check again</Button>
        </p>
      ) : null}
      {refused && (
        <p role="alert" className="text-small text-error">
          {refused}
        </p>
      )}
      {models.length > openAllLimit && (
        <Input
          type="search"
          aria-label={`Filter the models of ${agent.name}`}
          placeholder="Filter models…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      {query && filtered.length === 0 && <p className="text-small text-muted">No model matches.</p>}
      {groups(filtered).map(([group, rows]) => (
        <div key={group ?? ""} role="group" aria-label={group ?? "Models"}>
          {group && <h5 className="px-1 pt-1 text-meta text-muted">{group}</h5>}
          <ul className="flex flex-col">
            {rows.map((model) =>
              row(
                model,
                models.filter((other) => groupOf(other) === group),
              ),
            )}
          </ul>
        </div>
      ))}
      <AddModel
        agent={agent}
        models={models}
        locked={locked}
        add={(id, name) => {
          const result = added(preference ?? {}, listed ? list.models : [], id, name);
          if ("error" in result) return result.error;
          void changeThenList(() => result.preference);
          return null;
        }}
      />
      <StartWith
        agent={agent}
        models={usable ? models : []}
        preference={preference}
        locked={locked || !usable}
        change={change}
      />
    </section>
  );
}

function AddModel({
  agent,
  models,
  locked,
  add,
}: {
  agent: Agent;
  models: readonly Model[];
  locked: boolean;
  add: (id: string, name: string) => string | null;
}) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    const problem = add(id, name);
    setError(problem);
    if (problem === null) {
      setId("");
      setName("");
    }
  }
  return (
    <form className="flex flex-col gap-1 pt-1" onSubmit={submit} aria-label="Add a model">
      <span className="text-small font-medium">Add a model</span>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          mono
          className="flex-1 basis-40"
          aria-label={`Model id for ${agent.name}`}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          placeholder="Model id"
          value={id}
          disabled={locked}
          onChange={(event) => {
            setId(event.target.value);
            setError(null);
          }}
        />
        <Input
          className="flex-1 basis-40"
          aria-label="Display name, optional"
          placeholder="Display name (optional)"
          value={name}
          disabled={locked}
          onChange={(event) => setName(event.target.value)}
        />
        <Button type="submit" disabled={locked || !id.trim()}>
          Add
        </Button>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-small text-error">
          {error}
        </p>
      )}
      {models.length === 0 && !error && (
        <p className="text-small text-muted">
          A model you add here shows in the picker and can start sessions.
        </p>
      )}
    </form>
  );
}

const agentsDefault = "";

function StartWith({
  agent,
  models,
  preference,
  locked,
  change,
}: {
  agent: Agent;
  models: readonly Model[];
  preference: AgentPreference | undefined;
  locked: boolean;
  change: (edit: (preference: AgentPreference) => AgentPreference) => Promise<boolean>;
}) {
  const nameId = useId();
  const value = preference?.startWith ?? agentsDefault;
  const items = [
    { value: agentsDefault, label: "The agent's default" },
    ...(value !== agentsDefault && !models.some((model) => model.id === value)
      ? [{ value, label: value, disabled: true }]
      : []),
    ...models.map((model) => ({
      value: model.id,
      label: model.name,
      ...(model.provider && { note: model.provider }),
    })),
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <div className="min-w-0 flex-1 basis-48">
        <span id={nameId} className="text-small font-medium">
          Model to start with
        </span>
        <p className="text-small text-muted">
          What the picker chooses when you switch to {agent.name}.
        </p>
      </div>
      <div className="w-64 max-w-full">
        <Select
          aria-labelledby={nameId}
          items={items}
          value={value}
          disabled={locked}
          onValueChange={(next) =>
            void change((current) => ({
              ...current,
              startWith: next === agentsDefault ? undefined : next,
            }))
          }
        />
      </div>
    </div>
  );
}
