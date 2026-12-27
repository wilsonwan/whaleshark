import type { Method, PullEdit } from "./pull-draft";
import type { ForgeIssue } from "@whaleshark/protocol";
import type { Failure } from "../sessions";
import type { Draft, Form } from "./draft";
import type { ForgeView } from "./navigation";

export interface Editing {
  form: Form;
  draft: Draft;
  original?: ForgeIssue;
  conflict?: boolean;
  retired?: boolean;
}

export type Edit = Editing | PullEdit;
export interface Work {
  drafts: Map<Edit["form"], Edit>;
  pending?: Promise<void>;
  head?: string;
  reviewed?: {
    base: string;
    paths: Map<string, { commit: string; blob?: string; deleted: boolean }>;
  };
  notice?: string;
  stale?: boolean;
}

export function hasPendingComments(work: Work | undefined) {
  const review = work?.drafts.get("review");
  return review?.form === "review" && review.draft.comments.length > 0;
}

export function projectWork() {
  return Object.assign(new Map<string, Work>(), { methods: new Map<string, Method>() });
}
export const createdNotices = new WeakMap<ForgeView, string>();

export function remember(work: ReturnType<typeof projectWork>, key: string, edit: Edit) {
  const target = work.get(key)!;
  if (!target.drafts.has(edit.form)) {
    let count = 0;
    for (const entry of work.values()) count += entry.drafts.size;
    if (count >= 32) return false;
  }
  target.drafts.set(edit.form, edit);
  return true;
}

/** Whether something was written in the form and not sent. */
export function textWaits(work: Work, form: Edit["form"]) {
  return !!work.drafts.get(form)?.draft.body.trim();
}

export function advice({ code, message }: Failure) {
  const help: Record<string, string> = {
    uncertain: "The change may have happened. Check before trying again.",
    forge_conflict: "Compare your draft with the latest version before applying it.",
    forge_no_permission: "Check your permissions.",
    forge_rate_limited: "Wait for the rate limit to reset before loading again.",
    forge_signed_out: "Sign in and load again.",
    forge_unavailable: "Check GitHub access and load again.",
    not_found: "Check that the item still exists.",
    invalid_params: "Check the values and try again.",
  };
  return [message, help[code ?? ""]].filter(Boolean).join(" ");
}

export function classifyFailure({ code, message }: Failure) {
  const commented = message.startsWith("Commented. ");
  const outcome = commented ? message.slice("Commented. ".length) : message;
  const confirmed =
    /^Created issue #[1-9][0-9]*\./.test(outcome) ||
    [
      "Posted the line comment.",
      "Edited the issue.",
      "Changed the issue state.",
      "GitHub accepted the request.",
      "GitHub accepted the cancellation.",
      "GitHub accepted the rerun.",
    ].some((prefix) => outcome.startsWith(prefix));
  const uncertain =
    !confirmed &&
    (code === "uncertain" ||
      outcome.startsWith("The pull request may have merged.") ||
      outcome.startsWith("The change may have happened."));
  const blocked =
    confirmed ||
    uncertain ||
    message.startsWith("The repository or sign-in changed.") ||
    code === "forge_rate_limited" ||
    code === "forge_signed_out" ||
    code === "forge_unavailable";
  return {
    confirmed,
    uncertain,
    commented,
    blocked,
    conflict: code === "forge_conflict" && !confirmed && !uncertain,
  };
}
