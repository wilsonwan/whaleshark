import { useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { DiffView, type Hunk, type LineComments } from "../diff";
import { CurrentMatch } from "./Find";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";
import {
  placeComments,
  placeKey,
  useFileComments,
  type LineComment,
  type OpenComment,
  type Section,
  type SessionComments,
} from "./comments";

function InView({ children }: { children: ReactNode }) {
  return (
    <div className="sticky left-0 w-[100cqw] bg-sheet px-3 py-2 font-ui text-ui whitespace-normal">
      {children}
    </div>
  );
}

function Waiting({ comment, comments }: { comment: LineComment; comments: SessionComments }) {
  return (
    <InView>
      <button
        type="button"
        aria-label={`Change the comment: ${comment.text}`}
        onClick={() => comments.edit(comment)}
        className="block w-full rounded-row bg-fill px-3 py-2 text-left break-words whitespace-pre-wrap text-primary hover:bg-hover"
      >
        {comment.text}
      </button>
    </InView>
  );
}

export function Editor({
  open,
  comments,
  detached = false,
}: {
  open: OpenComment;
  comments: SessionComments;
  detached?: boolean;
}) {
  useLayoutEffect(() => {
    if (!detached) return comments.showEditor(open);
  }, [comments, open, detached]);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (detached || document.activeElement?.hasAttribute("data-changes-find")) return;
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, [detached]);
  return (
    <InView>
      <div className="flex flex-col gap-2">
        <textarea
          ref={field}
          aria-label="Comment"
          placeholder="Comment"
          rows={2}
          defaultValue={open.text}
          onChange={(event) => comments.write(event.target.value)}
          onKeyDown={(event) => {
            // While an input method composes text, Enter and Escape belong to it.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              comments.close();
            } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              comments.save();
            }
          }}
          className={cx(fieldLook, "field-sizing-content max-h-48 w-full resize-none px-3 py-2")}
        />
        <div className="flex gap-1.5">
          <Button size="small" variant="primary" onClick={() => comments.save()}>
            {open.isNew ? "Add" : "Save"}
          </Button>
          <Button size="small" variant="quiet" onClick={() => comments.close()}>
            Cancel
          </Button>
        </div>
      </div>
    </InView>
  );
}

/** The changes of one file, where each line takes a comment. */
export function CommentedDiffs({
  path,
  file,
  changes,
  section,
  comments,
  wrap,
  split,
}: {
  /** The file's path from the session's folder, which the comments name. */
  path: string | null;
  /** The path that gives the file its language. */
  file: string;
  /** What stands for each change: its lines, or what to show in place of them. */
  changes: readonly (
    | { hunks: readonly Hunk[]; linesOmitted?: number }
    | { hunks?: never; instead: ReactNode }
  )[];
  section?: Section;
  comments: SessionComments;
  wrap: boolean;
  split: boolean;
}) {
  const match = useContext(CurrentMatch);
  const { waiting, open, sections } = useFileComments(comments, path);
  const lines = useMemo(() => {
    if (path === null) return [];
    const all = changes.map((change) => change.hunks ?? []);
    const other = section === "staged" ? sections?.unstaged : sections?.staged;
    const belongs = (comment: OpenComment) =>
      !section ||
      !other ||
      (comment.section ?? "unstaged") === section ||
      !placeComments([comment], [other]).size;
    const written = placeComments(
      waiting.filter((comment) => comment.id !== open?.id && belongs(comment)),
      all,
    );
    const writing = placeComments(open && belongs(open) ? [open] : [], all);
    return changes.map((_, change): LineComments => ({
      choose: ({ hunk, row, ...line }) =>
        comments.open(path, { ...line, section, at: placeKey(change, hunk, row) }),
      below: (hunk, row) => {
        const at = placeKey(change, hunk, row);
        return (
          <>
            {written.get(at)?.map((comment) => (
              <Waiting key={comment.id} comment={comment} comments={comments} />
            ))}
            {writing.get(at)?.map((own) => (
              <Editor key={`${own.id}:${own.at}`} open={own} comments={comments} />
            ))}
          </>
        );
      },
    }));
  }, [changes, waiting, open, comments, path, section, sections]);
  return (
    <div className="@container flex flex-col gap-1">
      {changes.map((change, index) =>
        change.hunks ? (
          <DiffView
            key={index}
            match={match?.change === index ? match : undefined}
            path={file}
            hunks={change.hunks}
            linesOmitted={change.linesOmitted}
            wrap={wrap}
            split={split}
            comments={lines[index]}
          />
        ) : (
          <div key={index}>{change.instead}</div>
        ),
      )}
    </div>
  );
}
