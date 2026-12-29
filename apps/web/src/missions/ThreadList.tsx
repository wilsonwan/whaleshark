import { ChevronRight, Search } from "lucide-react";
import {
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import {
  isFocusUnmoved,
  sinceText,
  useMinuteClock,
  useWantedThreadFocus,
  wantThreadFocus,
} from "../sessions";
import { cx } from "../ui/classes";
import { Input } from "../ui/Input";
import { groupNames, groupThreads, namedLike, type ThreadGroup } from "./thread-groups";
import { useThreadFolds, useThreadView } from "./thread-view";
import { rowAttribute, ThreadRow } from "./ThreadRow";
import { ThreadViewMenu } from "./ThreadViewMenu";
import type { Thread } from "./threads";

const rowOf = (element: EventTarget) =>
  element instanceof HTMLElement ? (element.getAttribute(rowAttribute) ?? undefined) : undefined;

/** The threads of a project in their groups, with a field to find one and the menu of the view. */
export function ThreadList({
  project,
  threads,
  onOpen,
}: {
  /** The key under which the choices for the project are kept. */
  project: string;
  threads: readonly Thread[];
  /** Opens the session of a thread, by its id on the computer of the project. */
  onOpen: (session: string) => void;
}) {
  const now = useMinuteClock();
  const { view, change } = useThreadView();
  const { isOpen, toggle } = useThreadFolds(project);
  const [query, setQuery] = useState("");
  const searched = useDeferredValue(query);
  const isSearching = searched.trim() !== "";
  const groups = useMemo(
    () => groupThreads(namedLike(threads, searched), view, now),
    [threads, searched, view, now],
  );
  const shows = ({ key }: ThreadGroup) => key === "every" || isSearching || isOpen(key);
  const rows = groups.filter(shows).flatMap((group) => group.threads.map(({ id }) => id));

  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [current, setCurrent] = useState<string>();
  const tabStop = current !== undefined && rows.includes(current) ? current : rows[0];
  const focused = useRef<string>(undefined);
  const rowElement = (id: string | undefined) =>
    id === undefined
      ? null
      : list.current?.querySelector<HTMLElement>(`[${rowAttribute}="${CSS.escape(id)}"]`);

  const nearestTo = (id: string) => {
    const group = groups.find((one) => one.threads.some((thread) => thread.id === id));
    const heading =
      group && list.current?.querySelector<HTMLElement>(`[data-group="${group.key}"]`);
    return rowElement(id) ?? heading ?? field.current;
  };

  const wanted = useWantedThreadFocus();
  useLayoutEffect(() => {
    if (wanted?.on !== "list") return;
    const nearest = isFocusUnmoved(wanted) ? nearestTo(wanted.thread) : null;
    wantThreadFocus(null);
    if (!nearest) return;
    nearest.focus();
    requestAnimationFrame(() => {
      if (document.activeElement === nearest) nearest.scrollIntoView?.({ block: "nearest" });
    });
  });

  useLayoutEffect(() => {
    const id = focused.current;
    if (id === undefined) return;
    const row = rowElement(id);
    if (row && row === document.activeElement) return;
    focused.current = undefined;
    if (document.activeElement !== document.body) return;
    nearestTo(id)?.focus();
  });

  if (!threads.length)
    return (
      <p className="text-small text-muted">
        Work runs in threads beside the chat. Each one will be listed here.
      </p>
    );

  function onFocus({ target }: FocusEvent) {
    focused.current = rowOf(target);
    if (focused.current !== undefined) setCurrent(focused.current);
  }

  function onBlur({ target }: FocusEvent) {
    // While another window takes the focus, the row stays the active element of this one.
    if (document.activeElement !== target) focused.current = undefined;
  }

  function onKeyDown(event: KeyboardEvent) {
    const id = rowOf(event.target);
    if (id === undefined || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
      return;
    const at = rows.indexOf(id);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    rowElement(rows[next])?.focus();
  }

  function onFieldKey(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      rowElement(rows[0])?.focus();
    }
  }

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
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onFieldKey}
          />
        </div>
        <ThreadViewMenu view={view} change={change} />
      </div>
      {!groups.length && (
        <p role="status" className="text-small text-muted">
          {isSearching ? "No thread has that name." : "The view leaves out every thread."}
        </p>
      )}
      <div
        ref={list}
        className="flex min-w-0 flex-col gap-3"
        onFocus={onFocus}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
      >
        {groups.map((group) => {
          const { key } = group;
          const isShown = shows(group);
          return (
            <section key={key} aria-label={groupNames[key]} className="flex min-w-0 flex-col">
              {key !== "every" && (
                <h3 className="flex flex-col">
                  <button
                    type="button"
                    data-group={key}
                    aria-expanded={isShown}
                    disabled={isSearching}
                    className="-mx-2 flex min-h-7 items-center gap-1.5 rounded-row px-2 text-left text-small text-muted transition-colors not-disabled:hover:bg-hover focus-visible:bg-hover"
                    onClick={() => toggle(key)}
                  >
                    {groupNames[key]} · {group.threads.length}
                    <ChevronRight
                      aria-hidden
                      className={cx("size-3.5 transition-[rotate]", isShown && "rotate-90")}
                    />
                  </button>
                </h3>
              )}
              {isShown && (
                <ul className="flex min-w-0 flex-col">
                  {group.threads.map((thread) => (
                    <ThreadRow
                      key={thread.id}
                      thread={thread}
                      age={thread.since === null ? "" : sinceText(thread.since, now)}
                      needsLabel={key !== "waiting"}
                      isTabStop={thread.id === tabStop}
                      onOpen={onOpen}
                    />
                  ))}
                </ul>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
