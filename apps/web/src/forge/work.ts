import type { ForgeIssue } from "@whaleshark/protocol";
import type { Failure } from "../sessions/project-actions";
import type { Draft, Form } from "./draft";
import type { ForgeView } from "./navigation";

export interface Editing {
  form: Form;
  draft: Draft;
  original?: ForgeIssue;
  conflict?: boolean;
  retired?: boolean;
}

export interface Work {
  drafts: Map<Form, Editing>;
  pending?: Promise<void>;
  notice?: string;
  stale?: boolean;
}

export function projectWork() {
  return new Map<string, Work>();
}
export const createdNotices = new WeakMap<ForgeView, string>();

export function remember(work: ReturnType<typeof projectWork>, key: string, edit: Editing) {
  const target = work.get(key)!;
  if (!target.drafts.has(edit.form)) {
    let count = 0;
    for (const entry of work.values()) count += entry.drafts.size;
    if (count >= 32) return false;
  }
  target.drafts.set(edit.form, edit);
  return true;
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
      "Edited the issue.",
      "Changed the issue state.",
      "GitHub accepted the request.",
      "GitHub accepted the cancellation.",
      "GitHub accepted the rerun.",
    ].some((prefix) => outcome.startsWith(prefix));
  const uncertain =
    !confirmed && (code === "uncertain" || outcome.startsWith("The change may have happened."));
  const blocked =
    confirmed ||
    uncertain ||
    code === "forge_rate_limited" ||
    code === "forge_signed_out" ||
    code === "forge_unavailable";
  return {
    confirmed,
    uncertain,
    commented,
    blocked,
    conflict: !blocked && code === "forge_conflict",
  };
}
