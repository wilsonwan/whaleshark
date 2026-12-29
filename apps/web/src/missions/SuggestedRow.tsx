import { ChevronDown, X } from "lucide-react";
import {
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
} from "react";
import { plainText } from "../git";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import type { RowView, SuggestedDesk } from "./start-suggested";
import { canOpen, canStart, type CardPage, type Standing, type SuggestedItem } from "./suggested";
import { SuggestedSign } from "./SuggestedSign";
import { type Press, SuggestedTask } from "./SuggestedTask";
import { useSteady } from "./use-steady";

const small = "[--icon-button-icon:1rem] [--icon-button-size:1.75rem]";
const onHover =
  "transition-opacity [@media(hover:hover)]:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-[[aria-expanded=true]]:opacity-100";

const isSomething = (element: Element | null) => element !== null && element !== document.body;

/** Keeps the focus in the row when what had it goes away, or gives it to the card with the row. */
function useRowFocus(row: RefObject<HTMLElement | null>, places: string) {
  const had = useRef(false);
  useLayoutEffect(() => {
    if (!had.current || isSomething(document.activeElement)) return;
    const find = (place: string) => row.current?.querySelector<HTMLElement>(place);
    const next =
      find("[data-bring-back]") ??
      find("[data-task-box]") ??
      find("[data-row-press]") ??
      row.current?.closest<HTMLElement>("[data-suggested-card]");
    next?.focus({ preventScroll: true });
  }, [row, places]);
  useLayoutEffect(() => {
    const card = row.current?.closest<HTMLElement>("[data-suggested-card]");
    return () => {
      if (!had.current) return;
      queueMicrotask(() => {
        if (!isSomething(document.activeElement)) card?.focus({ preventScroll: true });
      });
    };
  }, [row]);
  return {
    onFocus: () => {
      had.current = true;
    },
    onBlur: ({ currentTarget }: React.FocusEvent<HTMLElement>) => {
      had.current = currentTarget.contains(document.activeElement);
    },
  };
}

/** What a press does and how the row stands, in words. */
function pressName(standing: Standing, title: string, line: string) {
  if (canStart(standing)) return `Start the thread ${title}`;
  if (standing === "resolved" && line !== "Resolved")
    return `Open the thread ${title}, Resolved, ${line}`;
  return canOpen(standing) ? `Open the thread ${title}, ${line}` : `${title}, ${line}`;
}

/** The title and the line of a row, with its sign. */
export function RowWords({
  title,
  line,
  standing,
  lineId,
  controls,
  isStill = false,
}: Pick<RowView, "title" | "line" | "standing"> & {
  lineId?: string;
  /** Whether a press on it does nothing, so that no sign promises that. */
  isStill?: boolean;
  /** How much room the buttons take that stand before the sign. */
  controls?: string | undefined;
}) {
  const isOpen = canStart(standing) || standing === "unknown";
  return (
    <span className="flex w-full min-w-0 items-start gap-2">
      <span className={cx("flex min-w-0 flex-1 flex-col", controls)}>
        <span className={cx("truncate text-ui", isOpen ? "text-primary" : "text-muted")}>
          <bdi>
            <Revealed text={title} controls />
          </bdi>
        </span>
        <span
          id={lineId}
          className={cx(
            "min-h-[1lh] text-small",
            standing === "failed" ? "line-clamp-3 text-error wrap-anywhere" : "truncate text-muted",
          )}
        >
          <bdi>
            <Revealed text={line} controls />
          </bdi>
        </span>
      </span>
      <span className="flex h-7 w-4 shrink-0 items-center">
        {!(isStill && canStart(standing)) && <SuggestedSign standing={standing} />}
      </span>
    </span>
  );
}

