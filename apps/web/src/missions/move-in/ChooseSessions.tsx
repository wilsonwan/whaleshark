import { Search, X } from "lucide-react";
import { useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { dayText, sessionTitle, useMinuteClock, type Project, type Session } from "../../sessions";
import { Button } from "../../ui/Button";
import { Checkbox } from "../../ui/Checkbox";
import { Dialog } from "../../ui/Dialog";
import { IconButton } from "../../ui/IconButton";
import { Input } from "../../ui/Input";
import { isNamedLike } from "../arrange";

/** A row is 48 px high at the normal size of the app. The place of a row follows from it. */
const rowHeight = 48;
/** The rows that fill the list, with some more above and below for a quick scroll. */
const shownRows = 6;
const spareRows = 6;

/** The numbers of the rows to draw: those in view, and the one that the keys are on. */
function drawn(first: number, current: number, count: number) {
  const from = Math.max(0, Math.min(first, count - shownRows) - spareRows);
  const to = Math.min(count, first + shownRows + spareRows);
  const rows = Array.from({ length: Math.max(0, to - from) }, (_, index) => from + index);
  if (current < count && current < from) rows.unshift(current);
  if (current < count && current >= to) rows.push(current);
  return rows;
}

/** Ticks sessions that a new project is to have as its threads. */
export function ChooseSessions({
  sessions,
  projects,
  onAdd,
  onClose,
  finalFocus,
}: {
  /** Those that can move and are not chosen yet. */
  sessions: readonly Session[];
  /** The folders on their computer. */
  projects: readonly Project[];
  onAdd: (sessions: readonly Session[]) => void;
  onClose: () => void;
  finalFocus: () => HTMLElement | boolean;
}) {
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [first, setFirst] = useState(0);
  const [current, setCurrent] = useState(0);
  const now = useMinuteClock();
  const id = useId();

  const folders = new Map(projects.map(({ id, name }) => [id, name]));
  const rows = sessions
    .toSorted((one, other) => other.lastActivity - one.lastActivity)
    .map((session) => ({
      session,
      title: sessionTitle(session),
      folder: folders.get(session.project),
    }));
  const typed = text.trim();
  const found = typed
    ? rows.filter(
        ({ title, folder }) =>
          isNamedLike(title, typed) || (folder !== undefined && isNamedLike(folder, typed)),
      )
    : rows;
  const chosen = rows.filter(({ session }) => ticked.has(session.id));
  const stop = Math.min(current, found.length - 1);

  function find(next: string) {
    setText(next);
    setFirst(0);
    setCurrent(0);
    if (list.current) list.current.scrollTop = 0;
  }

  function tick(session: Session, isTicked: boolean) {
    setTicked((before) => {
      const next = new Set(before);
      if (isTicked) next.add(session.id);
      else next.delete(session.id);
      return next;
    });
  }

  /** Reached also for a row that is not drawn yet, as the list draws the one that the keys are on. */
  function goTo(index: number) {
    if (index < 0) return search.current?.focus();
    const next = Math.min(index, found.length - 1);
    if (next < 0) return;
    setCurrent(next);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-row="${next}"] [role=checkbox]`)?.focus(),
    );
  }

  function onListKey(event: KeyboardEvent) {
    const steps: Record<string, number> = {
      ArrowDown: stop + 1,
      ArrowUp: stop - 1,
      PageDown: stop + shownRows - 1,
      PageUp: Math.max(0, stop - shownRows + 1),
      Home: 0,
      End: found.length - 1,
    };
    const next = steps[event.key];
    if (next === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    goTo(next);
  }

  const onRowFocus = (event: FocusEvent<HTMLElement>) =>
    setCurrent(Number(event.currentTarget.dataset.row));

  return (
    <Dialog
      open
      size="narrow"
      title="Add sessions"
      initialFocus={search}
      finalFocus={finalFocus}
      onOpenChange={(open) => !open && onClose()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={chosen.length === 0}
            onClick={() => onAdd(chosen.map(({ session }) => session))}
          >
            {chosen.length ? `Add ${chosen.length}` : "Add"}
          </Button>
        </>
      }
    >
      <div className="relative shrink-0">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-subtle"
        />
        <Input
          ref={search}
          aria-label="Search sessions"
          placeholder="Search sessions"
          autoComplete="off"
          spellCheck={false}
          className="px-8.5"
          value={text}
          onChange={(event) => find(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            goTo(stop);
          }}
        />
        {text && (
          <IconButton
            label="Clear the search"
            icon={<X />}
            className="absolute! top-1/2 right-1 -translate-y-1/2 [--icon-button-icon:0.875rem] [--icon-button-size:1.75rem]"
            onClick={() => {
              find("");
              search.current?.focus();
            }}
          />
        )}
      </div>
      <div
        ref={list}
        className="-mx-2.5 h-70 shrink-0 overflow-y-auto overscroll-contain"
        onKeyDown={onListKey}
        onScroll={({ currentTarget: { scrollTop, scrollHeight } }) =>
          setFirst(Math.floor(scrollTop / (scrollHeight / found.length || rowHeight)))
        }
      >
        {found.length === 0 ? (
          <p role="status" className="px-2.5 py-2 text-muted wrap-anywhere">
            {typed ? `No session is called “${typed}”.` : "There is no other session to add."}
          </p>
        ) : (
          <ul
            aria-label="Sessions"
            className="relative"
            style={{ height: `calc(var(--spacing) * ${(found.length * rowHeight) / 4})` }}
          >
            {drawn(first, stop, found.length).map((index) => {
              const { session, title, folder } = found[index]!;
              const name = `${id}-${session.id}`;
              const last = dayText(session.lastActivity, now);
              return (
                <li
                  key={session.id}
                  data-row={index}
                  aria-setsize={found.length}
                  aria-posinset={index + 1}
                  className="absolute inset-x-0 h-12"
                  style={{ top: `calc(var(--spacing) * ${(index * rowHeight) / 4})` }}
                  onFocus={onRowFocus}
                >
                  <label className="flex h-full items-center gap-3 rounded-row px-2.5 hover:bg-hover">
                    <Checkbox
                      aria-labelledby={name}
                      aria-describedby={`${name}-detail`}
                      tabIndex={index === stop ? 0 : -1}
                      checked={ticked.has(session.id)}
                      onCheckedChange={(next) => tick(session, next)}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span id={name} className="truncate">
                        {title}
                      </span>
                      <span id={`${name}-detail`} className="truncate text-small text-muted">
                        {folder === undefined ? last : `${folder} · ${last}`}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="shrink-0 text-small text-muted">
        They move into the project as threads when it is created. You can take them out again later.
      </p>
    </Dialog>
  );
}
