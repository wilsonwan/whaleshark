import { maxOnlyModels, maxPreferredModels } from "@whaleshark/protocol";
import type { SettingsTarget } from "../settings";
import { Search } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { canRun, isFavorite, useModelFavorites, useModelList } from "../new-session";
import { agentRunning, useSource, useSourceState, type Agent, type Model } from "../sessions";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { AnchoredMenu, MenuItem } from "../ui/Menu";
import { Select } from "../ui/SearchSelect";
import { SegmentedControl } from "../ui/SegmentedControl";
import { AddModel, useModelDraft } from "./AddModel";
import { ModelRow, modelMark, type ModelAction } from "./ModelRow";
import {
  hide,
  hiding,
  hidingText,
  inGroups,
  matching,
  searchable,
  show,
  type ModelGroup,
} from "./model-view";
import {
  added,
  groupOf,
  limitedTo,
  orderedModels,
  placed,
  removed,
  renamed,
  visibility,
  type AgentSetup,
} from "./preferences";
import { StartWith } from "./StartWith";

type Edit = (setup: AgentSetup) => AgentSetup;
type Tab = "all" | "shown" | "starred";

function visibilityKey({ hidden, only }: AgentSetup) {
  return JSON.stringify([hidden ?? [], only]);
}

const everyProvider = "";
const noModels: readonly Model[] = [];

/** With fewer models than this, all are seen at a glance and there is nothing to search. */
const searchFrom = 6;
/** With more models than this, a provider shows its first few until the rest is asked for. */
const foldFrom = 50;
const foldedRows = 10;

function addedOnly(setup: AgentSetup): Model[] {
  return (setup.added ?? []).map((model) => ({
    id: model.id,
    name: model.name ?? model.id,
    description: null,
    isDefault: false,
    added: true,
    levels: [],
  }));
}

/** The models that new sessions and running ones use, each with the reason in words. */
function useModelsInUse(agent: Agent, models: readonly Model[], setup: AgentSetup) {
  const state = useSourceState();
  const start = state?.settings?.newSessionAgent;
  const sessions = state?.sessions;
  const startWith = setup.startWith;
  return useMemo(() => {
    const standard = models.find((model) => model.isDefault)?.id;
    const reasons = new Map<string, string>();
    for (const session of sessions ?? []) {
      const model = session.model ?? standard;
      if (session.agent === agent.id && model && agentRunning(session))
        reasons.set(model, "a running session uses it");
    }
    const first = (start?.agent === agent.id ? start.model : startWith) ?? standard;
    if (first) reasons.set(first, "new sessions start with it");
    return reasons;
  }, [agent.id, models, sessions, start, startWith]);
}

interface Props {
  computers?: SettingsTarget[];
  agent: Agent;
  setup: AgentSetup;
  locked: boolean;
  change: (edit: Edit) => Promise<boolean>;
}

export function AgentModels(props: Props) {
  const source = useSource();
  const draft = useModelDraft();
  return <ComputerModels key={source.machineId} {...props} draft={draft} />;
}

