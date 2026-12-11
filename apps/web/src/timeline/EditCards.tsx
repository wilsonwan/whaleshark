import { useId, useState } from "react";
import { DiffView } from "../diff/DiffView";
import { lineCounts, type FileChange } from "../diff/model";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import type { EditTool, ToolCall, ToolStatus } from "./model";
import { EndedWord, StatusIcon } from "./ToolLine";
import { changeSubject, changeVerb, statusWords, toolVerb } from "./tools";

/** A tool call that edits files, drawn as one card per file change. */
export type EditCall = ToolCall & { tool: EditTool };

const count = (value: number) => value.toLocaleString("en-GB");

/** The accessible name of an edit card's header. */
export function editHeaderName(change: FileChange, status: ToolStatus): string {
  const subject = change.change === "renamed" ? `${change.oldPath} to ${change.path}` : change.path;
  const parts = [`${changeVerb(change.change, status)} ${subject}`];
  if (change.binary) {
    parts.push("binary file");
  } else if (change.hunks.length > 0) {
    const { added, removed } = lineCounts(change.hunks);
    parts.push(
      `${count(added)} ${added === 1 ? "line" : "lines"} added, ${count(removed)} removed`,
    );
  }
  parts.push(statusWords[status]);
  return parts.join(", ");
}

function EditCard({ change, status }: { change: FileChange; status: ToolStatus }) {
  const hasBody = change.binary || change.hunks.length > 0;
  const [open, setOpen] = useState(change.change !== "deleted");
  const keepInPlace = useKeepInPlace();
  const id = useId();
  const counts = !change.binary && change.hunks.length > 0 ? lineCounts(change.hunks) : null;
  const name = editHeaderName(change, status);

  const header = (
    <>
      <StatusIcon status={status} />
      <span className="shrink-0">{changeVerb(change.change, status)}</span>
      {/* Cut from the start, so the file name stays. */}
      <span data-path dir="rtl" className="min-w-0 flex-1 truncate text-left font-code text-code">
        <bdi dir="ltr">
          <Revealed text={changeSubject(change)} />
        </bdi>
      </span>
      {counts ? (
        <span className="flex shrink-0 gap-1.5 font-code text-code">
          <span className="text-diff-add-fg">+{count(counts.added)}</span>
          <span className="text-diff-del-fg">−{count(counts.removed)}</span>
        </span>
      ) : null}
      <EndedWord status={status} />
    </>
  );
  const headerClass = cx(
    "flex h-8 w-full min-w-0 items-center gap-2 bg-surface px-3 text-left text-ui",
    open && hasBody && "border-b border-line",
  );

  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-line bg-elevated">
      {hasBody ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          aria-label={name}
          onClick={() => keepInPlace(() => setOpen((value) => !value))}
          className={cx(headerClass, "hover:bg-hover")}
        >
          {header}
        </button>
      ) : (
        <div className={headerClass}>
          <span className="sr-only">{name}</span>
          <span aria-hidden className="contents">
            {header}
          </span>
        </div>
      )}
      {hasBody ? (
        <div id={id} hidden={!open}>
          {!open ? null : change.binary ? (
            <p className="px-3 py-2 text-small text-muted">Binary file</p>
          ) : (
            <DiffView path={change.path} hunks={change.hunks} linesOmitted={change.linesOmitted} />
          )}
        </div>
      ) : null}
    </div>
  );
}

/** An edit: one card per file change, in the order given. */
export function EditCards({ call }: { call: EditCall }) {
  const files = call.tool.changes.length;
  const dropped = call.tool.changesOmitted ?? 0;
  return (
    <article
      aria-label={`${toolVerb(call.tool, call.status)} ${files} ${files === 1 ? "file" : "files"}`}
      className="flex min-w-0 flex-col gap-2"
    >
      {call.tool.changes.map((change, index) => (
        <EditCard key={`${index}:${change.path}`} change={change} status={call.status} />
      ))}
      {dropped > 0 ? (
        <p className="text-small text-muted">
          {count(dropped)} more {dropped === 1 ? "file" : "files"} not shown
        </p>
      ) : null}
    </article>
  );
}
