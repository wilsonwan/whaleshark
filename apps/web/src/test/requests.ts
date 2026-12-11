import { approvalChoices, type Request, type RequestKind } from "../requests/model";

/*
  Requests for tests, one of each kind.
*/

export const choices = approvalChoices([
  { id: "once", label: "Approve once", allows: true },
  { id: "session", label: "Approve for session", allows: true },
  { id: "deny", label: "Deny", allows: false },
]);

export function approvalRequest(id = "r1", fields: Partial<Request & { kind: "approval" }> = {}) {
  return {
    id,
    kind: "approval",
    title: "Run a command",
    reason: null,
    subject: { kind: "command", command: "pnpm test" },
    choices,
    ...fields,
  } satisfies Request;
}

export function questionRequest(id = "r1") {
  return {
    id,
    kind: "question",
    questions: [
      {
        header: "Scope",
        text: "Which part first?",
        multiple: false,
        written: true,
        options: [
          { label: "Loop", description: "The reconnect loop." },
          { label: "Ports", description: null },
        ],
      },
      {
        header: null,
        text: "Which checks?",
        multiple: true,
        written: false,
        options: [
          { label: "Tests", description: null },
          { label: "Lint", description: "The linter." },
        ],
      },
    ],
  } satisfies Request;
}

export function secretRequest(id = "r1") {
  return {
    id,
    kind: "secret",
    what: "API key for staging",
    why: "To read health checks.",
  } satisfies Request;
}

export function trustRequest(id = "r1") {
  return {
    id,
    kind: "trust",
    folder: "/code/p1",
    why: "Its scripts run only in a trusted folder.",
  } satisfies Request;
}

export function requestOf(kind: RequestKind, id = "r1"): Request {
  switch (kind) {
    case "approval":
      return approvalRequest(id);
    case "question":
      return questionRequest(id);
    case "secret":
      return secretRequest(id);
    case "trust":
      return trustRequest(id);
  }
}
