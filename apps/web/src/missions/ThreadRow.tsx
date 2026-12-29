import { memo } from "react";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { ThreadSign } from "./ThreadSign";
import { threadName, type Thread } from "./threads";

export const rowAttribute = "data-thread";

/** One thread in the list. It is drawn again only when one of its own values changes. */
export const ThreadRow = memo(function ThreadRow({
  thread,
  age,
  needsLabel,
  isTabStop,
  onOpen,
}: {
  thread: Thread;
  /** Empty for a thread that has none. */
  age: string;
  /** Says that it waits for the person, where its group does not. */
  needsLabel: boolean;
  /** Whether Tab stops at this row of the list. */
  isTabStop: boolean;
  onOpen: (session: string) => void;
}) {
  const { id, title, line, session, state, unread } = thread;
  const isOver = state === "resolved" || state === "archived";
  const says = {
    [rowAttribute]: id,
    tabIndex: isTabStop ? 0 : -1,
    "aria-label": threadName(thread, age),
    className:
      "-mx-2 flex min-w-0 gap-2.5 rounded-row px-2 py-1.5 text-left transition-colors hover:bg-hover",
  };
  const content = (
    <>
      <span className="flex h-5 items-center">
        <ThreadSign {...thread} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-5 min-w-0 items-center gap-2">
          <span
            className={cx(
              "min-w-0 flex-1 truncate text-ui",
              unread && "font-semibold",
              isOver && "text-muted",
            )}
          >
            <bdi>
              <Revealed text={title} />
            </bdi>
          </span>
          {needsLabel && state === "waiting" && (
            <span className="shrink-0 rounded-full bg-appr-badge px-1.5 text-meta text-appr-badge-fg">
              Needs you
            </span>
          )}
          {unread ? (
            <span data-mark="unread" className="mx-0.75 size-2 shrink-0 rounded-full bg-working" />
          ) : (
            age && <span className="shrink-0 text-meta text-muted tabular-nums">{age}</span>
          )}
        </span>
        {line && (
          <span className="min-w-0 truncate text-small text-muted">
            <bdi>
              <Revealed text={line} />
            </bdi>
          </span>
        )}
      </span>
    </>
  );
  return (
    <li className="flex min-w-0 flex-col">
      {session === null ? (
        <div role="group" {...says}>
          {content}
        </div>
      ) : (
        <button type="button" {...says} onClick={() => onOpen(session)}>
          {content}
        </button>
      )}
    </li>
  );
});
