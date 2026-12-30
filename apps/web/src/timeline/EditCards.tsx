import { ChevronRight, FileDiff } from "lucide-react";
import { showInChanges } from "../changes";
import { plainText } from "../git/paths";
import { Fragment, memo, useState } from "react";
import { DiffView, lineCounts, type FileChange } from "../diff";
import { useToolsPaneBeside } from "../shell";
import { IconButton } from "../ui/IconButton";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import type { EditTool, ToolCall } from "./model";
import type { FileCall } from "./reader";
import { changeSubject, statusWords, toolVerb } from "./tools";
import { useWaitingSteps } from "./waiting";
import { DisclosureButton, useDisclosure } from "./Disclosure";
import { StepIcon, stepPanel, stepRow } from "./Step";
import { useShownPath } from "./session-folder";

export type EditCall = ToolCall & { tool: EditTool };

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

const smallEditLines = 8;

/** Whether the edits are done and few enough lines to be read at a glance. */
function isSmall(calls: readonly FileCall[]) {
  let lines = 0;
  for (const { tool, status } of calls) {
    if (tool.kind !== "edit" || status !== "done" || tool.changesOmitted) return false;
    for (const change of tool.changes) {
      if (change.binary || change.linesOmitted) return false;
      for (const hunk of change.hunks) lines += hunk.lines.length;
    }
  }
  return lines > 0 && lines <= smallEditLines;
}

