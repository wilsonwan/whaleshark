import { ChevronRight, FileDiff } from "lucide-react";
import { showInChanges } from "../changes/reveal";
import { plainText } from "../git/paths";
import { useState } from "react";
import { DiffView } from "../diff/DiffView";
import { lineCounts, type FileChange } from "../diff/model";
import { IconButton } from "../ui/IconButton";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { count } from "../ui/count";
import type { EditTool, ToolCall } from "./model";
import type { FileCall } from "./reader";
import { changeSubject, statusWords } from "./tools";
import { StatusIcon } from "./ToolLine";
import { useShownPath } from "./session-folder";

export type EditCall = ToolCall & { tool: EditTool };

function Arrow({ open }: { open: boolean }) {
  return (
    <ChevronRight
      aria-hidden
      className={"size-3 shrink-0 text-muted " + (open ? "rotate-90" : "")}
    />
  );
}

function totals(changes: readonly FileChange[]) {
  let added = 0,
    removed = 0;
  for (const change of changes) {
    const lines = lineCounts(change.hunks);
    added += lines.added;
    removed += lines.removed;
  }
  return { added, removed };
}

function Counts({ changes }: { changes: readonly FileChange[] }) {
  const { added, removed } = totals(changes);
  return (
    <span className="ml-auto flex shrink-0 gap-2 font-code text-meta">
      {added > 0 && <span className="text-diff-add-fg">+{count(added)}</span>}
      {removed > 0 && <span className="text-diff-del-fg">−{count(removed)}</span>}
    </span>
  );
}

function omitted(calls: readonly ToolCall[]) {
  const missing = calls.reduce(
    (n, { tool }) => n + (tool.kind === "edit" ? (tool.changesOmitted ?? 0) : 0),
    0,
  );
  return missing ? (
    <p className="px-3 py-1 text-meta text-muted">
      {count(missing)} more {missing === 1 ? "change" : "changes"} not shown
    </p>
  ) : null;
}

export function FileActivity({ calls, full }: { calls: FileCall[]; full: boolean }) {
  const first = calls[0]!;
  const read = first.tool.kind === "read";
  const [open, setOpen] = useState(full || first.status === "failed");
  const keep = useKeepInPlace();
  const paths = calls.flatMap(({ tool }) =>
    tool.kind === "read" ? [tool.path] : tool.changes.map((change) => change.path),
  );
  const unique = [...new Set(paths)];
  const firstEdits = new Set(
    calls
      .flatMap(({ id, tool }) =>
        tool.kind === "read"
          ? []
          : tool.changes.map((change, i) => ({ key: id + ":" + i, change })),
      )
      .filter(
        ({ change }, index, all) =>
          all.findIndex((each) => each.change.path === change.path) === index,
      )
      .map(({ key }) => key),
  );
  const named = unique.slice(0, read ? 2 : 1);
  const label = named.map((path) => path.split(/[\\/]/).at(-1)).join(", ");
  const shown = useShownPath();
  return (
    <article className="-mx-1.5 min-w-0 text-small">
      <button
        type="button"
        aria-expanded={open}
        className="flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-left hover:bg-hover"
        onClick={() => keep(() => setOpen(!open))}
      >
        <Arrow open={open} />
        <span className="font-medium">{read ? "Read" : "Edit"}</span>
        <span className="truncate font-code text-meta text-muted">
          <Revealed text={label} />
        </span>
        {unique.length > named.length && (
          <span className="text-meta text-muted">+{unique.length - named.length}</span>
        )}
        {first.status !== "done" && (
          <span className="ml-auto flex items-center gap-1 text-meta text-muted">
            <StatusIcon status={first.status} />
            {statusWords[first.status]}
          </span>
        )}
      </button>
      {open && (
        <div className="my-1 ml-3 border-l border-line pl-3 font-code text-meta text-muted">
          {calls.map(({ id, tool }) =>
            tool.kind === "read" ? (
              <div className="wrap-anywhere" key={id} title={tool.path}>
                <Revealed text={shown(tool.path)} />
                {tool.lines && " · " + tool.lines.first + "–" + tool.lines.last}
              </div>
            ) : (
              tool.changes.map((change, i) => (
                <div
                  className="flex items-center gap-2"
                  key={id + ":" + i}
                  title={changeSubject(change)}
                >
                  <span className="wrap-anywhere">
                    <Revealed text={changeSubject(change, shown)} />
                  </span>
                  <Counts changes={[change]} />
                  {firstEdits.has(id + ":" + i) && <ShowInChanges path={change.path} />}
                </div>
              ))
            ),
          )}
          {omitted(calls)}
        </div>
      )}
    </article>
  );
}

