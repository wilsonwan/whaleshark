import { noFolderFeature } from "@whaleshark/protocol";
import { MessageSquare } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useFolderOrder } from "../folder-pins";
import { ProjectIcon } from "../projects";
import { DialogFrame, DialogTitle, DialogCloseButton } from "../ui/Dialog";
import { Input } from "../ui/Input";
import { cx } from "../ui/classes";
import { useSourceState, type SessionSource } from "./data";
import type { Session } from "./model";
import {
  canMoveFolder,
  waitForAgent,
  closeFolderPicker,
  showFolderPicker,
} from "./SessionFeedback";

interface FolderTarget {
  session: Session;
  source: SessionSource;
  first?: string;
  focus: () => HTMLElement | null;
}

interface Choice {
  id: string;
  name: string;
  path: string;
}

export function pickFolder(target: FolderTarget) {
  showFolderPicker(<FolderPicker {...target} />);
}

function FolderPicker(target: FolderTarget) {
  const { session, source, first } = target;
  const state = useSourceState();
  const live = state?.sessions.find((row) => row.id === session.id);
  const machine =
    state?.machines.find((row) => row.id === session.machine)?.name ?? "This computer";
  const order = useFolderOrder();
  const [query, search] = useState("");
  const [active, highlight] = useState<string>();
  const [error, report] = useState<string>();
  const [sending, setSending] = useState(false);
  const pending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useId();
  const current = state?.projects.find((row) => row.id === session.project);
  const here = current?.withoutFolder ? noFolderFeature : session.project;
  const choices: Choice[] = (state?.projects ?? []).filter(
    (row) =>
      row.machine === session.machine &&
      !row.withoutFolder &&
      (row.id === here || (!row.archived && !row.folderMissing)),
  );
  if (source.forMachine)
    choices.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
  choices.sort(order.compare);
  choices.unshift({
    id: noFolderFeature,
    name: "No folder",
    path: here === noFolderFeature ? (current?.path ?? "") : "New empty private folder",
  });
  const rank = (id: string) => (id === first ? 0 : id === here ? 1 : 2);
  choices.sort((a, b) => rank(a.id) - rank(b.id));
  const rows = choices.filter((row) =>
    [row.name, row.path, machine].some((value) =>
      value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    ),
  );
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === active),
  );
  const picked = rows[index];
  const option = list + "-" + index;
  useEffect(() => {
    document.getElementById(option)?.scrollIntoView?.({ block: "nearest" });
  }, [option, query]);
  const problem =
    !live || live.project !== session.project || !canMoveFolder(live, source)
      ? "This session changed or is unavailable. Close and try again."
      : waitForAgent(live)
        ? "Wait for the agent to finish or stop it first."
        : undefined;
  async function choose(row: Choice) {
    if (row.id === here || pending.current || problem) return;
    pending.current = true;
    setSending(true);
    report(undefined);
    try {
      const reply = await source.moveToFolder(session.id, session.project, row.id);
      if (reply.ok) return closeFolderPicker(row.name);
      report(reply.failure.message);
    } catch {
      report("Could not move the conversation. Try again.");
    } finally {
      pending.current = false;
      setSending(false);
    }
  }
  return (
    <DialogFrame
      open
      initialFocus={input}
      finalFocus={target.focus}
      onOpenChange={(open) => {
        if (!open && !pending.current) closeFolderPicker();
      }}
      className="top-1/2 left-1/2 max-h-[calc(100dvh-48px)] w-[570px] max-w-[calc(100vw-32px)] -translate-1/2 text-ui"
    >
      <div className="flex shrink-0 flex-col gap-2 p-4">
        <div className="flex items-center justify-between">
          <DialogTitle className="text-title">Move to folder</DialogTitle>
          {!sending && <DialogCloseButton />}
        </div>
        <p className="text-muted">
          Only the conversation moves. Files stay where they are.
          {session.worktree &&
            " The old worktree, its branch and any uncommitted changes stay in their original location."}
        </p>
        <Input
          ref={input}
          role="combobox"
          aria-label="Search folders"
          placeholder="Search folders"
          aria-expanded
          aria-controls={list}
          aria-activedescendant={picked ? option : undefined}
          value={query}
          onChange={(event) => {
            search(event.target.value);
            highlight(undefined);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !picked) return;
            if (event.key === "Enter") {
              event.preventDefault();
              void choose(picked);
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              highlight(
                rows[(index + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]!
                  .id,
              );
            }
          }}
        />
      </div>
      <div
        role="listbox"
        id={list}
        aria-label="Folders"
        className="min-h-0 max-h-80 overflow-y-auto px-2"
      >
        {rows.map((row, i) => (
          <button
            key={row.id}
            role="option"
            id={list + "-" + i}
            type="button"
            tabIndex={-1}
            aria-selected={i === index}
            aria-disabled={sending || !!problem || row.id === here}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void choose(row)}
            className={cx(
              "flex w-full items-center gap-3 rounded-control px-3 py-2 text-left",
              i === index ? "bg-accent-soft" : "hover:bg-fill",
            )}
          >
            {row.id === noFolderFeature ? (
              <MessageSquare className="size-4" />
            ) : (
              <ProjectIcon own project={row.id} name={row.name} />
            )}
            <span className="min-w-0 flex-1">
              <bdi className="block truncate">{row.name}</bdi>
              <span className="block text-small text-muted wrap-anywhere">
                {machine} · <bdi>{row.path}</bdi>
              </span>
            </span>
            {row.id === here && <span className="text-small text-muted">Current</span>}
          </button>
        ))}
      </div>
      {!picked && <p className="px-5 py-3 text-muted">No matching folders</p>}
      <div className="shrink-0 p-4 text-small text-muted">
        {sending ? (
          <p role="status">Moving conversation…</p>
        ) : (
          (error || problem) && (
            <p role="alert" className="mb-2 text-error">
              {error ?? problem}
            </p>
          )
        )}
        ↑ ↓ Navigate · Enter Move · Esc Cancel
      </div>
    </DialogFrame>
  );
}
