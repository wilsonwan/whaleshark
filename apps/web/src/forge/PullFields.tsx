import type { ForgePullRequest } from "@whaleshark/protocol";
import type { LineSelection } from "../diff";
import { PathText } from "../git/PathText";
import { Button } from "../ui/Button";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/SearchSelect";
import { BodyField, TitleField } from "./Fields";
import {
  submittedLine,
  matchesSelection,
  retired,
  compare,
  latest,
  type PullEdit,
  type PullDraft,
} from "./pull-draft";

export function Place({ anchor }: { anchor: LineSelection }) {
  return (
    <>
      <PathText text={anchor.path} /> {anchor.side}{" "}
      {anchor.startLine ? `lines ${anchor.startLine}–${anchor.line}` : `line ${anchor.line}`}
    </>
  );
}

export function PullFields({
  edit,
  p,
  selection,
  seen,
  save,
  disabled,
}: {
  edit: PullEdit;
  p: ForgePullRequest;
  selection?: LineSelection;
  seen: boolean;
  save: (next: PullEdit) => void;
  disabled: boolean;
}) {
  const { draft, form, pull } = edit;
  const { method, body, title, event, comments, anchor } = draft;
  const change = (values: Partial<PullDraft>) => save({ ...edit, draft: { ...draft, ...values } });
  const merge = form === "merge";
  const auto = form === "setAutoMerge";
  const editing = form === "editPullRequest";
  const review = form === "review";
  const line = form === "lineComment";
  const reply = form.startsWith("reply:");
  const moved = p.headCommit !== pull.headCommit || p.base !== pull.base;
  const cut = editing && pull.cut;
  const showTitle = editing || (merge && method && method !== "rebase");
  return (
    <>
      {(merge || auto) && (
        <>
          {auto && <p>GitHub may merge this pull request when its rules allow.</p>}
          <Select
            aria-label="Merge method"
            placeholder="Choose a method"
            items={p.mergeMethods.map((value) => ({ value, label: value }))}
            value={method && p.mergeMethods.includes(method) ? method : null}
            onValueChange={(method) => change({ method })}
          />
        </>
      )}
      {(review || line || merge || auto) && (
        <p>
          <Revealed controls text={"Head " + pull.headCommit} />
        </p>
      )}
      {reply && (
        <p>
          <Revealed controls text={"Reply to thread " + form.slice(6)} />
        </p>
      )}
      {anchor && (
        <p>
          <Place anchor={anchor} />
        </p>
      )}
      {showTitle && <TitleField title={title} change={(title) => change({ title })} />}
      {review && (
        <RadioGroup
          aria-label="Review event"
          options={[
            { value: "comment", label: "Comment" },
            ...(p.viewer.canReview
              ? [
                  { value: "approve" as const, label: "Approve" },
                  { value: "request-changes" as const, label: "Request changes" },
                ]
              : []),
          ]}
          value={event}
          onValueChange={(event) => change({ event })}
        />
      )}
      {!auto && (!merge || showTitle) && (
        <BodyField
          comment={!editing && !merge}
          cut={cut}
          readOnly={cut}
          label={
            review
              ? "Review body"
              : merge
                ? "Merge message"
                : editing
                  ? "Body"
                  : reply
                    ? "Reply"
                    : line
                      ? "Line comment"
                      : "Comment"
          }
          body={body}
          change={(body) => change({ body })}
        />
      )}
      {review &&
        comments.map((comment, i) => {
          const replace = (next: typeof comment) =>
            change({ comments: comments.map((c, j) => (i === j ? next : c)) });
          return (
            <fieldset key={i}>
              <legend>
                Pending comment {i + 1} · <Place anchor={comment} /> ·{" "}
                <Revealed controls text={comment.commit} />
              </legend>
              <BodyField
                label={"Pending comment " + (i + 1)}
                body={comment.body}
                comment
                change={(body) => replace({ ...comment, body })}
              />
              {submittedLine(edit, comment) && (
                <p role="status">
                  This comment may have posted. Check it before editing or discarding it.
                </p>
              )}
              {(comment.commit !== p.headCommit || comment.base !== p.base) && (
                <Button
                  disabled={disabled || !selection}
                  onClick={() =>
                    selection &&
                    replace({
                      ...selection,
                      body: comment.body,
                      commit: p.headCommit,
                      base: p.base,
                    })
                  }
                >
                  Use selected lines for comment {i + 1}
                </Button>
              )}
              <Button
                disabled={disabled}
                onClick={() => change({ comments: comments.filter((_, j) => i !== j) })}
              >
                Discard comment {i + 1}
              </Button>
            </fieldset>
          );
        })}
      {(compare(edit, p) || !matchesSelection(edit, selection)) && (
        <>
          <p role="status">
            Compare your draft to the current version before continuing.{" "}
            {moved &&
              (review || line) &&
              "Review Files changed and select fresh lines for each line comment."}
          </p>
          {editing && (
            <p>
              <Revealed controls text={"Edited version " + pull.updatedAt + " · " + pull.title} />
            </p>
          )}
          <Button
            disabled={disabled || (line && !selection) || (review && moved && !seen)}
            onClick={() => save(latest(edit, p, selection ?? anchor))}
          >
            {line ? "Use selected lines" : "Use latest version"}
          </Button>
        </>
      )}
      {retired(edit) && (
        <p role="status">Check the latest version and edit this draft before submitting again.</p>
      )}
    </>
  );
}