function ComputerModels({
  agent,
  setup,
  locked,
  change,
  computers,
  draft,
}: Props & { draft: ReturnType<typeof useModelDraft> }) {
  const source = useSource();
  const runs = canRun(agent);
  const { list, reload } = useModelList(source, agent.id, runs, "recent");
  const { favorites, toggleFavorite, refused } = useModelFavorites(source);
  const retryAdd = useRef<string | null>(null);
  const [starError, setStarError] = useState<string>();
  async function star(item: Parameters<typeof toggleFavorite>[0]) {
    const was = isFavorite(favorites, item);
    setStarError(undefined);
    await Promise.all(
      (computers ?? [])
        .map(async (c) => {
          const remote = c.source.favorites;
          const models = remote?.models();
          if (c.source === source || !remote || !models || was !== isFavorite(models, item)) return;
          const message = await remote.toggle(item);
          if (message) setStarError(c.name + ": " + message);
        })
        .concat(toggleFavorite(item)),
    );
  }
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState(everyProvider);
  const [tab, setTab] = useState<{ value: Tab; ids: ReadonlySet<string> }>({
    value: "all",
    ids: new Set(),
  });
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [dragged, setDragged] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ model: Model; button: HTMLElement } | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: Edit; expected?: string } | null>(
    null,
  );
  const [focus, setFocus] = useState<string | null>(null);
  const groupsRef = useRef<HTMLDivElement>(null);
  const headingId = useId();

  const listed = list.status === "listed";
  const usable = runs && listed;
  const answered = listed ? list.models : noModels;
  const models = useMemo(
    () => orderedModels(listed ? answered : addedOnly(setup), setup.order),
    [listed, answered, setup],
  );
  const entries = useMemo(() => searchable(models), [models]);
  const visibleInPicker = useMemo(() => visibility(setup), [setup]);
  const all = listed ? answered : null;
  const starred = useMemo(
    () => new Set(favorites.filter((row) => row.agent === agent.id).map((row) => row.model)),
    [favorites, agent.id],
  );
  const inUse = useModelsInUse(agent, models, setup);
  const providers = [...new Set(entries.flatMap(({ group }) => group ?? []))];
  const searches = models.length >= searchFrom;
  const chosenProvider = searches && providers.includes(provider) ? provider : undefined;
  const found = matching(entries, searches ? query : "", chosenProvider);
  const inTab = (id: string, value: Tab) =>
    value === "all" || (value === "shown" ? visibleInPicker(id) : starred.has(id));
  const visible = searches
    ? found.filter(({ model }) => tab.ids.has(model.id) || inTab(model.id, tab.value))
    : found;
  const groups = inGroups(visible);
  const sizes = new Map(inGroups(entries).map((group) => [group.title, group.models.length]));
  const long = models.length > foldFrom;
  const [folds, setFolds] = useState<boolean>();
  if (listed && folds === undefined) setFolds(long);

  useEffect(() => {
    if (focus === null) return;
    setFocus(null);
    groupsRef.current
      ?.querySelector<HTMLElement>(`[${modelMark}="${CSS.escape(focus)}"] button`)
      ?.focus();
  }, [focus]);

  async function edit(next: Edit) {
    setNotice(null);
    return change(next);
  }
  async function editThenList(next: Edit) {
    const saved = await edit(next);
    if (saved) reload();
    return saved;
  }
  async function rename(id: string, name: string) {
    if (await editThenList((current) => renamed(current, id, name)))
      setRenaming((editing) => (editing === id ? null : editing));
  }
  function place(id: string, to: number) {
    const next = placed(setup, models, id, to);
    if (next) void edit((current) => placed(current, models, id, to) ?? current);
    else
      setNotice({
        text: `It did not move. An agent keeps the places of ${maxPreferredModels} models.`,
      });
  }
  function act(model: Model, action: ModelAction) {
    switch (action.kind) {
      case "star":
        return void star({
          agent: agent.id,
          model: model.id,
          name: model.name,
          ...(model.provider && { provider: model.provider }),
        });
      case "show":
        return void turn(model, action.show);
      case "menu":
        return setMenu({ model, button: action.button });
      case "rename":
        return void rename(model.id, action.name);
      case "stop-renaming":
        return setRenaming(null);
    }
  }
  const latest = useRef(act);
  useLayoutEffect(() => {
    latest.current = act;
  });
  const stableAct = useCallback(
    (model: Model, action: ModelAction) => latest.current(model, action),
    [],
  );

  function undo(before: ReadonlyMap<string, AgentSetup>, after: AgentSetup, reverse: Edit): Edit {
    return (current) => {
      const was = before.get(visibilityKey(current));
      if (was)
        return {
          ...current,
          hidden: was.hidden,
          ...(current.only !== undefined && { only: was.only ?? null }),
        };
      const next = reverse(current);
      if (
        !all ||
        Boolean(setup.only) === Boolean(after.only) ||
        Boolean(setup.only) === Boolean(next.only)
      )
        return next;
      const visible = visibility(next);
      const ids = all.map(({ id }) => id);
      if (setup.only) return limitedTo(next, ids.filter(visible)) ?? next;
      const hidden = new Set(next.hidden);
      for (const id of ids) if (!visible(id)) hidden.add(id);
      return hidden.size <= maxPreferredModels
        ? { ...next, only: null, hidden: [...hidden] }
        : next;
    };
  }
  async function bulk(change: Edit, reverse: Edit, text: string) {
    const after = change(setup);
    const before = new Map([[visibilityKey(after), setup]]);
    const saved = await edit((current) => {
      const next = change(current);
      const key = visibilityKey(next);
      if (!before.has(key)) before.set(key, current);
      return next;
    });
    if (saved)
      setNotice({ text, undo: undo(before, after, reverse), expected: visibilityKey(after) });
  }
  async function turn(model: Model, on: boolean) {
    const change: Edit = (current) => (on ? show : hide)(current, all, [model.id]);
    if (visibility(change(setup))(model.id) === on) {
      await edit(change);
      return;
    }
    setNotice({
      text: on
        ? `${model.name} stays hidden, because an agent can have a list of ${maxOnlyModels} models.`
        : `${model.name} stays, because an agent can have ${maxPreferredModels} hidden models.`,
    });
  }
  async function showAll(group: ModelGroup) {
    const ids = group.models.map((model) => model.id).filter((id) => !visibleInPicker(id));
    const change: Edit = (current) => show(current, all, ids, true);
    const shown = ids.filter(visibility(change(setup)));
    const over = ids.length - shown.length;
    const text =
      over === 0
        ? `${ids.length} shown.`
        : `${ids.length - over} shown. ${over} more stay hidden, because an agent can have a list of ${maxOnlyModels} models.`;
    await bulk(change, (current) => hide(current, all, shown), text);
  }
  async function hideAll(group: ModelGroup) {
    const result = hiding(setup, all, group.models, inUse);
    const text = hidingText(result, inUse);
    if (result.hidden.length === 0) return setNotice({ text });
    await bulk(
      (current) => hide(current, all, result.hidden, inUse),
      (current) => show(current, all, result.hidden),
      text,
    );
  }

  const modelAt = (event: DragEvent) => {
    const row = (event.target as Element).closest(`[${modelMark}]`);
    const id = row?.getAttribute(modelMark);
    return models.find((model) => model.id === id);
  };
  const dropOn = (event: DragEvent) => {
    const from = models.find((model) => model.id === dragged);
    const over = modelAt(event);
    return from && over && groupOf(from) === groupOf(over) ? over : undefined;
  };
  const placeOf = (model: Model) =>
    models.filter((other) => groupOf(other) === groupOf(model)).indexOf(model);

  const menuPlace = menu ? placeOf(menu.model) : 0;
  const menuLast = menu ? (sizes.get(groupOf(menu.model)) ?? 1) - 1 : 0;
  const unseen = models.filter((model) => inUse.has(model.id) && !visibleInPicker(model.id));
  const problem = usable ? null : runs ? "Not listed now" : "Sign in to use";

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div>
        <h4 id={headingId} className="text-ui font-semibold">
          Models
        </h4>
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
        ) : (
          <p className="text-small text-muted">
            The model picker lists those switched on. A star puts one in its favorites. New ones
            start switched {setup.only ? "off" : "on"}.
            {list.outdated && " They could not be read again, so newer ones may be missing."}
          </p>
        )}
      </div>
      {unseen.map((model) => (
        <p key={model.id} className="text-small">
          {model.name} is switched off, but {inUse.get(model.id)}.
        </p>
      ))}
      {searches && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
            />
            <Input
              type="search"
              className="pl-8.5"
              aria-label={`Search the models of ${agent.name}`}
              placeholder="Search models"
              value={query}
              onKeyDown={(event) => {
                if (
                  event.key === "Escape" &&
                  query &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {providers.length > 1 && (
            <div className="w-44 max-w-full">
              <Select
                aria-label="Provider"
                value={chosenProvider ?? everyProvider}
                items={[
                  { value: everyProvider, label: "All providers" },
                  ...providers.map((name) => ({ value: name, label: name })),
                ]}
                onValueChange={setProvider}
              />
            </div>
          )}
          <SegmentedControl<Tab>
            aria-label="Which models"
            value={tab.value}
            options={[
              { value: "all", label: "All" },
              { value: "shown", label: "Shown" },
              { value: "starred", label: "Starred" },
            ]}
            onValueChange={(value) =>
              setTab({
                value,
                ids: new Set(
                  models.filter((model) => inTab(model.id, value)).map((model) => model.id),
                ),
              })
            }
          />
        </div>
      )}
      {starError && <p role="alert">{starError}</p>}
      {refused && (
        <p role="alert" className="text-small text-error">
          {refused}
        </p>
      )}
      <div role="status" className="sticky -top-2 z-10 -mt-2 bg-sheet pt-2 empty:pt-0">
        {notice && (!notice.undo || notice.expected === visibilityKey(setup)) && (
          <div className="flex items-center gap-3 rounded-card bg-fill px-3.5 py-1.5 text-small">
            <p className="min-w-0 flex-1 wrap-anywhere">{notice.text}</p>
            {notice.undo && (
              <Button disabled={locked} onClick={() => void edit(notice.undo!)}>
                Undo
              </Button>
            )}
          </div>
        )}
      </div>
      {models.length > 0 && visible.length === 0 && (
        <p className="py-2 text-small text-muted">
          {found.length === 0
            ? "No model matches."
            : tab.value === "starred"
              ? "No starred model here."
              : "No shown model here."}
        </p>
      )}
      <div
        ref={groupsRef}
        className="flex flex-col gap-3"
        onDragStart={(event) => {
          const model = modelAt(event);
          if (!model || locked) return;
          event.dataTransfer.effectAllowed = "move";
          setDragged(model.id);
        }}
        onDragEnd={() => setDragged(null)}
        onDragOver={(event) => {
          if (dropOn(event)) event.preventDefault();
        }}
        onDrop={(event) => {
          event.preventDefault();
          const over = dropOn(event);
          if (dragged && over && over.id !== dragged) place(dragged, placeOf(over));
          setDragged(null);
        }}
      >
        {groups.map((group) => {
          const { title } = group;
          const name = title ?? "Models";
          const on = group.models.filter((model) => visibleInPicker(model.id)).length;
          const allOn = on === group.models.length;
          const folded = folds && !unfolded.has(name) && group.models.length > foldedRows;
          const rows = folded ? group.models.slice(0, foldedRows) : group.models;
          const rest = group.models.length - rows.length;
          return (
            <div key={name} role="group" aria-label={name}>
              <div className="flex min-h-8 items-center gap-2 text-small">
                {title && <h5 className="min-w-0 truncate font-medium">{title}</h5>}
                <span className="shrink-0 text-muted">
                  {allOn
                    ? `${on} ${on === 1 ? "model" : "models"}`
                    : `${on} of ${group.models.length} shown`}
                </span>
                <button
                  type="button"
                  className="-mr-2 ml-auto shrink-0 rounded-row px-2 py-1 font-medium text-accent hover:bg-hover disabled:opacity-50"
                  disabled={locked}
                  aria-label={`${allOn ? "Hide" : "Show"} all, ${name}`}
                  onClick={() => void (allOn ? hideAll(group) : showAll(group))}
                >
                  {allOn ? "Hide all" : "Show all"}
                </button>
              </div>
              <ul className="-mx-3.5 flex flex-col">
                {rows.map((model) => (
                  <ModelRow
                    key={model.id}
                    model={model}
                    shown={visibleInPicker(model.id)}
                    starred={starred.has(model.id)}
                    locked={locked}
                    movable={!locked && sizes.get(title)! > 1}
                    dragged={dragged === model.id}
                    renaming={renaming === model.id}
                    problem={problem}
                    menuOpen={menu?.model.id === model.id}
                    act={stableAct}
                  />
                ))}
              </ul>
              {rest > 0 && (
                <Button
                  onClick={() => {
                    setUnfolded(new Set([...unfolded, name]));
                    setFocus(group.models[foldedRows]!.id);
                  }}
                >
                  {rest} more from {name}
                </Button>
              )}
            </div>
          );
        })}
      </div>
      <AnchoredMenu
        open={menu !== null}
        onClose={() => setMenu(null)}
        anchor={menu?.button ?? null}
        finalFocus={() => (renaming === null && menu?.button.isConnected ? menu.button : false)}
      >
        {menu && (
          <>
            <MenuItem disabled={menuPlace === 0} onClick={() => place(menu.model.id, 0)}>
              Move to the top
            </MenuItem>
            <MenuItem
              disabled={menuPlace === 0}
              onClick={() => place(menu.model.id, menuPlace - 1)}
            >
              Move up
            </MenuItem>
            <MenuItem
              disabled={menuPlace === menuLast}
              onClick={() => place(menu.model.id, menuPlace + 1)}
            >
              Move down
            </MenuItem>
            {menu.model.added && (
              <MenuItem onClick={() => setRenaming(menu.model.id)}>Rename</MenuItem>
            )}
            {setup.added?.some((entry) => entry.id === menu.model.id) && (
              <MenuItem
                onClick={() => void editThenList((current) => removed(current, menu.model.id))}
              >
                Remove
              </MenuItem>
            )}
          </>
        )}
      </AnchoredMenu>
      <AddModel
        draft={draft}
        agent={agent}
        models={models}
        locked={locked}
        add={(id, name) => {
          const retry = computers && retryAdd.current === id.trim();
          const result = added(setup, answered, id, name);
          if ("error" in result && !retry) return result.error;
          return editThenList((current) => {
            if (retry && current.added?.some((entry) => entry.id === id.trim()))
              return renamed(current, id.trim(), name);
            const next = added(current, answered, id, name);
            return "error" in next ? current : next.preference;
          }).then((saved) => {
            retryAdd.current = saved ? null : id.trim();
            return saved;
          });
        }}
      />
      <div className="-mx-3.5">
        <StartWith
          agent={agent}
          models={usable ? models : []}
          setup={setup}
          locked={locked || !usable}
          change={change}
        />
      </div>
    </section>
  );
}