function PathLabel({ path }: { path: string }) {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return (
    <>
      <span className="max-w-full shrink-0 truncate font-code text-meta">
        <Revealed text={path.slice(at + 1)} />
      </span>{" "}
      {at > 0 && (
        <span dir="rtl" className="min-w-0 truncate font-code text-meta text-muted">
          <bdi dir="ltr">
            <Revealed text={path.slice(0, at)} />
          </bdi>
        </span>
      )}
    </>
  );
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

export function FileActivity({
  calls,
  full,
  quiet = false,
}: {
  calls: FileCall[];
  full: boolean;
  quiet?: boolean;
}) {
  const first = calls[0]!;
  const read = first.tool.kind === "read";
  const [initiallyOpen] = useState(full);
  const [small] = useState(() => isSmall(calls));
  const { open, trigger, panel } = useDisclosure(
    initiallyOpen || (!quiet && (first.status === "failed" || small)),
  );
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
  const linesShown = small || !initiallyOpen;
  const edits = calls.flatMap(({ tool }) => (tool.kind === "edit" ? tool.changes : []));
  const [only] = edits;
  const rowSaysAll =
    linesShown &&
    first.status === "done" &&
    edits.length === 1 &&
    !only!.oldPath &&
    !only!.binary &&
    only!.hunks.length > 0;
  const lines = calls.reduce(
    (sum, { tool }) =>
      tool.kind === "read" && tool.lines ? sum + tool.lines.last - tool.lines.first + 1 : sum,
    0,
  );
  const shown = useShownPath();
  const waiting = useWaitingSteps();
  const waits = calls.some((call) => waiting.has(call.id));
  return (
    <article className="-mx-1.5 min-w-0 text-small">
      <DisclosureButton
        {...trigger}
        arrow={false}
        className={stepRow}
        aria-label={
          first.status === "failed" && unique.length === 1
            ? `${read ? "Read" : "Edit"} ${plainText(shown(unique[0]!))} failed`
            : undefined
        }
      >
        <StepIcon kind={read ? "read" : "edit"} status={first.status} />
        {waits ? (
          <span className="shrink-0">{toolVerb(first.tool, "waiting")}</span>
        ) : (
          <span className="sr-only">{read ? "Read" : "Edit"}</span>
        )}
        {unique.length === 1 ? (
          <PathLabel path={shown(unique[0]!)} />
        ) : (
          <span className="truncate font-code text-meta">
            <Revealed text={label} />
          </span>
        )}
        {unique.length > named.length && (
          <span className="text-meta text-muted">+{unique.length - named.length}</span>
        )}
        {waits ? null : first.status !== "done" ? (
          <span
            className={cx(
              "ml-auto shrink-0 first-letter:uppercase",
              first.status === "failed" ? "text-error" : "text-muted",
            )}
          >
            {statusWords[first.status]}
          </span>
        ) : read ? (
          lines > 0 && (
            <span className="ml-auto shrink-0 text-muted">
              {count(lines)} {lines === 1 ? "line" : "lines"}
            </span>
          )
        ) : (
          <Counts changes={edits} />
        )}
      </DisclosureButton>
      <div {...panel} className={cx("my-1 font-code text-meta text-muted", stepPanel)}>
        {open &&
          calls.map(({ id, tool }) =>
            tool.kind === "read" ? (
              <div className="wrap-anywhere" key={id} title={tool.path}>
                <Revealed text={shown(tool.path)} />
                {tool.lines && " · " + tool.lines.first + "–" + tool.lines.last}
              </div>
            ) : (
              tool.changes.map((change, i) => (
                <Fragment key={id + ":" + i}>
                  {!rowSaysAll && (
                    <div className="flex items-center gap-2" title={changeSubject(change)}>
                      <span className="wrap-anywhere">
                        <Revealed text={changeSubject(change, shown)} />
                      </span>
                      <Counts changes={[change]} />
                      {firstEdits.has(id + ":" + i) && <ShowInChanges path={change.path} />}
                    </div>
                  )}
                  {!change.binary && change.hunks.length > 0 && linesShown && (
                    <div
                      data-lines
                      title={rowSaysAll ? changeSubject(change) : undefined}
                      className="relative my-1 overflow-hidden rounded-card bg-fill"
                    >
                      <DiffView
                        path={change.path}
                        hunks={change.hunks}
                        linesOmitted={change.linesOmitted}
                      />
                      {rowSaysAll && (
                        <span className="absolute top-0 right-1 bg-fill">
                          <ShowInChanges path={change.path} />
                        </span>
                      )}
                    </div>
                  )}
                </Fragment>
              ))
            ),
          )}
        {open && omitted(calls)}
      </div>
    </article>
  );
}

function ShowInChanges({ path }: { path: string }) {
  if (!useToolsPaneBeside()) return null;
  return (
    <IconButton
      label={"Show " + plainText(path) + " in Changes"}
      icon={<FileDiff />}
      className="[--icon-button-size:calc(var(--spacing)*6)]"
      onClick={() => showInChanges(path, "session")}
    />
  );
}

const row = "flex min-h-8 w-full min-w-0 items-center gap-2 px-3 text-left text-small";
function FileRow({ changes }: { changes: FileChange[] }) {
  const { open, trigger, panel } = useDisclosure();
  const first = changes[0]!;
  const expandable = changes.some(
    (change) => change.binary || change.hunks.length || change.linesOmitted,
  );
  const label = first.change === "added" ? "New" : first.change === "deleted" ? "Deleted" : null;
  const shown = useShownPath();
  const content = (
    <>
      {!expandable && <span className="size-3 shrink-0" />}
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
    <div data-moves="" className="border-line not-first:border-t">
      <div className="flex items-center pr-2">
        {expandable ? (
          <DisclosureButton className={row} {...trigger} title={changeSubject(first)}>
            {content}
          </DisclosureButton>
        ) : (
          <div className={row} title={changeSubject(first)}>
            {content}
          </div>
        )}
        <ShowInChanges path={first.path} />
      </div>
      {expandable && (
        <div {...panel}>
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
      )}
    </div>
  );
}

export const EditCards = memo(function EditCards({
  edits,
  full = false,
}: {
  edits: EditCall[];
  full?: boolean;
}) {
  const { open, trigger, panel } = useDisclosure(full);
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
    <article className="flex min-w-0 flex-col gap-1">
      <button
        {...trigger}
        type="button"
        className="-mx-1.5 flex min-h-7 w-fit max-w-full items-center gap-2 rounded-row px-1.5 text-left text-small text-muted hover:bg-hover hover:text-primary"
      >
        <FileDiff aria-hidden className="size-3.5 shrink-0" />
        {files.size} {files.size === 1 ? "file" : "files"} changed
        {partial && <span className="text-meta">Partial</span>}
        <Counts changes={changes} />
        <ChevronRight
          aria-hidden
          className={cx("size-3.5 shrink-0 transition-[rotate]", open && "rotate-90")}
        />
      </button>
      <div
        {...panel}
        className={cx(
          "conversation-wide overflow-hidden rounded-card border border-line",
          !open && "hidden",
        )}
      >
        {open &&
          [...files]
            .slice(0, all ? files.size : 4)
            .map(([path, list]) => <FileRow key={path} changes={list} />)}
        {open && omitted(edits)}
        {open && extra > 0 && (
          <button
            type="button"
            aria-expanded={all}
            className="w-full border-t border-line py-2 text-meta text-accent transition-colors hover:bg-hover active:bg-accent-soft"
            onClick={() => keep(() => setAll(!all))}
          >
            {all
              ? "Show fewer files"
              : "Show " + extra + " more " + (extra === 1 ? "file" : "files")}
          </button>
        )}
      </div>
    </article>
  );
});
