import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { MoreHorizontal, Pin } from "lucide-react";
import { memo, type KeyboardEvent, type ReactNode } from "react";
import type { SessionSource } from "../sessions";
import { cx, inlineIcon } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { FileSign } from "./FileSign";
import { folderOf, nameOf } from "./library-view";
import { amount, fileCount, kindName } from "./library-words";

export const fileRow = "data-file-row";
/** What a dragged row carries: the id of its entry. */
export const draggedFile = "application/x-whaleshark-file";

export interface MenuFrom {
  /** Whether it stands at the three dots or at the row. */
  isAtDots: boolean;
  /** Where the pointer is. */
  point?: { x: number; y: number };
}

/** What a row can ask for, by its key. The functions stay the same, so that it is not drawn again. */
export interface FileHandlers {
  open: (key: string) => void;
  menu: (key: string, from: MenuFrom) => void;
  remove: (key: string) => void;
}

export interface FileNote {
  text: string;
  isProblem: boolean;
}

export interface FileRowProps {
  /** Its own in the whole list, where a pinned entry stands twice. */
  id: string;
  source: SessionSource;
  mission: string;
  entry: MissionLibraryEntry;
  /** How many files are in a folder. */
  files: number;
  age: string;
  /** Who added it. Undefined for the person. */
  maker: string | undefined;
  /** Whether it says in which folder it is. */
  hasFolder: boolean;
  /** What goes on with it, or went wrong. It stands in the place of the second line. */
  note: FileNote | undefined;
  isTabStop: boolean;
  hasOpenMenu: boolean;
  isOffline: boolean;
  /** Whether it can be dragged to the pinned ones. */
  isDraggable: boolean;
  handlers: FileHandlers;
}

/** One file or folder in the list. */
export const FileRow = memo(function FileRow({
  id,
  source,
  mission,
  entry,
  files,
  age,
  maker,
  hasFolder,
  note,
  isTabStop,
  hasOpenMenu,
  isOffline,
  isDraggable,
  handlers,
}: FileRowProps) {
  const { path, pinned } = entry;
  const isFolder = entry.kind === "folder";
  const name = nameOf(path);
  const folder = hasFolder ? folderOf(path) : "";
  const facts = isFolder
    ? [folder, fileCount(files)]
    : [folder, maker, amount(entry.size), entry.firstLine || kindName(entry)];
  const shown = facts.filter((fact) => !!fact) as string[];
  const says = [
    name,
    isFolder && "folder",
    pinned && "pinned",
    ...shown,
    !isFolder && `added ${age}`,
  ];

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault();
      handlers.menu(id, { isAtDots: false });
    } else if (event.key === "Delete" && !event.shiftKey) {
      event.preventDefault();
      handlers.remove(id);
    }
  }

  return (
    <li
      className="group/file action-row relative -mx-2 flex min-w-0 flex-col"
      draggable={isDraggable}
      onDragStart={(event) => {
        event.dataTransfer.setData(draggedFile, entry.id);
        event.dataTransfer.effectAllowed = "link";
      }}
    >
      <button
        type="button"
        {...{ [fileRow]: id }}
        tabIndex={isTabStop ? 0 : -1}
        aria-label={says.filter(Boolean).join(", ")}
        aria-disabled={(isOffline && !isFolder) || undefined}
        aria-busy={(note && !note.isProblem) || undefined}
        className={cx(
          "flex min-w-0 scroll-mt-14 scroll-mb-14 items-center gap-2.5 rounded-row px-2 py-1.5 text-left transition-colors hover:bg-hover",
          hasOpenMenu && "bg-hover",
        )}
        onClick={() => handlers.open(id)}
        onContextMenu={(event) => {
          event.preventDefault();
          handlers.menu(id, { isAtDots: false, point: { x: event.clientX, y: event.clientY } });
        }}
        onKeyDown={onKeyDown}
      >
        <FileSign file={{ source, mission, entry }} canRead={!isOffline} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex h-5 min-w-0 items-center gap-2">
            <Isolated className="flex-1 text-ui">{name}</Isolated>
            <span
              className={cx(
                "flex shrink-0 items-center gap-1.5 text-meta text-muted tabular-nums [&_svg]:size-3",
                "[@media(hover:hover)]:group-focus-within/file:invisible [@media(hover:hover)]:group-hover/file:invisible [@media(hover:none)]:me-7",
                hasOpenMenu && "invisible",
              )}
            >
              {!isFolder && age}
              {pinned && <Pin aria-hidden />}
            </span>
          </span>
          {note ? (
            <span
              role={note.isProblem ? "alert" : "status"}
              className={cx(
                "min-w-0 text-small",
                note.isProblem ? "text-error wrap-anywhere" : "truncate text-muted",
              )}
            >
              <Revealed text={note.text} controls />
            </span>
          ) : (
            <span className="min-w-0 truncate text-small text-muted">
              {shown.map((fact, index) => (
                <span key={index}>
                  {index > 0 && " · "}
                  <bdi>
                    <Revealed text={fact} />
                  </bdi>
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        tabIndex={-1}
        data-dots=""
        aria-label={`More for ${name}`}
        aria-haspopup="menu"
        aria-expanded={hasOpenMenu}
        className={cx(
          "row-action absolute top-1 right-1 flex size-7 items-center justify-center rounded-row text-muted transition-colors hover:bg-hover hover:text-primary",
          inlineIcon,
        )}
        onClick={() => handlers.menu(id, { isAtDots: true })}
      >
        <MoreHorizontal aria-hidden />
      </button>
    </li>
  );
});

/** A name from somebody else, on one line and in its own direction. */
export function Isolated({
  children,
  className,
}: {
  children: string;
  className?: string;
}): ReactNode {
  return (
    <span className={cx("min-w-0 truncate", className)}>
      <bdi>
        <Revealed text={children} />
      </bdi>
    </span>
  );
}