function ShowInChanges({ path }: { path: string }) {
  return (
    <IconButton
      label={"Show " + plainText(path) + " in Changes"}
      icon={<FileDiff />}
      className="[--icon-button-size:calc(var(--spacing)*6)]"
      onClick={() => showInChanges(path, "session")}
    />
  );
}

const row =
  "flex min-h-8 w-full min-w-0 items-center gap-2 px-3 text-left text-small hover:bg-hover";
function FileRow({ changes }: { changes: FileChange[] }) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  const first = changes[0]!;
  const expandable = changes.some(
    (change) => change.binary || change.hunks.length || change.linesOmitted,
  );
  const label = first.change === "added" ? "New" : first.change === "deleted" ? "Deleted" : null;
  const shown = useShownPath();
  const content = (
    <>
      {expandable ? <Arrow open={open} /> : <span className="size-3" />}
      <span dir="rtl" className="min-w-0 truncate text-left font-code text-meta">
        <bdi dir="ltr">
          <Revealed text={changeSubject(first, shown)} />
        </bdi>
      </span>
      {label && <span className="text-meta text-muted">{label}</span>}
      <Counts changes={changes} />
    </>
  );
  return (
    <div className="border-t border-line">
      <div className="flex items-center pr-2 hover:bg-hover">
        {expandable ? (
          <button
            type="button"
            className={row}
            aria-expanded={open}
            title={changeSubject(first)}
            onClick={() => keep(() => setOpen(!open))}
          >
            {content}
          </button>
        ) : (
          <div className={row} title={changeSubject(first)}>
            {content}
          </div>
        )}
        <ShowInChanges path={first.path} />
      </div>
      {open &&
        changes.map((change, i) => (
          <div key={i} className="border-t border-line">
            {changes.length > 1 && (
              <p className="px-3 py-1 text-meta text-muted">
                Edit {i + 1} of {changes.length}
              </p>
            )}
            {change.binary ? (
              <p className="px-3 py-2 text-small text-muted">Binary file</p>
            ) : (
              <DiffView
                path={change.path}
                hunks={change.hunks}
                linesOmitted={change.linesOmitted}
              />
            )}
          </div>
        ))}
    </div>
  );
}

export function EditCards({ edits }: { edits: EditCall[] }) {
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const keep = useKeepInPlace();
  const changes = edits.flatMap((call) => call.tool.changes);
  const files = new Map<string, FileChange[]>();
  for (const change of changes) {
    const list = files.get(change.path) ?? [];
    list.push(change);
    files.set(change.path, list);
  }
  const extra = files.size - 4;
  const partial =
    changes.some((change) => change.linesOmitted) || edits.some((edit) => edit.tool.changesOmitted);
  if (!files.size) return omitted(edits);
  return (
    <article className="min-w-0 overflow-hidden rounded-lg border border-line">
      <button
        type="button"
        aria-expanded={open}
        className={row + " bg-surface font-medium"}
        onClick={() => keep(() => setOpen(!open))}
      >
        <Arrow open={open} />
        {files.size} {files.size === 1 ? "file" : "files"} changed
        {partial && <span className="text-meta text-muted">Partial</span>}
        <Counts changes={changes} />
      </button>
      {open && (
        <>
          {[...files].slice(0, all ? files.size : 4).map(([path, list]) => (
            <FileRow key={path} changes={list} />
          ))}
          {omitted(edits)}
          {extra > 0 && (
            <button
              type="button"
              className="w-full border-t border-line py-2 text-meta text-accent hover:bg-hover"
              onClick={() => keep(() => setAll(!all))}
            >
              {all
                ? "Show fewer files"
                : "Show " + extra + " more " + (extra === 1 ? "file" : "files")}
            </button>
          )}
        </>
      )}
    </article>
  );
}
