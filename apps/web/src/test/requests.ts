import { approvalChoices, type Request, type RequestKind } from "../requests/model";

export const choices = approvalChoices([
  { id: "once", label: "Allow once", allows: true, reach: "once" },
  { id: "session", label: "Allow for this session", allows: true, reach: "session" },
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

/** An agent asks for the Android tools. */
export const toolsRequest = (id = "r1") =>
  approvalRequest(id, {
    title: "Install the Android tools on office?",
    more: "This accepts Google’s terms: https://developer.android.com/studio/terms",
    reason: "To run apps, office needs Google’s emulator.",
    subject: { kind: "tool", name: "device_install_tools", input: null },
    installs: "device-tools",
    choices: approvalChoices([
      { id: "accept", label: "Accept and install", allows: true },
      { id: "later", label: "Not now", allows: false },
    ]),
  });

/** An agent asks to write to another project. */
export const messageRequest = (words: string, mission = "website".padEnd(22, "_"), id = "r1") => {
  const title = "Allow messages between this project and “The website”?";
  return approvalRequest(id, {
    title,
    asks: title,
    reason: "What is shared stays in both projects, even if you archive one of them.",
    subject: { kind: "tool", name: "Message to “The website”", input: words },
    message: { mission, title: "The website" },
    choices: approvalChoices([
      { id: "once", label: "Allow once", allows: true },
      { id: "always", label: "Always allow", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ]),
  });
};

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
