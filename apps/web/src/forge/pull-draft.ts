import { methods, type ForgePullRequest } from "@whaleshark/protocol";
import type { LineSelection } from "../diff/DiffView";
import type { ForgeSource, Request } from "./source";
import { rebase } from "./draft";

export type Method = Request<"merge">["method"];
export type PullForm =
  | "pullComment"
  | "editPullRequest"
  | "review"
  | "lineComment"
  | `reply:${string}`
  | "merge"
  | "setAutoMerge";
type Pending = Request<"review">["comments"][number] & { commit: string; uncertain?: boolean };
export interface PullDraft {
  title: string;
  body: string;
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
  retired?: boolean;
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
  return {
    form,
    pull: version(p),
    draft: {
      title: edit ? p.title : "",
      body: edit ? p.body : "",
      event: "comment",
      comments: [],
      method,
      anchor,
    },
  };
}
export function pullTerms(p: ForgePullRequest) {
  return JSON.stringify([
    p.updatedAt,
    p.headCommit,
    p.base,
    p.state,
    p.mergeable,
    p.autoMerge,
    p.mergeMethods,
    p.viewer,
    p.locked,
    p.cut,
    p.commits.find((c) => c.id === p.headCommit)?.headline,
    p.threads.map((t) => [t.id, t.canResolve, t.canReply, t.resolved]),
  ]);
}
export function compare(edit: PullEdit, p: ForgePullRequest) {
  const { form, pull, draft } = edit;
  if (form === "editPullRequest" && (pull.updatedAt !== p.updatedAt || pull.cut !== p.cut))
    return true;
  if (
    (form === "merge" || form === "setAutoMerge") &&
    (pull.base !== p.base || (draft.method && !p.mergeMethods.includes(draft.method)))
  )
    return true;
  return (
    !!edit.conflict ||
    (["merge", "setAutoMerge", "lineComment", "review"].includes(form) &&
      pull.headCommit !== p.headCommit)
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
  if (edit.retired || compare(edit, p)) return;
  switch (form) {
    case "pullComment":
      return check("addComment", { ...destination, body });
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
        comments.some((c) => c.uncertain || c.commit !== commit)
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

export function canStage(review: PullEdit | undefined, head: string) {
  return (
    !review ||
    (!review.retired && review.pull.headCommit === head && review.draft.comments.length < 50)
  );
}
