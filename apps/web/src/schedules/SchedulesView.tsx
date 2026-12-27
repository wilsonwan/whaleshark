import { ChevronDown, Plus, Sparkles } from "lucide-react";
import { savedSettings, type ScheduleRun } from "@whaleshark/protocol";
import { WebhooksView } from "../webhooks";
import { Suspense, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { getHistory, goBack, replaceView, showView, type View } from "../history/history";
import { MachineRecovery, PageMachine } from "../machines/MachineChoice";
import { useMachineName } from "../machines/name";
import { useListAgentsWhenShown } from "../new-session/agents";
import { askForAutomation } from "../new-session";
import { useSavedSetting } from "../saved-settings";
import { useConnection, useSource } from "../sessions";
import { asksFirst } from "../settings/confirmations";
import { PageHeader, useHeaderLayout } from "../shell/PageHeader";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { columnFocus, ListDetail, useListBeside } from "../ui/ListDetail";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";
import { Actions, type Action } from "./Actions";
import type { Draft } from "./Editor";
import { Automation } from "./Item";
import { AutomationList } from "./List";
import {
  oldScriptAdvice,
  ScheduleError,
  updateAdvice,
  type Detail,
  type Row,
  type Schedules,
} from "./source";
import { TemplateGrid, TemplateItems } from "./Templates";
import { TooOld } from "../connection";

type AutomationsView = Extract<View, { kind: "schedules" }>;

/** The automation opened last on each computer. */
const lastOpened = new Map<string, string>();

const { initial, min } = savedSettings["automations.width"];
const widths = { default: initial, min };

/** A copy starts off, and nothing of it is saved until the form is. */
function copyOf({ name, prompt, trigger, target, check }: Detail): Draft {
  return {
    name: Array.from(name).slice(0, 53).join("") + " (copy)",
    prompt,
    time: trigger.time,
    target: target.kind,
    worktree: target.kind === "new" && !!target.worktree,
    from: target,
    ...(check && { script: check.script }),
  };
}

function failure(problem: unknown) {
  return problem instanceof ScheduleError && problem.code === "busy"
    ? "Cannot start another run yet. " + problem.message
    : problem instanceof Error
      ? problem.message
      : "Could not change the automation.";
}

/** Shows the list an automation was opened from, as it was when it is the view before. */
function showList({ machine }: AutomationsView) {
  const { views, index } = getHistory();
  const previous = views[index - 1];
  if (previous?.kind === "schedules" && !previous.id && previous.machine === machine) goBack();
  else showView({ kind: "schedules", machine });
}

function Header({ kind = "schedules" }: { kind?: "schedules" | "webhooks" }) {
  return (
    <>
      <PageHeader belongsTo={<PageMachine onChoose={(machine) => showView({ kind, machine })} />} />
      <div className="flex flex-col gap-2 px-4 empty:hidden">
        <MachineRecovery />
      </div>
    </>
  );
}

/** Lies in the header above the page, or as one button beside the search where the list is alone. */
function Creators({
  disabled,
  ask,
  start,
}: {
  disabled: boolean;
  ask: () => void;
  start: (draft: Draft | undefined, trigger: HTMLElement | null) => void;
}) {
  const creator = useRef<HTMLButtonElement>(null);
  const inHeader = useListBeside();
  const menu = (
    <Menu
      align="end"
      wide
      trigger={
        inHeader ? (
          <Button ref={creator} disabled={disabled}>
            <span className="flex items-center gap-2">
              New automation
              <ChevronDown aria-hidden className="size-3.5" />
            </span>
          </Button>
        ) : (
          <IconButton ref={creator} label="New automation" icon={<Plus />} disabled={disabled} />
        )
      }
    >
      {!inHeader && (
        <MenuItem icon={<Sparkles />} onClick={ask}>
          Create with agent
        </MenuItem>
      )}
      <MenuItem icon={<Plus />} onClick={() => start(undefined, creator.current)}>
        Blank automation
      </MenuItem>
      <MenuSeparator />
      <TemplateItems choose={(draft) => start(draft, creator.current)} />
    </Menu>
  );
  if (!inHeader) return menu;
  return (
    <PageHeader>
      {menu}
      <Button variant="primary" icon={<Sparkles />} disabled={disabled} onClick={ask}>
        Create with agent
      </Button>
    </PageHeader>
  );
}

function Empty({
  machine,
  disabled,
  start,
  ask,
}: {
  machine: string;
  disabled: boolean;
  start: (draft?: Draft) => void;
  ask: () => void;
}) {
  useHeaderLayout("empty-automations");
  return (
    <div className="mx-auto flex w-full max-w-280 flex-col gap-4 overflow-y-auto p-4">
      <div className="flex flex-col gap-1">
        <h2 className="text-heading font-semibold">No automations on {machine} yet</h2>
        <p className="text-muted">
          An automation sends a prompt to an agent at the times you choose, and keeps a history of
          each run.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={<Sparkles />} disabled={disabled} onClick={ask}>
          Create with agent
        </Button>
        <Button disabled={disabled} onClick={() => start()}>
          Blank automation
        </Button>
      </div>
      <h3 className="font-medium">Start from a template</h3>
      <TemplateGrid choose={start} />
    </div>
  );
}

function Automations({ store, view }: { store: Schedules; view: AutomationsView }) {
  const { machine, id } = view;
  const status = useConnection();
  const source = useSource();
  const name = useMachineName(machine) ?? machine;
  const { rows, old, pending, starting, notice, connection, generation } = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  useListAgentsWhenShown(source, "schedules");
  const [width, setWidth] = useSavedSetting("automations.width");
  const [dragged, setDragged] = useState<number>();
  const [manual, show] = useState<{ run: ScheduleRun; generation: number }>();
  const [action, change] = useState<Action>();
  const [error, report] = useState("");
  const [created, setCreated] = useState<string>();
  useLayoutEffect(() => {
    if (created !== undefined && rows.has(created)) setCreated(undefined);
  }, [created, rows]);
  const opener = useRef<HTMLElement | null>(null);
  const page = useRef<HTMLDivElement>(null);
  const shownId = useRef(id);
  shownId.current = id;
  function open(value: Action, trigger?: HTMLElement | null) {
    opener.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    change(value);
  }
  const askAgent = () => askForAutomation(machine);
  const nameOf = (row: Row) => store.known(row.id)?.name ?? "this automation";
  const [listed, setListed] = useState<readonly string[]>([]);
  const [beside, setBeside] = useState<string>();
  useLayoutEffect(() => {
    if (id !== undefined) lastOpened.set(machine, id);
    setBeside(id);
  }, [machine, id]);
  const lastId = lastOpened.get(machine);
  const previewed =
    id === undefined
      ? ([beside, lastId].find((each) => each !== undefined && listed.includes(each)) ?? listed[0])
      : undefined;
  const preview = previewed === undefined ? undefined : rows.get(previewed);
  const list: AutomationsView = { kind: "schedules", machine };
  const choose = (next: string) => {
    if (next !== shownId.current) showView({ ...list, id: next });
  };
  function removed(gone: string) {
    if (shownId.current === gone) replaceView(list);
  }
  async function remove(row: Row, trigger?: HTMLElement | null) {
    if (asksFirst("deleteAutomation"))
      return open({ kind: "delete", row, name: nameOf(row) }, trigger);
    report("");
    try {
      await store.write(row, "schedules.delete", { id: row.id });
      removed(row.id);
    } catch (problem) {
      report(problem instanceof Error ? problem.message : "Could not delete the automation.");
    }
  }
  async function perform(row: Row, enabled?: boolean) {
    const from = shownId.current;
    report("");
    try {
      if (enabled !== undefined)
        await store.write(row, "schedules.update", { id: row.id, enabled });
      else {
        const { run } = await store.write(row, "schedules.runNow", { id: row.id });
        if (run.schedule !== row.id || !store.snapshot().rows.has(row.id)) return;
        show({ run, generation });
        if (from === shownId.current && page.current?.isConnected) choose(row.id);
      }
    } catch (problem) {
      const waits =
        problem instanceof ScheduleError &&
        problem.code === "not_allowed" &&
        store.known(row.id)?.waiting;
      report(waits ? oldScriptAdvice : failure(problem));
    }
  }
  function duplicate(row: Row, trigger?: HTMLElement | null) {
    const value = store.known(row.id);
    if (value) open({ kind: "new", draft: copyOf(value) }, trigger);
  }
  const focus = () =>
    opener.current?.isConnected
      ? opener.current
      : ((page.current && columnFocus(page.current)) ?? null);
  const offline = status.source === "server" && !status.live;
  const unavailable = old || offline || connection === undefined;
  const creating = pending.has("") || rows.size >= 100;
  const current = id === undefined ? undefined : rows.get(id);
  const busy = (row: string) => pending.has(row) || !!action;
  const start = (draft?: Draft, trigger?: HTMLElement | null) =>
    open(draft ? { kind: "new", draft } : { kind: "new" }, trigger);
  const outdated = old || (offline && status.tooOld);
  const failed = offline && status.syncFailed;
  const itemOf = (row: Row) => (
    <Automation
      key={row.id}
      store={store}
      row={row}
      machine={machine}
      offline={unavailable}
      busy={busy(row.id)}
      starting={starting.has(row.id)}
      manual={
        manual?.generation === generation && manual.run.schedule === row.id ? manual.run : undefined
      }
      actions={{
        back: () => showList(view),
        toggle: (row, enabled) => void perform(row, enabled),
        run: (row) => void perform(row),
        edit: (row) => open({ kind: "edit", row, name: nameOf(row) }),
        duplicate,
        remove: (row, trigger) => void remove(row, trigger),
      }}
    />
  );
  return (
    <>
      <Header />
      {outdated ? (
        <TooOld className="px-4 py-2">{updateAdvice}</TooOld>
      ) : failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-4 py-2">
          Could not load automations.
          <Button onClick={() => source.retryConnection()}>Retry</Button>
        </div>
      ) : unavailable ? (
        <p role="status" className="px-4 py-2 text-muted">
          {rows.size > 0
            ? "Showing the last list read."
            : offline && status.state.state === "connected"
              ? "Loading automations…"
              : "Disconnected."}{" "}
          {notice}
        </p>
      ) : (
        (notice || error) && (
          <p role="alert" className="px-4 py-2">
            <Revealed text={notice || error} controls />
          </p>
        )
      )}
      {!outdated && !failed && (rows.size > 0 || id !== undefined) ? (
        <div ref={page} className="flex min-h-0 flex-1 flex-col">
          <ListDetail
            name="automation list"
            place={view}
            width={dragged ?? width}
            widths={widths}
            onWidthChange={(next, done) => {
              setDragged(done ? undefined : next);
              if (done) setWidth(next);
            }}
            onClose={() => showList(view)}
            empty="Choose an automation to see it here"
            preview={() => preview && itemOf(preview)}
            list={
              <AutomationList
                store={store}
                create={
                  !unavailable && <Creators disabled={creating} ask={askAgent} start={start} />
                }
                rows={[...rows.values()]}
                chosen={id}
                previewed={previewed}
                onListed={setListed}
                offline={unavailable}
                busy={busy}
                starting={starting}
                actions={{
                  open: choose,
                  run: (row) => void perform(row),
                  duplicate,
                  remove: (row) => void remove(row),
                }}
              />
            }
            detail={
              id === undefined ? undefined : current ? (
                itemOf(current)
              ) : (
                <div className="flex flex-col items-start gap-3 p-4">
                  <h2 data-focus="" tabIndex={-1} className="text-title font-semibold">
                    {id === created ? "Loading automation…" : "This automation was deleted"}
                  </h2>
                  {id !== created && <Button onClick={() => showList(view)}>Show list</Button>}
                </div>
              )
            }
          />
        </div>
      ) : (
        !unavailable && <Empty machine={name} disabled={creating} start={start} ask={askAgent} />
      )}
      {action && (!unavailable || action.kind === "edit" || action.kind === "new") && (
        <Actions
          unavailable={unavailable}
          store={store}
          action={action}
          close={() => change((now) => (now === action ? undefined : now))}
          created={(next) => {
            setCreated(next);
            choose(next);
          }}
          deleted={removed}
          focus={focus}
        />
      )}
    </>
  );
}

export function SchedulesView({
  view,
}: {
  view: AutomationsView | Extract<View, { kind: "webhooks" }>;
}) {
  const source = useSource();
  if (view.kind === "webhooks")
    return (
      <>
        <Header kind="webhooks" />
        <Suspense fallback={null}>
          <WebhooksView view={view} />
        </Suspense>
      </>
    );
  return (
    <section aria-label="Automations" className="flex min-h-0 flex-1 flex-col wrap-anywhere">
      <Button
        variant="quiet"
        size="small"
        className="mx-2 mb-1 self-start text-muted"
        onClick={() => showView({ kind: "webhooks", machine: view.machine })}
      >
        Start a session when something happens elsewhere
      </Button>
      {source.schedules ? (
        <Automations store={source.schedules} view={view} />
      ) : (
        <>
          <Header />
          <p className="px-4 py-2">Disconnected.</p>
        </>
      )}
    </section>
  );
}
