import { Toolbar } from "@base-ui/react/toolbar";
import { Check, X } from "lucide-react";
import { useRef } from "react";
import { useUndoTime } from "../composer";
import { plainText } from "../git";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { openLeft, takeBack } from "./take-out";
import { clearTicks, resolveTicked } from "./thread-acts";
import {
  isAway,
  type ThreadDesk,
  type ThreadNotice,
  type Trouble,
  useOnDesk,
  useOnStore,
} from "./thread-desk";

const noticeMs = 8000;

/** Counts the time of the notice, wherever that is drawn. */
export function NoticeClock({ desk }: { desk: ThreadDesk }) {
  const notice = useOnDesk(desk, (state) => state.notice);
  return notice ? <Clock key={notice.key} desk={desk} notice={notice} /> : null;
}

function Clock({ desk, notice }: { desk: ThreadDesk; notice: ThreadNotice }) {
  const isHeld = useOnDesk(desk, (state) => state.isHeld) ?? false;
  useUndoTime(
    isHeld,
    () => {
      if (desk.read().notice === notice) desk.change({ notice: undefined });
    },
    noticeMs,
  );
  return null;
}

function wordsOf(notice: ThreadNotice) {
  if (notice.kind === "left") return `“${notice.title}” left the project.`;
  if (notice.kind === "named") return `Renamed to “${plainText(notice.name)}”.`;
  const [first, ...others] = notice.threads;
  return others.length
    ? `Resolved ${notice.threads.length} threads.`
    : `Resolved “${first!.title}”.`;
}

function closedWords(notice: ThreadNotice) {
  if (notice.kind !== "resolved" || !notice.closedQuestion) return "";
  return notice.threads.length > 1 ? "A question was closed." : "Its question was closed.";
}

const box =
  "floating-layer pointer-events-auto flex max-w-full min-w-0 items-center gap-2 rounded-card py-1.5 pr-1.5 pl-3 text-small";

/** What was done last with threads and can be undone, and what went wrong. */
export function ThreadNotices({
  desk,
  onlyTroubles = false,
}: {
  desk: ThreadDesk;
  onlyTroubles?: boolean;
}) {
  const notice = useOnDesk(desk, (state) => state.notice);
  const troubles = useOnDesk(desk, (state) => state.troubles) ?? [];
  const isBusy = useOnDesk(desk, ({ busy }) => busy.size > 0) ?? false;
  const hovered = useRef<HTMLDivElement | null>(null);
  const hold = (isHeld: boolean) => desk.change({ isHeld });
  const shown = onlyTroubles ? undefined : notice;
  const words = shown && wordsOf(shown);
  const closed = shown && closedWords(shown);
  return (
    <>
      <div role="status" className="flex max-w-full min-w-0 self-center empty:hidden">
        {shown && (
          <div
            key={shown.key}
            className={box}
            onPointerEnter={({ currentTarget }) => {
              hovered.current = currentTarget;
              hold(true);
            }}
            onPointerLeave={({ currentTarget }) => {
              hovered.current = null;
              hold(currentTarget.contains(document.activeElement));
            }}
            onFocus={() => hold(true)}
            onBlur={({ currentTarget, relatedTarget }) =>
              hold(hovered.current === currentTarget || currentTarget.contains(relatedTarget))
            }
          >
            <span className="flex min-w-0 flex-col">
              <span title={words} className="truncate">
                <Revealed text={words!} />
              </span>
              {closed && <span className="text-muted">{closed}</span>}
            </span>
            <Button
              size="small"
              disabled={isBusy}
              focusableWhenDisabled
              onClick={() => void takeBack(desk, shown)}
            >
              Undo
            </Button>
            {shown.kind === "left" && (
              <Button size="small" onClick={() => openLeft(desk, shown)}>
                Open
              </Button>
            )}
          </div>
        )}
      </div>
      {troubles.length > 0 && (
        <div role="alert" className={`${box} items-start self-center`}>
          <div className="flex max-h-40 min-w-0 flex-col gap-1 overflow-y-auto py-1 wrap-anywhere">
            <Left troubles={troubles} />
            {troubles.map(({ title, text }, index) => (
              <p key={index}>
                {title && (
                  <span className="font-medium">
                    “<Revealed text={title} />
                    ”:{" "}
                  </span>
                )}
                <span className="text-error">
                  <Revealed text={text} controls />
                </span>
              </p>
            ))}
          </div>
          <IconButton label="Dismiss" icon={<X />} onClick={() => desk.change({ troubles: [] })} />
        </div>
      )}
    </>
  );
}

function Left({ troubles }: { troubles: readonly Trouble[] }) {
  const left = troubles.filter(({ isLeft }) => isLeft).length;
  return left ? <p>{left} could not be resolved</p> : null;
}

/** The bar for the ticked threads. */
function Selected({ desk }: { desk: ThreadDesk }) {
  const count = useOnDesk(desk, ({ ticked }) => ticked.size) ?? 0;
  const isResolving = useOnDesk(desk, (state) => state.isResolving) ?? false;
  const isOff = useOnStore(desk, isAway) ?? true;
  const button = useRef<HTMLButtonElement>(null);
  if (!count && !isResolving) return null;
  return (
    <Toolbar.Root aria-label="Selected threads" className={box}>
      <span role="status" className="pr-1 whitespace-nowrap">
        {count} selected
      </span>
      <Toolbar.Button
        disabled={isResolving || isOff}
        render={<Button ref={button} size="small" icon={<Check />} />}
        onClick={() => void resolveTicked(desk, button.current)}
      >
        Resolve
      </Toolbar.Button>
      <Toolbar.Button
        disabled={isResolving}
        render={<IconButton label="Clear selection" icon={<X />} />}
        onClick={({ currentTarget }) => clearTicks(desk, currentTarget)}
      />
    </Toolbar.Root>
  );
}

/** What floats above the lower edge of the pane of a project, in the middle. */
export function ThreadFloat({ desk }: { desk: ThreadDesk }) {
  return (
    <div
      data-thread-float=""
      className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex flex-col items-center gap-2"
    >
      <ThreadNotices desk={desk} />
      <Selected desk={desk} />
    </div>
  );
}

/** Room under the list for what floats there, so that every row can be scrolled free of it. */
export function FloatRoom({ desk }: { desk: ThreadDesk }) {
  const isNeeded = useOnDesk(
    desk,
    ({ notice, troubles, ticked, isResolving }) =>
      !!notice || troubles.length > 0 || ticked.size > 0 || isResolving,
  );
  return isNeeded ? <div aria-hidden className="h-24 shrink-0" /> : null;
}
