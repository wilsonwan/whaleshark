import { missionLimits } from "@whaleshark/protocol";
import { Ellipsis, Pause } from "lucide-react";
import { memo, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { Dot, TitleField } from "../sessions";
import { cx, openInSidebar } from "../ui/classes";
import { Tooltip } from "../ui/Tooltip";
import { MissionIcon } from "./Icon";
import { Failure } from "./rows";
import { countText, signOf, signWords, type Sign } from "./sidebar-rows";
import { opensProject, type ProjectHandlers } from "./use-list-acts";

/** What a row asks for beyond what a card does. */
export interface RowHandlers {
  /** The pointer went down on it. */
  grab: (key: string, event: PointerEvent<HTMLElement>) => void;
  /** Says whether the key was one of the list. */
  press: (key: string, event: KeyboardEvent<HTMLElement>) => boolean;
  leave: (key: string) => void;
}

export interface ProjectRowProps {
  id: string;
  title: string;
  icon: string;
  color: string | undefined;
  asks: number;
  isWorking: boolean;
  isUnread: boolean;
  isPaused: boolean;
  /** Whether the page shows it, or a session of it. */
  isOpen: boolean;
  /** Whether Tab stops at it. Only one row of the list does. */
  isStop: boolean;
  isMenuOpen: boolean;
  isRenaming: boolean;
  isDragged: boolean;
  /** Whether Up and Down move it now. */
  isMoving: boolean;
  failure: string;
  handlers: ProjectHandlers;
  rows: RowHandlers;
}

const end = "ml-auto flex shrink-0 items-center pl-1";

/** The sign at the end of a line. Dots give way to the buttons that come up there. */
export function RowSign({ sign, gives }: { sign: Sign | undefined; gives: string | false }) {
  if (!sign) return null;
  return sign.kind === "asks" ? (
    <span
      aria-hidden
      data-mark="asks"
      className={cx(end, "text-small font-medium text-appr-badge-fg tabular-nums")}
    >
      {countText(sign.count)}
    </span>
  ) : (
    <span aria-hidden className={cx(end, gives)}>
      {sign.kind === "paused" ? (
        <Pause className="size-3.5 stroke-[1.75]" />
      ) : (
        <Dot look={sign.kind} />
      )}
    </span>
  );
}

export const rowLook = cx(
  "group/row relative flex h-(--sidebar-row) min-w-0 shrink-0 items-center rounded-(--sidebar-radius) text-small transition-colors",
);
export const mainLook =
  "flex h-full min-w-0 flex-1 items-center gap-(--sidebar-gap) rounded-(--sidebar-radius) px-(--sidebar-pad) text-left";
export const quietRow = "text-muted hover:bg-hover hover:text-primary";

/** A small button at the end of a line, which takes no room until the line is used. */
export function endButton(isShown: boolean) {
  return cx(
    "grid h-6 shrink-0 place-items-center overflow-hidden rounded-row text-muted hover:bg-fill-strong hover:text-primary [&_svg]:size-3.5",
    isShown
      ? "mr-0.5 w-6"
      : "w-0 opacity-0 group-focus-within/row:mr-0.5 group-focus-within/row:w-6 group-focus-within/row:opacity-100 group-hover/row:mr-0.5 group-hover/row:w-6 group-hover/row:opacity-100",
  );
}

export const ProjectRow = memo(function ProjectRow(row: ProjectRowProps) {
  const {
    id,
    title,
    asks,
    isWorking,
    isUnread,
    isPaused,
    isOpen,
    isMenuOpen,
    isRenaming,
    isMoving,
  } = row;
  const icon = <MissionIcon icon={row.icon} color={row.color} />;
  const sign = signOf({ needsYou: asks, isWorking, unread: isUnread, isPaused });
  const words =
    [signWords(sign), isPaused && sign?.kind !== "paused" && "Paused"].filter(Boolean).join(", ") ||
    undefined;
  const isHeavy = isUnread || asks > 0;
  const showsDots = isOpen || isMenuOpen;
  return (
    <Line row={row}>
      {isRenaming ? (
        <span className={mainLook}>
          {icon}
          <TitleField
            title={title}
            id={id}
            label="Name of the project"
            limit={missionLimits.title}
            onSave={(text, expected) => row.handlers.giveName(id, text, expected)}
            onClose={(left) => row.handlers.endRename(id, left)}
          />
        </span>
      ) : (
        <>
          <button
            type="button"
            data-control="open"
            aria-label={title}
            aria-current={isOpen ? "page" : undefined}
            aria-description={isMoving ? "Up and Down move it, Enter ends" : words}
            title={words}
            tabIndex={row.isStop ? 0 : -1}
            className={cx(mainLook, "cursor-default select-none", isMoving && "outline-none!")}
            {...opens(row)}
          >
            {icon}
            <span className={cx("min-w-0 truncate", isHeavy && "font-semibold text-primary")}>
              {title}
            </span>
            <RowSign
              sign={sign}
              gives={showsDots ? "hidden" : "group-focus-within/row:hidden group-hover/row:hidden"}
            />
          </button>
          <Tooltip content="Project menu">
            <button
              type="button"
              data-control="menu"
              aria-label="Actions"
              aria-description={title}
              aria-haspopup="menu"
              aria-expanded={isMenuOpen}
              tabIndex={row.isStop ? 0 : -1}
              className={endButton(showsDots)}
              onClick={(event) =>
                row.handlers.menu(id, { control: "menu", byKey: event.detail === 0 })
              }
            >
              <Ellipsis aria-hidden />
            </button>
          </Tooltip>
        </>
      )}
    </Line>
  );
});

function opens({ id, handlers, rows }: ProjectRowProps) {
  const { onKeyDown, ...others } = opensProject(id, handlers);
  return {
    ...others,
    onPointerDown: (event: PointerEvent<HTMLElement>) => rows.grab(id, event),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (!rows.press(id, event)) onKeyDown(event);
    },
    onBlur: () => rows.leave(id),
  };
}

function Line({ row, children }: { row: ProjectRowProps; children: ReactNode }) {
  const { id, isOpen, isMenuOpen, isDragged, isMoving, failure } = row;
  return (
    <li
      data-project={id}
      data-entry={id}
      className={cx("flex min-w-0 shrink-0 flex-col", isDragged && "relative z-10")}
    >
      <div
        className={cx(
          rowLook,
          isOpen
            ? openInSidebar + " text-primary"
            : isMenuOpen
              ? "bg-hover text-primary"
              : quietRow,
          isDragged && "bg-float! text-primary shadow-(--shadow-float)",
          isMoving && "outline-2 -outline-offset-2 outline-accent",
        )}
      >
        {children}
      </div>
      {failure && (
        <div className="px-(--sidebar-pad) py-0.5">
          <Failure>{failure}</Failure>
        </div>
      )}
    </li>
  );
}
