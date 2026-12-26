import { methods, type ForgePullRequest } from "@whaleshark/protocol";
import type { LineSelection } from "../diff";
import type { ForgeSource, Request } from "./source";
import { rebase } from "./draft";

export type Method = Request<"merge">["method"];
export type PullForm =
  | "pullComment"
  | "revertPullRequest"
  | "editPullRequest"
  | "review"
  | "lineComment"
  | `reply:${string}`
  | "merge"
  | "setAutoMerge";
type Pending = Request<"review">["comments"][number] & { commit: string; base: string };
export interface PullDraft {
  title: string;
  body: string;
  asDraft?: boolean;
  editedBeforeCut?: boolean;
  event: Request<"review">["event"];
  comments: Pending[];
  anchor?: LineSelection;
  method?: Method;
}
export interface PullEdit {
  form: PullForm;
  pull: Pick<
    ForgePullRequest,
    "number" | "title" | "body" | "cut" | "updatedAt" | "headCommit" | "base"
  >;
  draft: PullDraft;
  conflict?: boolean;
  retired?: Set<string>;
  submittedLines?: Set<string>;
}

function version({ number, title, body, cut, updatedAt, headCommit, base }: ForgePullRequest) {
  return { number, title, body, cut, updatedAt, headCommit, base };
}
export function newPullEdit(
  form: PullForm,
  p: ForgePullRequest,
  method?: Method,
  anchor?: LineSelection,
): PullEdit {
  const edit = form === "editPullRequest";
  const revert = form === "revertPullRequest";
  const title = `Revert "${p.title}"`;
  const revertTitle =
    Array.from(title).length <= 256 && !/[\0\r\n\u0085\u2028\u2029]/u.test(title)
      ? title
      : `Revert #${p.number}`;
  return {
    form,
    pull: version(p),
    draft: {
      title: edit ? p.title : revert ? revertTitle : "",
      body: edit ? p.body : revert ? `Reverts #${p.number}.` : "",
      event: "comment",
      comments: [],
      method,
      anchor,
    },
  };
}
export function pullTerms(p: ForgePullRequest) {
  return JSON.stringify([
    p.title,
    p.body,
    p.updatedAt,
    p.headCommit,
    p.base,
    p.state,
    p.mergeable,
    p.autoMerge,
    p.mergeMethods,
    p.viewer,
    p.requestedReviewers,
    p.requestedTeams,
    p.locked,
    p.cut,
    p.commits.find((c) => c.id === p.headCommit)?.headline,
    p.threads.map((t) => [t.id, t.canResolve, t.canReply, t.resolved]),
  ]);
}
export function compare(edit: PullEdit, p: ForgePullRequest) {
  const { form, pull, draft } = edit;
  if (
    form === "editPullRequest" &&
    (pull.updatedAt !== p.updatedAt ||
      pull.cut !== p.cut ||
      pull.title !== p.title ||
      pull.body !== p.body)
  )
    return true;
  if (
    (form === "merge" || form === "setAutoMerge") &&
    draft.method &&
    !p.mergeMethods.includes(draft.method)
  )
    return true;
  return (
    !!edit.conflict ||
    (["merge", "setAutoMerge", "lineComment", "review"].includes(form) &&
      (pull.headCommit !== p.headCommit || pull.base !== p.base))
  );
}
export function latest(edit: PullEdit, p: ForgePullRequest, anchor?: LineSelection): PullEdit {
  const { form, draft, pull } = edit;
  const next =
    form === "editPullRequest"
      ? rebase(draft, pull, p)
      : form === "lineComment"
        ? { ...draft, anchor }
        : form === "merge" || form === "setAutoMerge"
          ? { ...draft, method: undefined }
          : draft;
  return { ...edit, conflict: false, pull: version(p), draft: next };
}

