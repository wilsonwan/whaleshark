import { Clock } from "lucide-react";
import { ChevronDown, ChevronRight, File, Link as LinkIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { PathText } from "../git/PathText";
import { plainText, splitPath } from "../git/paths";
import { Button } from "../ui/Button";
import { Tooltip } from "../ui/Tooltip";
import { fileSize } from "./document";
import type { FileEntry } from "./source";
import type { FilesStore } from "./store";
import { type FileMarks, MarkLabel } from "./marks";
import { UpdateAfter } from "../connection";

function describe(entry: FileEntry) {
  switch (entry.kind) {
    case "folder":
      return "folder";
    case "other":
      return "Special file";
    case "file":
      return "file, " + fileSize(entry.size);
    case "link":
      switch (entry.link.to) {
        case "folder":
          return entry.link.target === null
            ? "Link to a folder that cannot be revealed"
            : "link to a folder";
        case "file":
          return "link to a file";
        case "outside":
          return "Link outside the working folder";
        case "other":
          return "Link to a special file";
        case "broken":
          return "Broken link";
      }
  }
}

type Row = { entry: FileEntry; path: string; level: number; ignored: boolean };
function visible(store: FilesStore, recovery: ReactNode) {
  const rows: Row[] = [];
  const notices = new Map<number, ReactNode[]>();
  function visit(path: string, level: number) {
    const folder = store.folders.get(path);
    const list = folder?.listing;
    const notes = notices.get(rows.length) ?? [];
    notices.set(rows.length, notes);
    notes.push(
      <div
        key={path}
        role="status"
        className="text-muted empty:hidden"
        style={{ paddingLeft: level * 12 }}
      >
        {folder?.loading ? <Clock aria-label="Loading" className="size-3.5" /> : null}
        {folder?.failure && <p>{plainText(folder.failure.message)}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
          {!path && recovery}
          {folder?.failure && (
            <>
              {path && <Button onClick={() => void store.list(path)}>Try again</Button>}
              <UpdateAfter failure={folder.failure} updated={() => void store.list(path)} />
            </>
          )}
        </div>
        {list?.ignored === "unknown" ? <p>Ignored files could not be marked</p> : null}
        {list?.truncated ? (
          <p>
            Showing {list.entries.length.toLocaleString("en-GB")} of{" "}
            {list.total.toLocaleString("en-GB")}
            {list.complete ? "" : "+"} entries. Search to find other files.
          </p>
        ) : null}
        {list?.unlisted ? (
          <p>
            {list.unlisted} {list.unlisted === 1 ? "name is" : "names are"} not UTF-8 and could not
            be listed.
          </p>
        ) : null}
        {list?.total === 0 ? <p>Empty folder</p> : null}
      </div>,
    );
    for (const entry of list?.entries ?? []) {
      const child = path ? path + "/" + entry.name : entry.name;
      rows.push({
        entry,
        path: child,
        level,
        ignored: list?.ignored === "marked" && !!entry.ignored,
      });
      if (entry.kind === "folder" && store.expanded.has(child)) visit(child, level + 1);
    }
  }
  visit("", 1);
  return { rows, notices };
}

export function Tree({
  store,
  marks,
  children,
}: {
  store: FilesStore;
  marks: FileMarks;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const prefix = useRef({ time: 0, text: "" });
  const [wanted, setWanted] = useState<string>();
  const { rows, notices } = visible(store, children);
  const index = rows.findIndex((row) => row.path === store.active);
  const waiting =
    index < 0 &&
    store.expanded.has(store.active) &&
    store.folders.get(splitPath(store.active).folder)?.loading;
  const active = waiting ? -1 : Math.max(0, index);
  useLayoutEffect(() => {
    ref.current!.scrollTop = store.treeScroll;
  }, [store]);
  useLayoutEffect(() => {
    const tree = ref.current!;
    const target = tree.querySelector<HTMLElement>('[tabindex="0"]');
    if (
      target &&
      (document.activeElement === tree ||
        (wanted !== undefined && (!wanted || (wanted === store.active && index >= 0))))
    ) {
      target.focus();
      setWanted(undefined);
    } else if (index >= 0 && !tree.contains(document.activeElement))
      target?.scrollIntoView?.({ block: "nearest" });
  }, [active, index, wanted, store, store.active, rows.length]);
  function move(row?: Row) {
    if (!row) return;
    store.active = row.path;
    setWanted(row.path);
  }
  function activate({ entry, path }: Row) {
    if (entry.kind === "folder") store.toggle(path);
    else if (entry.kind === "file" || (entry.kind === "link" && entry.link.to === "file"))
      store.open(path);
    else if (entry.kind === "link" && entry.link.to === "folder" && entry.link.target !== null) {
      store.reveal(entry.link.target, true);
      setWanted(entry.link.target);
    }
  }
  function key(event: KeyboardEvent, row: Row, i: number) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const folder = row.entry.kind === "folder";
    const expanded = store.expanded.has(row.path);
    switch (event.key) {
      case "ArrowUp":
        move(rows[i - 1]);
        break;
      case "ArrowDown":
        move(rows[i + 1]);
        break;
      case "Home":
        move(rows[0]);
        break;
      case "End":
        move(rows.at(-1));
        break;
      case "ArrowRight":
        if (folder && !expanded) store.toggle(row.path);
        else if (folder && rows[i + 1]?.level > row.level) move(rows[i + 1]);
        break;
      case "ArrowLeft":
        if (folder && expanded) store.toggle(row.path);
        else move(rows.find((r) => r.path === splitPath(row.path).folder));
        break;
      case "Enter":
        activate(row);
        break;
      default: {
        if (!/^\p{L}$/u.test(event.key)) return;
        const now = Date.now();
        const text =
          (now - prefix.current.time < 700 ? prefix.current.text : "") + event.key.toLowerCase();
        prefix.current = { time: now, text };
        move(
          [...rows.slice(i + 1), ...rows.slice(0, i + 1)].find((r) =>
            r.entry.name.toLowerCase().startsWith(text),
          ),
        );
      }
    }
    event.preventDefault();
  }
  return (
    <div
      role="tree"
      aria-label="Files"
      ref={ref}
      data-files-tree=""
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setWanted(undefined);
      }}
      tabIndex={rows.length && !waiting ? -1 : 0}
      onScroll={(e) => {
        store.treeScroll = e.currentTarget.scrollTop;
      }}
      className="min-h-0 flex-1 overflow-auto px-2 text-small"
    >
      {notices.get(0)}
      {rows.map((row, i) => {
        const { entry, path, level, ignored } = row;
        const kind = describe(entry);
        const expanded = entry.kind === "folder" ? store.expanded.has(path) : undefined;
        const mark = marks.get(path);
        const disabled =
          entry.kind === "other" ||
          (entry.kind === "link" &&
            entry.link.to !== "file" &&
            !(entry.link.to === "folder" && entry.link.target !== null));
        const Icon =
          entry.kind === "folder"
            ? expanded
              ? ChevronDown
              : ChevronRight
            : entry.kind === "link"
              ? LinkIcon
              : File;
        const item = (
          <div
            role="treeitem"
            aria-level={level}
            aria-expanded={expanded}
            aria-disabled={disabled || undefined}
            aria-selected={store.file?.path === path}
            aria-label={
              plainText(entry.name) +
              ", " +
              kind +
              (mark ? `, ${mark.toLowerCase()}` : "") +
              (ignored ? ", ignored by Git" : "")
            }
            tabIndex={i === active ? 0 : -1}
            onFocus={() => {
              store.active = path;
            }}
            onClick={(e) => {
              e.currentTarget.focus();
              move(row);
              activate(row);
            }}
            onKeyDown={(e) => key(e, row, i)}
            style={{ paddingLeft: level * 12 }}
            title={ignored ? "Ignored by Git" : plainText(entry.name)}
            className={
              "flex h-7 cursor-default items-center gap-1.5 rounded-row pr-2 hover:bg-hover aria-selected:bg-fill-strong " +
              (ignored ? "opacity-50" : "")
            }
          >
            <Icon aria-hidden className="size-4 shrink-0 text-muted" />
            <span className="min-w-0 flex-1 truncate">
              <PathText text={entry.name} />
            </span>

            {mark ? (
              <MarkLabel mark={mark} />
            ) : (
              <span className="text-muted">
                {entry.kind === "file"
                  ? fileSize(entry.size)
                  : entry.kind === "folder"
                    ? null
                    : kind}
              </span>
            )}
          </div>
        );
        return (
          <div key={path} role="none">
            {entry.kind === "other" ? <Tooltip content="Special file">{item}</Tooltip> : item}
            {notices.get(i + 1)}
          </div>
        );
      })}
    </div>
  );
}
