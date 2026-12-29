import { count } from "../ui/count";
import { reachOf, type ApprovalDetails, type RequestDetails, type RequestRecord } from "./model";
import { scopesOf, type Scope } from "./reach";

/** A request at its place in the conversation. `rev` says when it last changed, in places. */
export type PlacedRequest = RequestRecord & { request: string; seq: number; rev: number };
export type PlacedApproval = PlacedRequest & { details: ApprovalDetails };

export type FilesKind = "reads" | "edits";

/** What the request does with files when it does nothing else, as the server said. */
export function filesKind(details: RequestDetails): FilesKind | null {
  if (details.kind !== "approval" || details.more !== undefined) return null;
  if (details.reads !== undefined) return "reads";
  return details.edits && details.subject.kind === "edit" ? "edits" : null;
}

/** A scope that several requests offer, with the choice of each by the request's place. */
export interface SharedScope extends Omit<Scope, "choice"> {
  choices: readonly string[];
  /** Whether it reaches further than this one time. */
  lasts: boolean;
}

/** How far one yes to all of the requests may reach: only what each of them offers. */
export function sharedScopes(approvals: readonly ApprovalDetails[]): readonly SharedScope[] {
  const [first = [], ...rest] = approvals.map(({ choices }) => scopesOf(choices) ?? []);
  return first.flatMap(({ choice, words, button }) => {
    const reach = reachOf(choice);
    const others = rest.map(
      (scopes, index) =>
        scopes.find((scope) => {
          if (scope.words !== words || reachOf(scope.choice) !== reach) return false;
          if (reach !== "session") return true;
          return (
            scope.choice.words === choice.words &&
            scope.choice.label === choice.label &&
            approvals[index + 1]!.reason === approvals[0]!.reason
          );
        })?.choice.id,
    );
    return others.every((id) => id !== undefined)
      ? [{ words, button, choices: [choice.id, ...others], lasts: reach !== "once" }]
      : [];
  });
}

const hasOneRefusal = ({ choices }: ApprovalDetails) =>
  choices.filter((choice) => !choice.allows).length === 1;

const canJoin = (approvals: readonly ApprovalDetails[]) =>
  approvals.every(hasOneRefusal) && sharedScopes(approvals).length > 0;

/**
  The open requests that are asked as one with the request `oldest`: they do the same with files,
  and one yes can go to all. Fewer than two are none.
*/
export function waitingTogether<T extends PlacedRequest>(
  items: readonly T[],
  oldest: string,
): ReadonlyArray<T & PlacedApproval> {
  const first = items.find((item) => item.request === oldest);
  const kind = first?.outcome === "open" ? filesKind(first.details) : null;
  if (!first || !kind) return [];
  const group = [first as T & PlacedApproval];
  for (const item of items) {
    if (item === first || item.outcome !== "open" || filesKind(item.details) !== kind) continue;
    const next = [...group, item as T & PlacedApproval];
    if (canJoin(next.map(({ details }) => details))) group.push(next.at(-1)!);
  }
  return group.length > 1 ? group.toSorted((a, b) => a.seq - b.seq) : [];
}

const pathsOf = ({ reads, subject }: ApprovalDetails): readonly string[] =>
  reads !== undefined
    ? [reads]
    : subject.kind === "edit"
      ? subject.changes.map(({ path }) => path)
      : [];

const countFiles = (approvals: readonly ApprovalDetails[]) =>
  new Set(approvals.flatMap(pathsOf)).size;

const someFiles = (files: number) => (files === 1 ? "this file" : `${count(files)} files`);

/** What the requests ask, as one question. */
export function togetherTitle(approvals: readonly ApprovalDetails[]): string {
  const verb = approvals.some(({ reads }) => reads !== undefined) ? "Read" : "Edit";
  const where = approvals.every(({ outside }) => outside) ? " outside the folder" : "";
  return `${verb} ${someFiles(countFiles(approvals))}${where}?`;
}

/** The file's name, and the folder it is in when the path says one. */
export function pathParts(path: string): { name: string; folder: string } {
  const at = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (at === -1 || at === path.length - 1) return { name: path, folder: "" };
  return { name: path.slice(at + 1), folder: path.slice(0, at || 1) };
}

/** What a request is about in few words: a file's name, or how many files there are. */
export function filesNamed(details: ApprovalDetails): { name: string; folder: string } {
  const paths = pathsOf(details);
  return paths.length === 1
    ? pathParts(paths[0]!)
    : { name: `${count(paths.length)} files`, folder: "" };
}

const closedAs = ({ outcome, details }: PlacedRequest) => {
  const kind = filesKind(details);
  return kind && (outcome === "answered" || outcome === "cancelled") ? `${kind} ${outcome}` : null;
};

/**
  Puts closed requests about files in groups: those that waited at the same time, did the same and
  ended the same way. A request that was alone is not in the result.
*/
export function closedTogether<T extends PlacedRequest>(
  items: readonly T[],
): ReadonlyArray<ReadonlyArray<T & PlacedApproval>> {
  const groups: Array<Array<T & PlacedApproval>> = [];
  const latest = new Map<string, { group: Array<T & PlacedApproval>; until: number }>();
  for (const item of items) {
    const key = closedAs(item);
    if (!key) continue;
    const approval = item as T & PlacedApproval;
    const held = latest.get(key);
    if (held && item.seq < held.until) {
      held.group.push(approval);
      held.until = Math.max(held.until, item.rev);
    } else {
      const group = [approval];
      groups.push(group);
      latest.set(key, { group, until: item.rev });
    }
  }
  return groups.filter((group) => group.length > 1);
}

/** Whether the person allowed the request. Null when it ended without an answer. */
export const allowedOf = (item: PlacedRequest): boolean | null =>
  "choice" in item ? item.choice.allows : null;

export function allowedForSession(record: RequestRecord) {
  if (!("choice" in record) || !record.choice.allows) return false;
  const selected = record.details.choices.filter(
    (c) => c.allows && c.label === record.choice.label,
  );
  return selected.length === 1 && selected[0]!.reach === "session";
}

/** How requests that were asked as one ended, as one sentence. */
export function endedTogetherWords(group: readonly PlacedApproval[]): string {
  const doing = filesKind(group[0]!.details) === "reads" ? "reading" : "editing";
  const filesOf = (allows: boolean | null) =>
    countFiles(group.filter((item) => allowedOf(item) === allows).map(({ details }) => details));
  const files = (size: number) => (size === 1 ? "1 file" : `${count(size)} files`);
  if (group[0]!.outcome === "cancelled")
    return `The requests about ${doing} ${files(filesOf(null))} ended without an answer`;
  const [allowed, denied] = [filesOf(true), filesOf(false)];
  const instead = group.flatMap((item) => ("instead" in item && item.instead) || []).at(-1);
  const end = instead ? `: “${instead}”` : "";
  if (!allowed) return `You denied ${doing} ${files(denied)}${end}`;
  const duration = group.every((item) => !allowedOf(item) || allowedForSession(item))
    ? " for this session"
    : "";
  const rest = denied ? ` and denied ${count(denied)}` : "";
  return `You allowed ${doing} ${files(allowed)}${duration}${rest}${end}`;
}
