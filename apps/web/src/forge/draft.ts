import {
  forgeCommentText,
  maxForgeCommentLength,
  methods,
  type ForgeIssue,
} from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import type { ForgeSource, Reply, Request } from "./source";

export type Form =
  | "createIssue"
  | "editIssue"
  | "addComment"
  | "setLabels"
  | "setAssignees"
  | "setMilestone"
  | "addSubIssue"
  | "setIssueState";

export interface Draft {
  title: string;
  body: string;
  editedBeforeCut?: boolean;
  labels: string[];
  assignees: string[];
  label: string;
  assignee: string;
  milestone: string;
  complete: boolean;
  related: string;
  reason: "completed" | "not-planned" | "duplicate";
}

export function initial(form: Form, issue?: ForgeIssue): Draft {
  const edit = form === "editIssue" && issue;
  return {
    title: edit ? edit.title : "",
    body: edit ? edit.body : "",
    labels:
      form === "setLabels" && issue && !issue.labelsMore ? issue.labels.map((l) => l.name) : [],
    assignees:
      form === "setAssignees" && issue && !issue.assigneesMore
        ? issue.assignees.map((a) => a.login)
        : [],
    label: "",
    assignee: "",
    milestone: form === "setMilestone" && issue?.milestone ? String(issue.milestone.number) : "",
    complete: false,
    related: "",
    reason: "completed",
  };
}

export function posted(draft: Draft): Draft {
  return { ...draft, body: "" };
}

type TextVersion = Pick<ForgeIssue, "title" | "body" | "cut">;
export function rebase<T extends Pick<Draft, "title" | "body" | "editedBeforeCut">>(
  draft: T,
  before: TextVersion,
  after: TextVersion,
): T {
  const edited = before.cut ? draft.editedBeforeCut : draft.body !== before.body;
  return {
    ...draft,
    editedBeforeCut: after.cut && edited,
    title: draft.title === before.title ? after.title : draft.title,
    body: edited ? draft.body : after.body,
  };
}

type Send = (
  forge: ForgeSource,
  checks: Pick<Request<"createIssue">, "repository" | "login">,
) => Promise<Outcome<Reply<Form>>>;

function validNumber(value: string) {
  return (
    /^[0-9]+$/.test(value) &&
    methods["forge.issue"].params.shape.number.safeParse(Number(value)).success
  );
}

function distinct(values: string[]) {
  return new Set(values.map((v) => v.toLowerCase())).size === values.length;
}

export function prepare(form: Form, draft: Draft, issue?: ForgeIssue): string | Send {
  const { body, labels, assignees, related, reason } = draft;
  const title = draft.title.trim();
  const milestone = draft.milestone === "" ? null : Number(draft.milestone);
  const creating = form === "createIssue";
  if (creating || form === "editIssue") {
    if (
      (creating || draft.title !== issue?.title) &&
      (!title ||
        /[\0\r\n\u0085\u2028\u2029]/u.test(draft.title) ||
        Array.from(draft.title).length > 256)
    )
      return "Enter a non-blank title on one line of at most 256 characters without NUL.";
    if (
      (creating || body !== issue?.body) &&
      (body.includes("\0") || Array.from(body).length > 65536)
    )
      return "The body may contain at most 65,536 characters and no NUL.";
  }
  if (form === "addComment" || (form === "setIssueState" && body)) {
    if (issue && !issue.viewer.canComment) return "You cannot comment on this issue.";
    if (Array.from(body).length > maxForgeCommentLength) return "The comment is too long.";
    if (/[\p{Cs}]|(?![\t\r\n])\p{Cc}/u.test(body))
      return "Use valid Unicode without controls except tabs and line breaks.";
    if (!forgeCommentText(body).trim()) return "Enter a comment apart from the footer.";
  }
  if (creating || form === "setLabels") {
    if (draft.label) return "Add the label or clear the label search.";
    if (
      labels.length > 50 ||
      !distinct(labels) ||
      labels.some((v) => !v.trim() || v.includes("\0") || Array.from(v).length > 100)
    )
      return "Choose up to 50 distinct non-blank labels, each up to 100 characters without NUL.";
    if (issue?.labelsMore && !draft.complete)
      return "Confirm the complete replacement of all labels.";
  }
  if (creating || form === "setAssignees") {
    if (draft.assignee) return "Add the assignee or clear the assignee search.";
    if (
      assignees.length > 10 ||
      !distinct(assignees) ||
      assignees.some((v) => !v.trim() || /\p{Cc}/u.test(v) || Array.from(v).length > 39)
    )
      return "Choose up to 10 distinct logins, each 1 to 39 characters without controls.";
    if (issue?.assigneesMore && !draft.complete)
      return "Confirm the complete replacement of all assignees.";
  }
  if ((creating || form === "setMilestone") && milestone !== null && !validNumber(draft.milestone))
    return "Enter a milestone number from 1 to 2,147,483,647 or leave it empty.";
  const duplicate = form === "setIssueState" && reason === "duplicate";
  if ((creating && related) || form === "addSubIssue" || duplicate) {
    if (!validNumber(related)) return "Choose an issue from the search results.";
    if (Number(related) === issue?.number) return "Choose a different issue.";
  }
  if (creating)
    return (forge, checks) =>
      forge.createIssue({
        ...checks,
        title,
        body,
        labels,
        assignees,
        milestone,
        parent: related ? Number(related) : null,
      });
  if (!issue) return "Load the issue again.";
  const { number, updatedAt: expectedUpdatedAt } = issue;
  switch (form) {
    case "editIssue": {
      const changeTitle = draft.title !== issue.title && title !== issue.title;
      const changeBody = body !== issue.body;
      if ((changeBody || draft.editedBeforeCut) && issue.cut)
        return "The body was cut short. Only the title can be edited.";
      if (!changeTitle && !changeBody) return "Change the title or body to save.";
      return (forge, checks) =>
        forge.editIssue({
          ...checks,
          number,
          expectedUpdatedAt,
          ...(changeTitle && { title }),
          ...(changeBody && { body }),
        });
    }
    case "addComment":
      return (forge, checks) => forge.addComment({ ...checks, number, body });
    case "setIssueState":
      return (forge, checks) =>
        forge.setIssueState({
          ...checks,
          number,
          state: "closed",
          reason,
          ...(duplicate && { duplicateOf: Number(related) }),
          ...(body && { comment: body }),
        });
    case "setLabels":
      return (forge, checks) => forge.setLabels({ ...checks, number, expectedUpdatedAt, labels });
    case "setAssignees":
      return (forge, checks) =>
        forge.setAssignees({ ...checks, number, expectedUpdatedAt, assignees });
    case "setMilestone":
      return (forge, checks) =>
        forge.setMilestone({ ...checks, number, expectedUpdatedAt, milestone });
    case "addSubIssue":
      return (forge, checks) => forge.addSubIssue({ ...checks, number, child: Number(related) });
  }
}
