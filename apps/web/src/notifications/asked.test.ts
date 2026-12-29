import { hiddenKeyExamples } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { approvalChoices, type Request, type RequestDetails } from "../requests";
import { askedBy, endedWith, readRequest } from "./asked";
import { lines } from "./display";
import type { Session } from "../sessions";

const choices = approvalChoices([
  { id: "y", label: "Yes", allows: true },
  { id: "n", label: "No", allows: false },
]);
const ask = (details: RequestDetails): Request => ({ ...details, id: "r" });
const approval = (subject: Extract<RequestDetails, { kind: "approval" }>["subject"], title = "T") =>
  ask({ kind: "approval", title, reason: "Why", subject, choices });
const change = (path: string, kind: "modified" | "deleted" = "modified") => ({
  change: kind,
  path,
  binary: false as const,
  hunks: [],
  linesOmitted: 0,
});
const question = (text: string) => ({
  text,
  header: null,
  multiple: false,
  options: [] as const,
  written: true as const,
});
const body = (request: Request) => lines({ title: "S" }, askedBy(request), undefined, "P").body;

test.each([
  [approval({ kind: "command", command: " git push\n" }), "Run this command? git push · P"],
  [approval({ kind: "command", command: "a\nb\u202e" }), "Run this command? a\\nb[U+202E] · P"],
  [approval({ kind: "edit", changes: [change("a.ts")] }), "Edit: a.ts · P"],
  [
    approval({ kind: "edit", changes: [change("a"), change("a"), change("b")], changesOmitted: 2 }),
    "Edit: a and 3 more · P",
  ],
  [approval({ kind: "edit", changes: [change("a", "deleted")] }), "Delete: a · P"],
  [
    approval({ kind: "tool", name: "lookup", input: "private" }, "Use a tool"),
    "Use a tool (lookup) · P",
  ],
  [approval({ kind: "tool", name: "read", input: null }, "read"), "read · P"],
  [ask({ kind: "question", questions: [question("Which\n one?")] }), "Which one? · P"],
  [
    ask({ kind: "question", questions: [question("Which?"), question("B?"), question("C?")] }),
    "Which? and 2 more · P",
  ],
  [ask({ kind: "trust", folder: "/code", why: null }), "Trust this folder: /code · P"],
  [
    ask({ kind: "secret", what: "Registry token", why: "To publish" }),
    "Needs a secret: Registry token · P",
  ],
])("says what is asked (case %#)", (request, expected) => {
  expect(body(request)).toBe(expected);
});

test("a notification asks in the words of the server, and adds the command when they say nothing of it", () => {
  const command = { kind: "command", command: "pnpm add zod" } as const;
  const asked = (asks: string, subject: Parameters<typeof approval>[0] = command) =>
    body({ ...approval(subject), asks } as Request);
  expect(asked("Install the package zod?")).toBe("Install the package zod? · P");
  expect(asked("Run this command?")).toBe("Run this command? pnpm add zod · P");
  expect(asked("Edit cart.ts?", { kind: "edit", changes: [change("src/cart.ts")] })).toBe(
    "Edit cart.ts? · P",
  );
});

test("a long question is cut before what follows it, which stays whole with the project", () => {
  const long = ask({ kind: "question", questions: [question("🐋".repeat(4000)), question("B?")] });
  expect(body(long)).toBe("🐋".repeat(128) + "… and 1 more · P");
});

test("a key is hidden before the text is cut, in a request and in an answer", () => {
  const { text, hidden } = hiddenKeyExamples[0]!;
  expect(askedBy(approval({ kind: "command", command: text })).text).toBe(
    "Run this command? " + hidden,
  );
  const padding = "x ".repeat(48);
  const cut = body(approval({ kind: "command", command: padding + text }));
  expect(cut).toContain("sk-ant-••••••••");
  expect(cut).not.toContain("api03");
  const session = { line: { kind: "answer", text } } as Session;
  expect(endedWith(session, "Finished")?.text).toBe("Finished: " + hidden);
});

test("only the line of an answer tells how a turn ended", () => {
  expect(endedWith({} as Session, "Finished")).toBeUndefined();
  const step = { line: { kind: "step", text: "Thinking" } } as Session;
  expect(endedWith(step, "Finished")).toBeUndefined();
});

test("a request that cannot be read in time gives nothing", async () => {
  vi.useFakeTimers();
  try {
    const read = (requestDetails: Parameters<typeof readRequest>[0]["requestDetails"]) =>
      readRequest({ requestDetails }, "s", "r", 100);
    const late = read(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(100);
    expect(await late).toBeUndefined();
    expect(await read(async () => ({ ok: false, failure: { message: "Closed" } }))).toBeUndefined();
    expect(await read(() => Promise.reject(new Error("lost")))).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