/** One suggested thread, as it stands now. A press starts it, or opens it once it has started. */
export const SuggestedRow = memo(function SuggestedRow({
  desk,
  item,
  thread,
  page,
  isRecord,
  press,
  onGrow,
  open,
}: {
  desk: SuggestedDesk;
  item: SuggestedItem;
  thread: string;
  page: CardPage;
  /** Whether it stands outside the chat of its project. */
  isRecord: boolean;
  press: Press;
  onGrow: () => void;
  /** Opens a thread that has started. */
  open: (thread: string) => void;
}) {
  const subscribe = useCallback(
    (listener: () => void) => desk.subscribe(listener, thread),
    [desk, thread],
  );
  const view = useSteady(subscribe, () => desk.row(page, item, thread));
  const { standing, isAway, isPaused, isOpen, isChanged, isMoving, failure } = view;
  const isReadOnly = isRecord || view.isReadOnly;
  const row = useRef<HTMLLIElement>(null);
  const titleId = useId();
  const lineId = useId();
  const keep = useKeepInPlace();
  const title = plainText(view.title);
  const isOff = isAway || isPaused;
  const isReady = canStart(standing) && !isReadOnly;
  const isTaskShown = isReady && isOpen;
  const line = isChanged && !isOpen && !isReadOnly ? "Changed, not saved" : view.line;
  const putsAway = !isReadOnly && view.putsAway;
  const canPutAway = putsAway && (isReady || standing === "waiting");
  const canBringBack = putsAway && standing === "put-away";
  const isOnItsWay = standing === "starting" || standing === "waiting";
  const opens = canOpen(standing);
  const isPressable = isReady || opens || (isOnItsWay && !isReadOnly);
  const cannot = opens ? isAway : isOff || isOnItsWay;
  const { onFocus, onBlur } = useRowFocus(
    row,
    [standing, isTaskShown, isChanged, isReadOnly, putsAway].join(),
  );
  const start = () => keep(() => desk.start(item.id, thread));
  const close = () => {
    keep(() => desk.setOpen(item.id, thread, false));
    row.current?.querySelector<HTMLElement>("[data-row-press]")?.focus({ preventScroll: true });
  };
  const words = (controls?: string): ReactNode => (
    <RowWords
      title={view.title}
      line={line}
      standing={standing}
      lineId={lineId}
      controls={controls}
      isStill={isReadOnly}
    />
  );
  const place = "block w-full min-w-0 rounded-row px-2.5 py-1.5 text-left";
  const twoButtons = "pr-15";
  return (
    <li
      ref={row}
      data-suggested={thread}
      data-standing={standing}
      onFocus={onFocus}
      onBlur={onBlur}
      className="group/row relative flex min-w-0 flex-col"
    >
      <span id={titleId} hidden>
        {title}
      </span>
      {isPressable ? (
        <button
          type="button"
          data-row-press=""
          aria-label={pressName(standing, title, line)}
          aria-describedby={canStart(standing) ? lineId : undefined}
          aria-disabled={cannot || undefined}
          onClick={(event) => {
            if (!cannot) press(opens ? () => open(thread) : start)(event);
          }}
          className={cx(
            place,
            "outline-offset-[-2px]",
            cannot ? "cursor-default" : "transition-colors hover:bg-hover",
            isOff && isReady && "opacity-45",
          )}
        >
          {words(isReady ? twoButtons : canPutAway ? "pr-8" : undefined)}
        </button>
      ) : (
        <div className={place}>{words(canBringBack ? "pr-18" : undefined)}</div>
      )}
      {(isReady || canPutAway) && (
        <div className={cx("absolute top-1.5 right-8 flex gap-0.5", small, onHover)}>
          {isReady && (
            <IconButton
              label="Read the task"
              aria-describedby={titleId}
              aria-expanded={isTaskShown}
              icon={
                <ChevronDown className={cx("transition-[rotate]", isTaskShown && "rotate-180")} />
              }
              disabled={isAway}
              focusableWhenDisabled
              onClick={press(() => keep(() => desk.setOpen(item.id, thread, !isTaskShown)))}
            />
          )}
          {canPutAway && (
            <IconButton
              label="Put away"
              aria-describedby={titleId}
              icon={<X />}
              disabled={isOff || isMoving}
              focusableWhenDisabled
              onClick={press(() => void desk.putAway(thread, true))}
            />
          )}
        </div>
      )}
      {canBringBack && (
        <Button
          data-bring-back=""
          size="small"
          variant="quiet"
          aria-describedby={titleId}
          disabled={isOff || isMoving}
          focusableWhenDisabled
          className="absolute! top-2 right-1.5"
          onClick={press(() => void desk.putAway(thread, false))}
        >
          Bring back
        </Button>
      )}
      {isTaskShown && (
        <div className="min-w-0 px-2.5 pt-1 pb-2">
          <SuggestedTask
            desk={desk}
            thread={thread}
            title={title}
            isAway={isAway}
            isPaused={isPaused}
            press={press}
            onStart={start}
            onClose={close}
            onGrow={onGrow}
          />
        </div>
      )}
      {failure && !isReadOnly && (
        <p data-row-failure="" className="px-2.5 pb-1.5 text-small text-error wrap-anywhere">
          <Revealed text={failure} controls />
        </p>
      )}
    </li>
  );
});
