import { Ellipsis } from "lucide-react";
import { memo, useState, type FocusEvent, type ReactNode } from "react";
import { plainText } from "../git";
import { TitleField } from "../sessions";
import { Checkbox } from "../ui/Checkbox";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { rowAttribute } from "./thread-row";
import { ThreadSign } from "./ThreadSign";
import { threadName, type Thread } from "./threads";

/** What a row can ask for. The functions stay the same, so that it is not drawn again. */
export interface RowHandlers {
  open: (session: string) => void;
  /** Opens the menu at the dots. */
  menu: (id: string) => void;
  tick: (id: string) => void;
  /** Resolves to false when the name was changed elsewhere. */
  giveName: (id: string, text: string, expected: string) => Promise<boolean>;
  endRename: (id: string, left: boolean) => void;
}

interface RowProps {
  thread: Thread;
  /** Empty for a thread that has none. */
  age: string;
  /** Says that it waits for the person, where its group does not. */
  needsLabel: boolean;
  /** Whether Tab stops at this row of the list. */
  isTabStop: boolean;
  /** Whether it can be ticked. */
  hasTick: boolean;
  isTicked: boolean;
  /** Whether a row of the list is ticked, which shows the box of every other one. */
  isTicking: boolean;
  isTickOff: boolean;
  isMenuOpen: boolean;
  isRenaming: boolean;
  handlers: RowHandlers;
}

/** One thread in the list. It is drawn again only when one of its own values changes. */
export const ThreadRow = memo(function ThreadRow({
  thread,
  age,
  needsLabel,
  isTabStop,
  hasTick,
  isTicked,
  isTicking,
  isTickOff,
  isMenuOpen,
  isRenaming,
  handlers,
}: RowProps) {
  const { id, title, line, session, state, unread } = thread;
  const [isPointed, setPointed] = useState(false);
  const [hasFocus, setFocus] = useState(false);
  const isOver = state === "resolved" || state === "archived";
  const isUsed = isPointed || hasFocus || isMenuOpen;
  const showsTick = hasTick && !isRenaming && (isTicking || (isUsed && !isTickOff));
  const showsDots = session !== null && !isRenaming && isUsed;
  const says = {
    [rowAttribute]: id,
    tabIndex: isTabStop ? 0 : -1,
    "aria-label": threadName(thread, age),
    className: cx(
      "-mx-2 flex min-w-0 gap-2.5 rounded-row px-2 py-1.5 text-left transition-colors group-hover/row:bg-hover",
      isMenuOpen && "bg-hover",
    ),
  };
  const content = (
    <>
      <span className={cx("flex h-5 items-center", showsTick && "invisible")}>
        <ThreadSign {...thread} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex h-5 min-w-0 items-center gap-2">
          {isRenaming ? (
            <TitleField
              title={title}
              id={id}
              label="Name of the thread"
              onSave={(text, expected) => handlers.giveName(id, text, expected)}
              onClose={(left) => handlers.endRename(id, left)}
            />
          ) : (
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
          )}
          {needsLabel && state === "waiting" && (
            <span className="shrink-0 rounded-full bg-appr-badge px-1.5 text-meta text-appr-badge-fg">
              Needs you
            </span>
          )}
          {(unread || age) && (
            <span className={cx("flex min-w-5 shrink-0 justify-end", showsDots && "invisible")}>
              {unread ? (
                <span data-mark="unread" className="mx-0.75 size-2 rounded-full bg-working" />
              ) : (
                <span className="text-meta text-muted tabular-nums">{age}</span>
              )}
            </span>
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
  const named = plainText(title);
  return (
    <li
      data-thread-row={id}
      className="group/row relative flex min-w-0 flex-col"
      onPointerEnter={({ pointerType }) => setPointed(pointerType !== "touch")}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocus(true)}
      onBlur={({ currentTarget, relatedTarget }: FocusEvent) =>
        setFocus(currentTarget.contains(relatedTarget as Node | null))
      }
    >
      {(showsTick || (hasTick && isTabStop && !isRenaming)) && (
        <Checkbox
          data-control="tick"
          aria-label={`Select ${named}`}
          checked={isTicked}
          disabled={isTickOff}
          tabIndex={isTabStop ? 0 : -1}
          onCheckedChange={() => handlers.tick(id)}
          className={cx(
            "absolute top-2 left-0 z-1 after:absolute after:-inset-1.5",
            !showsTick && "pointer-events-none opacity-0",
          )}
        />
      )}
      <Opener session={isRenaming ? null : session} says={says} onOpen={handlers.open}>
        {content}
      </Opener>
      {session !== null && !isRenaming && (showsDots || isTabStop) && (
        <button
          type="button"
          data-control="menu"
          aria-label={`Menu of ${named}`}
          aria-haspopup="menu"
          aria-expanded={isMenuOpen}
          tabIndex={isTabStop ? 0 : -1}
          onClick={() => handlers.menu(id)}
          className={cx(
            "absolute top-1.5 right-0 flex size-5 items-center justify-center rounded-mark text-muted transition-colors hover:text-primary [&_svg]:size-4",
            !showsDots && "pointer-events-none opacity-0",
          )}
        >
          <Ellipsis aria-hidden />
        </button>
      )}
    </li>
  );
});

function Opener({
  session,
  says,
  onOpen,
  children,
}: {
  /** Null for a row that opens nothing. */
  session: string | null;
  says: object;
  onOpen: (session: string) => void;
  children: ReactNode;
}) {
  return session === null ? (
    <div role="group" {...says}>
      {children}
    </div>
  ) : (
    <button type="button" {...says} onClick={() => onOpen(session)}>
      {children}
    </button>
  );
}
