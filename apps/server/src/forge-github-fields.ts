import { boundedText, errorCode } from "@whaleshark/protocol";
import type { PullRequest } from "./forge.ts";
import { redact } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

export function unreadable() {
  return new MethodError(
    errorCode.forgeFailed,
    "GitHub gave a pull request the server cannot read.",
  );
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unreadable();
  return value as Record<string, unknown>;
}

export function text(value: unknown, limit: number, bytes = false) {
  if (typeof value !== "string") throw unreadable();
  let result = "";
  let size = 0;
  for (const point of redact(value.replace(/\p{Cc}/gu, ""))) {
    size += bytes ? Buffer.byteLength(point) : 1;
    if (size > limit) break;
    result += point;
  }
  return result;
}

export function address(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 4000 ||
    !/^https:\/\/[^/]/.test(value) ||
    /[\s\\\p{Cc}]/u.test(value) ||
    Array.from(value).length > 2000 ||
    redact(value) !== value
  )
    return null;
  const url = URL.parse(value);
  return url && !url.username && !url.password ? value : null;
}

export function pullRequest(value: unknown): Omit<PullRequest, "checks"> {
  const { number, state, draft, merged_at, head, base, title, html_url } = record(value);
  const { sha, ref } = record(head);
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1 ||
    (state !== "open" && state !== "closed") ||
    typeof draft !== "boolean" ||
    (merged_at !== null && typeof merged_at !== "string") ||
    typeof sha !== "string" ||
    !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$/.test(sha)
  )
    throw unreadable();
  return {
    number,
    state: state === "open" ? (draft ? "draft" : "open") : merged_at ? "merged" : "closed",
    url: address(html_url),
    title: text(title, 300),
    head: text(ref, 255, true),
    base: text(record(base).ref, 255, true),
    headCommit: sha,
  };
}

export const loginSchema = boundedText(39).refine(
  (login) => !/\p{Cc}/u.test(login) && redact(login) === login,
);
