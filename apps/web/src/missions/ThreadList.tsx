import { ChevronRight, Search } from "lucide-react";
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  forwarding,
  isFocusUnmoved,
  openThread,
  sinceText,
  useMinuteClock,
  useWantedThreadFocus,
  wantThreadFocus,
} from "../sessions";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { AnchoredMenu } from "../ui/Menu";
import { takeBack } from "./take-out";
import { keepTicks, rename, toggleTick } from "./thread-acts";
import {
  canName,
  canTick,
  isArchivedProject,
  isAway,
  type ThreadDesk,
  useOnDesk,
  useOnStore,
} from "./thread-desk";
import { type GroupKey, groupNames, listOfThreads } from "./thread-groups";
import { type RowControl, threadAt } from "./thread-row";
import { useThreadFolds, useThreadView } from "./thread-view";
import { ThreadItems } from "./ThreadItems";
import { type RowHandlers, ThreadRow } from "./ThreadRow";
import { ThreadViewMenu } from "./ThreadViewMenu";
import type { Thread } from "./threads";

interface OpenMenu {
  id: string;
  /** What gets the focus back. */
  control: RowControl;
  /** Where the pointer is. Without it the menu stands at the control. */
  point?: { x: number; y: number };
}

const headingLook =
  "-mx-2 flex min-h-7 items-center gap-1.5 rounded-row px-2 text-left text-small text-muted transition-colors not-disabled:hover:bg-hover focus-visible:bg-hover";

const keyOf = ({ key, ctrlKey, metaKey, altKey, shiftKey }: KeyboardEvent) =>
  ctrlKey || metaKey || altKey || shiftKey ? undefined : key;

