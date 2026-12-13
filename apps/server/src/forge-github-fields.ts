import { boundedText, errorCode } from "@whaleshark/protocol";
import type { ForgeRepository, PullRequest } from "./forge.ts";
import { redact } from "./forge-run.ts";
import { MethodError } from "./method-error.ts";

const ownerPattern = /^[a-zA-Z0-9](?:-?[a-zA-Z0-9])*$/;
export function validOwner(owner: string) {
  return owner.length <= 39 && ownerPattern.test(owner);
}

export function validName(name: string) {
  return name !== "." && name !== ".." && /^[a-zA-Z0-9._-]{1,100}$/.test(name);
}

export function pathOf({ host, owner, name }: ForgeRepository) {
  if (host !== "github.com" || !validOwner(owner) || !validName(name)) {
    throw new MethodError(errorCode.invalidParams, "This is not a GitHub repository.");
  }
  return `repos/${owner}/${name}`;
}

export function unreadable() {
  return new MethodError(errorCode.forgeFailed, "GitHub gave an answer the server cannot read.");
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw unreadable();
  return value as Record<string, unknown>;
}

export function text(
  value: unknown,
  limit: number,
  bytes = false,
  scrub?: (value: string) => string,
) {
  if (typeof value !== "string") throw unreadable();
  const clean = scrub ? scrub(value) : value;
  let result = "";
  let size = 0;
  for (const point of redact(clean.replace(/\p{Cc}/gu, ""))) {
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

export function pullRequest(
  value: unknown,
  scrub?: (value: string) => string,
): Omit<PullRequest, "checks"> {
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
  function branch(value: unknown) {
    const name = text(value, 255, true);
    if (scrub && (value !== name || scrub(name) !== name)) throw unreadable();
    return name;
  }
  return {
    number,
    state: state === "open" ? (draft ? "draft" : "open") : merged_at ? "merged" : "closed",
    url: address(html_url),
    title: text(title, 300, false, scrub),
    head: branch(ref),
    base: branch(record(base).ref),
    headCommit: sha,
  };
}

export const loginSchema = boundedText(39).refine(
  (login) => !/\p{Cc}/u.test(login) && redact(login) === login,
);
