import { errorCode } from "@whaleshark/protocol";
import { record, text } from "./forge-github-fields.ts";
import {
  count,
  invalid,
  issueSummary,
  label,
  milestone,
  number,
  person,
} from "./forge-github-map.ts";
import { MethodError } from "./method-error.ts";

type Item = Record<string, unknown>;

export function checkedItem(value: unknown, path: string, expected?: number, allowPull = false) {
  const data = record(value);
  const repository = data.repository_url;
  if (
    typeof repository !== "string" ||
    repository.toLowerCase() !== ("https://api.github.com/" + path).toLowerCase() ||
    (expected !== undefined && data.number !== expected) ||
    (!allowPull && "pull_request" in data)
  )
    throw new MethodError(
      errorCode.notFound,
      allowPull
        ? "GitHub has no such issue or pull request in this repository."
        : "GitHub has no such issue in this repository.",
    );
  return { data, number: number(data.number) };
}

export function issueId(data: Item) {
  return count(data.id) || invalid();
}

export function subIssues(data: Item) {
  const { total, completed } = record(data.sub_issues_summary);
  return { total: count(total), completed: count(completed) };
}

function list(value: unknown) {
  if (!Array.isArray(value)) invalid();
  return value.map(record);
}

function upper(value: unknown) {
  return typeof value === "string" ? value.toUpperCase() : invalid();
}

function milestoneFields(value: unknown) {
  const item = record(value);
  return { ...item, state: upper(item.state), dueOn: item.due_on };
}

export function issueMilestone(data: Item) {
  return data.milestone === null ? null : milestone(milestoneFields(data.milestone));
}

export function summary(data: Item) {
  const labels = list(data.labels);
  const assignees = list(data.assignees);
  return issueSummary({
    number: data.number,
    title: data.title,
    state: upper(data.state),
    url: data.html_url,
    stateReason: typeof data.state_reason === "string" ? upper(data.state_reason) : null,
    createdAt: data.created_at,
    updatedAt: data.updated_at,
    author: data.user,
    comments: { totalCount: data.comments },
    subIssuesSummary: data.sub_issues_summary,
    labels: { nodes: labels.slice(0, 20), totalCount: labels.length },
    assignees: { nodes: assignees.slice(0, 10), totalCount: assignees.length },
    milestone: data.milestone == null ? null : milestoneFields(data.milestone),
  });
}

type Metadata = { labels?: string[]; assignees?: string[]; milestone?: number | null };

function matches(values: unknown, field: string, expected: string[]) {
  if (!Array.isArray(values) || values.length !== expected.length) return false;
  const remaining = new Set(expected.map((value) => value.toLowerCase()));
  for (const value of values) {
    const name = record(value)[field];
    if (typeof name !== "string" || !remaining.delete(name.toLowerCase())) return false;
  }
  return remaining.size === 0;
}

export function metadataFailure(data: Item, input: Metadata) {
  const missing: string[] = [];
  if (input.labels && !matches(data.labels, "name", input.labels)) missing.push("labels");
  if (input.assignees && !matches(data.assignees, "login", input.assignees))
    missing.push("assignees");
  if (
    input.milestone !== undefined &&
    (data.milestone == null ? null : record(data.milestone).number) !== input.milestone
  )
    missing.push("milestone");
  if (missing.length) return "GitHub did not apply the requested " + missing.join(", ") + ".";
}

export function issueLabels(data: Item) {
  return list(data.labels).map(label);
}

export function issueAssignees(data: Item) {
  return list(data.assignees).map(person);
}

export function commentSubject(data: Item) {
  const id = data.node_id;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_=-]{1,200}$/.test(id) || text(id, 200) !== id)
    invalid();
  return id;
}