/** The threads of a project in their groups, with a field to find one and the menu of the view. */
export function ThreadList({
  desk,
  threads,
  onOpen,
}: {
  desk: ThreadDesk;
  threads: readonly Thread[];
  /** Opens the session of a thread, by its id on the computer of the project. */
  onOpen: (session: string) => void;
}) {
  const now = useMinuteClock();
  const { view, change } = useThreadView();
  const { toggle, toggleWhole, ...folds } = useThreadFolds(desk.project);
  const state = useOnDesk(desk, (now) => now)!;
  const { query, ticked, renaming, isResolving } = state;
  const searched = useDeferredValue(query);
  const isSearching = searched.trim() !== "";
  const { groups, rows } = listOfThreads(threads, { query: searched, view, ...folds }, now);
  const order = rows.map(({ id }) => id);
  const isTicking = ticked.size > 0 || isResolving;
  const isOff = useOnStore(desk, isAway) ?? true;
  const isTickOff = isResolving || isOff;

  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState<string>();
  const [menu, setMenu] = useState<OpenMenu>();
  /** What gets the focus when the menu closes. Undefined while an entry puts it somewhere. */
  const opener = useRef<OpenMenu>(undefined);
  const tabStop = current !== undefined && order.includes(current) ? current : order[0];
  const focused = useRef<string>(undefined);
  const find = (id: string | undefined, control: RowControl = "row") => {
    const row =
      id === undefined
        ? undefined
        : list.current?.querySelector<HTMLElement>(`[data-thread-row="${CSS.escape(id)}"]`);
    const own = row?.querySelector<HTMLElement>("[data-thread]");
    return (
      (control !== "row" && row?.querySelector<HTMLElement>(`[data-control="${control}"]`)) || own
    );
  };

  /** What stands for a thread: its row, or one of `next` and then the heading of its group. */
  const nearestTo = (id: string, next?: readonly string[]) => {
    const group = groups.find((one) => one.threads.some((thread) => thread.id === id));
    const heading =
      group && list.current?.querySelector<HTMLElement>(`[data-group="${group.key}"]`);
    const row = next ? find(next.find((other) => order.includes(other))) : find(id);
    return row ?? heading ?? (next && find(id)) ?? field.current;
  };

  const wanted = useWantedThreadFocus();
  useLayoutEffect(() => {
    if (wanted?.on !== "list" || wanted.project !== desk.project) return;
    const nearest = isFocusUnmoved(wanted) ? nearestTo(wanted.thread, wanted.next) : null;
    wantThreadFocus(null);
    if (!nearest) return;
    nearest.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === nearest) nearest.scrollIntoView?.({ block: "nearest" });
    });
  });

  useLayoutEffect(() => {
    const id = focused.current;
    if (id === undefined || threadAt(document.activeElement)?.id === id) return;
    focused.current = undefined;
    if (document.activeElement !== document.body) return;
    nearestTo(id, desk.leaving.get(id))?.focus();
    desk.leaving.delete(id);
  });

  const tickable = new Set(rows.filter((row) => canTick(desk, row)).map(({ id }) => id));
  useLayoutEffect(() => keepTicks(desk, tickable));
  useLayoutEffect(
    () => () => {
      keepTicks(desk);
      if (desk.read().renaming?.at === "row") desk.change({ renaming: undefined });
    },
    [desk],
  );

  const isAnyTicked = ticked.size > 0;
  useEffect(() => {
    if (!isAnyTicked) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      const { target } = event;
      const isElsewhere =
        target instanceof Element &&
        target.closest('[role="menu"], [role="dialog"], [data-conversation]');
      if (isElsewhere || document.querySelector('[role="menu"]')) return;
      if (desk.read().renaming) return;
      event.preventDefault();
      event.stopPropagation();
      keepTicks(desk);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [desk, isAnyTicked]);

  const canRename = (id: string) => {
    const thread = threads.find((one) => one.id === id);
    return (
      canName(desk) &&
      !!thread?.session &&
      thread.state !== "archived" &&
      !isOff &&
      !isArchivedProject(desk) &&
      !state.busy.has(id)
    );
  };
  const beginRename = (id: string) => desk.change({ renaming: { thread: id, at: "row" } });
  const openMenu = (next: OpenMenu) => {
    if (!desk.read().busy.has(next.id)) desk.leaving.delete(next.id);
    opener.current = next;
    setMenu(next);
  };

  const latest = useRef<RowHandlers>(null);
  useLayoutEffect(() => {
    latest.current = {
      open: ({ id, session }) =>
        session === null ? openThread(desk.machine, desk.mission, id) : onOpen(session),
      menu: (id) => openMenu({ id, control: "menu" }),
      tick: (id) => toggleTick(desk, id),
      giveName: (id, text, expected) => rename(desk, id, text, expected),
      endRename: (id, left) => {
        desk.change({ renaming: undefined });
        const { project } = desk;
        if (!left)
          wantThreadFocus({ project, thread: id, on: "list", from: document.activeElement });
      },
    };
  });
  const [handlers] = useState(() => forwarding(latest));

  if (!threads.length && !state.keepSearch)
    return (
      <p className="text-small text-muted">
        Work runs in threads beside the chat. Each one will be listed here.
      </p>
    );

  const hasMenu = (id: string) => !!threads.find((thread) => thread.id === id)?.session;

  function onFocus({ target }: FocusEvent) {
    focused.current = threadAt(target)?.id;
    if (focused.current !== undefined) setCurrent(focused.current);
  }

  function onBlur({ target }: FocusEvent) {
    // While another window takes the focus, the row stays the active element of this one.
    if (document.activeElement !== target) focused.current = undefined;
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.target instanceof HTMLInputElement && event.target.type !== "checkbox") return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const { notice } = desk.read();
      if (event.key.toLowerCase() !== "z" || !notice) return;
      event.preventDefault();
      void takeBack(desk, notice);
      return;
    }
    const at = threadAt(event.target);
    if (!at) return;
    const isMenuKey = event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (isMenuKey && hasMenu(at.id)) {
      event.preventDefault();
      openMenu(at);
      return;
    }
    const key = keyOf(event);
    if (key === "F2" && canRename(at.id)) {
      event.preventDefault();
      beginRename(at.id);
      return;
    }
    const place = order.indexOf(at.id);
    const next = { ArrowDown: place + 1, ArrowUp: place - 1, Home: 0, End: order.length - 1 }[
      key ?? ""
    ];
    if (next === undefined) return;
    event.preventDefault();
    const id = order[next];
    if (id === undefined) return;
    flushSync(() => setCurrent(id));
    find(id, at.control)?.focus();
  }

  function changeRows(group: GroupKey, added: Thread | undefined, button: HTMLElement) {
    flushSync(() => toggleWhole(group));
    if (added) find(added.id)?.focus();
    else button.scrollIntoView?.({ block: "nearest" });
  }

  function onContextMenu(event: MouseEvent) {
    const at = threadAt(event.target);
    if (!at || !hasMenu(at.id) || renaming?.thread === at.id) return;
    event.preventDefault();
    openMenu({ id: at.id, control: "row", point: { x: event.clientX, y: event.clientY } });
  }

  function onFieldKey(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      desk.change({ query: "" });
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      find(order[0])?.focus();
    }
  }

  const { point } = menu ?? {};
  const isMenuOpen = !!menu && hasMenu(menu.id);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center gap-1">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
          />
          <Input
            ref={field}
            type="search"
            className="pl-8.5"
            aria-label="Search threads"
            placeholder="Search threads"
            value={query}
            onChange={(event) => desk.change({ query: event.target.value })}
            onKeyDown={onFieldKey}
          />
        </div>
        <ThreadViewMenu view={view} change={change} />
      </div>
      {!groups.length && (
        <p role="status" className="text-small text-muted">
          {isSearching
            ? "No thread has that name."
            : !threads.length
              ? "There are no threads in this project."
              : "The view leaves out every thread."}
        </p>
      )}
      <div
        ref={list}
        className="flex min-w-0 flex-col gap-3"
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
      >
        {groups.map(({ key, threads: members, isShown, rows: shown, isLong, left }) => (
          <section key={key} aria-label={groupNames[key]} className="flex min-w-0 flex-col">
            {key !== "every" && (
              <h3 className="flex flex-col">
                <button
                  type="button"
                  data-group={key}
                  aria-expanded={isShown}
                  disabled={isSearching}
                  className={headingLook}
                  onClick={() => toggle(key)}
                >
                  {groupNames[key]} · {members.length}
                  <ChevronRight
                    aria-hidden
                    className={cx("size-3.5 transition-[rotate]", isShown && "rotate-90")}
                  />
                </button>
              </h3>
            )}
            {isShown && (
              <ul className="flex min-w-0 flex-col">
                {shown.map((thread) => (
                  <ThreadRow
                    key={thread.id}
                    thread={thread}
                    age={thread.since === null ? "" : sinceText(thread.since, now)}
                    needsLabel={key !== "waiting"}
                    isTabStop={thread.id === tabStop}
                    hasTick={tickable.has(thread.id)}
                    isTicked={ticked.has(thread.id)}
                    isTicking={isTicking}
                    isTickOff={isTickOff}
                    isMenuOpen={isMenuOpen && menu.id === thread.id}
                    isRenaming={renaming?.at === "row" && renaming.thread === thread.id}
                    handlers={handlers}
                  />
                ))}
              </ul>
            )}
            {isShown && isLong && (
              <button
                type="button"
                aria-expanded={left === 0}
                className={headingLook}
                onClick={(event) =>
                  changeRows(key, left ? members[shown.length] : undefined, event.currentTarget)
                }
              >
                {left ? `Show more · ${left}` : "Show fewer"}
              </button>
            )}
          </section>
        ))}
      </div>
      <AnchoredMenu
        wide
        open={isMenuOpen}
        onClose={() => setMenu(undefined)}
        anchor={point ? at(point) : (find(menu?.id, menu?.control) ?? null)}
        finalFocus={() => {
          const from = opener.current;
          if (!from) return false;
          const next = desk.leaving.get(from.id);
          if (!next || desk.read().busy.has(from.id)) return find(from.id, from.control) ?? true;
          desk.leaving.delete(from.id);
          return nearestTo(from.id, next) ?? true;
        }}
      >
        {isMenuOpen && (
          <ThreadItems
            desk={desk}
            id={menu.id}
            at="row"
            from={() => find(menu.id, menu.control) ?? null}
            onLeave={() => (opener.current = undefined)}
            onRename={() => beginRename(menu.id)}
          />
        )}
      </AnchoredMenu>
    </div>
  );
}

const at = ({ x, y }: { x: number; y: number }) => ({
  getBoundingClientRect: () => DOMRect.fromRect({ x, y }),
});