type Destination = Pick<Request<"review">, "repository" | "login" | "number">;
export function pullRequestFor(
  edit: PullEdit,
  p: ForgePullRequest,
  destination: Destination,
  project: string,
) {
  const { form, draft, pull } = edit;
  const { body, title, event, comments, anchor, method } = draft;
  const commit = pull.headCommit;
  function check<
    K extends
      | "addComment"
      | "revertPullRequest"
      | "editPullRequest"
      | "lineComment"
      | "review"
      | "reply"
      | "merge"
      | "setAutoMerge",
  >(kind: K, params: Request<K>) {
    if (!methods[`forge.${kind}`].params.safeParse({ ...params, target: { project } }).success)
      return;
    const trimmed =
      "title" in params && typeof params.title === "string"
        ? { ...params, title: params.title.trim() }
        : params;
    return { kind, params: trimmed, send: (forge: ForgeSource) => forge[kind](trimmed) };
  }
  if (retired(edit) || compare(edit, p)) return;
  switch (form) {
    case "pullComment":
      return check("addComment", { ...destination, body });
    case "revertPullRequest":
      if (p.state !== "merged" || !p.viewer.canRevert) return;
      return check(form, { ...destination, title, body, draft: !!draft.asDraft });
    case "editPullRequest": {
      const changed = title !== pull.title && title.trim() !== pull.title;
      const description = body !== pull.body;
      if (!p.viewer.canEdit || (pull.cut && (description || draft.editedBeforeCut))) return;
      return check(form, {
        ...destination,
        expectedUpdatedAt: pull.updatedAt,
        ...(changed && { title }),
        ...(description && { body }),
      });
    }
    case "review":
      if (
        (event !== "comment" && !p.viewer.canReview) ||
        comments.some((c) => submittedLine(edit, c) || c.commit !== commit || c.base !== p.base)
      )
        return;
      return check(form, {
        ...destination,
        body,
        commit,
        event,
        comments: comments.map(({ path, side, line, startLine, body }) => ({
          path,
          side,
          line,
          ...(startLine !== undefined && { startLine }),
          body,
        })),
      });
    case "lineComment":
      if (!anchor) return;
      return check(form, { ...destination, ...anchor, commit, body });
    case "merge":
    case "setAutoMerge": {
      if (!method || !p.viewer.canMerge || !p.mergeMethods.includes(method) || p.state !== "open")
        return;
      const choice = { ...destination, method, expectedHead: commit };
      if (form === "setAutoMerge") {
        if (p.autoMerge || p.mergeable === "clean") return;
        return check(form, { ...choice, enabled: true });
      }
      return check(form, {
        ...choice,
        expectedBase: p.base,
        ...(method !== "rebase" && title && { title }),
        ...(method !== "rebase" && body && { message: body }),
      });
    }
    default: {
      const thread = form.slice("reply:".length);
      if (!p.threads.some((t) => t.id === thread && t.canReply)) return;
      return check("reply", { ...destination, thread, body });
    }
  }
}

export function canStage(review: PullEdit | undefined, p: ForgePullRequest) {
  return (
    !review ||
    (!retired(review) &&
      review.pull.headCommit === p.headCommit &&
      review.pull.base === p.base &&
      review.draft.comments.length < 50)
  );
}

function coordinates(line: LineSelection) {
  return [line.path, line.side, line.startLine, line.line];
}
export function matchesSelection(edit: PullEdit, selection?: LineSelection) {
  return (
    edit.form !== "lineComment" ||
    !!(
      selection &&
      edit.draft.anchor &&
      JSON.stringify(coordinates(selection)) === JSON.stringify(coordinates(edit.draft.anchor))
    )
  );
}
function pendingValue(comment: Pending) {
  return [comment.commit, comment.base, ...coordinates(comment), comment.body];
}
export function submission(edit: PullEdit) {
  const { form, draft, pull } = edit;
  const { title, body, event, comments, anchor, method } = draft;
  switch (form) {
    case "lineComment":
      return JSON.stringify([pull.headCommit, anchor && coordinates(anchor), body]);
    case "review":
      return JSON.stringify([pull.headCommit, event, body, comments.map(pendingValue)]);
    case "revertPullRequest":
      return JSON.stringify([title.trim(), body, !!draft.asDraft]);
    case "editPullRequest":
      return JSON.stringify([pull.updatedAt, title.trim(), body]);
    case "merge":
      return JSON.stringify([
        pull.headCommit,
        method,
        ...(method === "rebase" ? [] : [title.trim(), body]),
      ]);
    case "setAutoMerge":
      return JSON.stringify([pull.headCommit, method]);
    default:
      return body;
  }
}
export function retired(edit: PullEdit) {
  return edit.retired?.has(submission(edit)) ?? false;
}
export function submittedLine(edit: PullEdit, comment: Pending) {
  return edit.submittedLines?.has(JSON.stringify(pendingValue(comment))) ?? false;
}
export function retireSubmission(latest: PullEdit, sent: PullEdit, uncertain: boolean) {
  (latest.retired ??= new Set()).add(submission(sent));
  if (sent.form !== "review") return;
  const submitted = (latest.submittedLines ??= new Set());
  for (const comment of sent.draft.comments) submitted.add(JSON.stringify(pendingValue(comment)));
  if (!uncertain) {
    latest.draft = {
      ...latest.draft,
      comments: latest.draft.comments.filter((c) => !submittedLine(latest, c)),
    };
  }
}
