import { hiddenKeyExamples } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { type ApprovalSubject, approvalChoices, type Request } from "../requests";
import { messageRequest, toolsRequest } from "../test/requests";
import { answerGiven, offerOf } from "./offer";

const usual = approvalChoices([
  { id: "once", label: "Allow once", allows: true },
  { id: "always", label: "Always allow", allows: true },
  { id: "no", label: "Deny", allows: false },
]);
const approval = (subject: ApprovalSubject, choices = usual): Request => ({
  id: "r",
  kind: "approval",
  title: "T",
  reason: null,
  subject,
  choices,
});
const command = (text: string, choices = usual) =>
  approval({ kind: "command", command: text }, choices);
const question = (options: string[] = [], count = 1): Request => {
  const [first, ...rest] = options.map((label) => ({ label, description: null }));
  const one = { text: "Which?", header: null, multiple: false, written: true as const };
  const asked = first
    ? { ...one, options: [first, ...rest] as [typeof first] }
    : { ...one, options: [] as const };
  return {
    id: "r",
    kind: "question",
    questions: [asked, ...Array.from({ length: count - 1 }, () => asked)],
  };
};
const denyOnly = { buttons: [{ text: "Deny", choice: "no" }], reply: false };

test("a command that is shown completely can be allowed once or denied", () => {
  expect(offerOf(command("git push origin main"))).toEqual({
    whole: { text: "Run: git push origin main" },
    buttons: [
      { text: "Allow once", choice: "once" },
      { text: "Deny", choice: "no" },
    ],
    reply: false,
  });
});

test("a yes that allows more than the command is not given in a notice", () => {
  const wider = { ...command("pnpm test"), more: "Runs outside the sandbox" } as Request;
  expect(offerOf(wider)).toEqual(denyOnly);
});

test("a message to another project is only allowed where it is shown", () => {
  for (const words of ["It is live.", "{}", '{"a":1}'])
    expect(offerOf(messageRequest(words))).toEqual({
      buttons: [{ text: "Deny", choice: "deny" }],
      reply: false,
    });
});

test("a tool is allowed with its name and every input in the notice", () => {
  expect(offerOf(approval({ kind: "tool", name: "Restart", input: null }))?.whole?.text).toBe(
    "Restart",
  );
  const input = JSON.stringify({ issue: 12, close: true });
  expect(offerOf(approval({ kind: "tool", name: "Close", input }))?.whole?.text).toBe(
    "Close · Issue: 12 · Close: true",
  );
});

test.each([
  ["is long", command("x".repeat(76))],
  ["has a second line", command("ls\nrm -rf build")],
  ["is pushed out of view by spaces", command("ls" + " ".repeat(20) + "; rm -rf build")],
  ["ends in a space", command("ls ")],
  ["hides a character", command("ls \u202e")],
  ["holds a key", command(hiddenKeyExamples[0]!.text)],
  ["is an edit", approval({ kind: "edit", changes: [], changesOmitted: 3 })],
  [
    "is a tool with long input",
    approval({ kind: "tool", name: "a", input: `{"b":"${"c".repeat(80)}"}` }),
  ],
  ["is a tool with unreadable input", approval({ kind: "tool", name: "a", input: "b" })],
])("a request that %s can only be denied", (_, request) => {
  expect(offerOf(request)).toEqual(denyOnly);
});

test("a choice whose words say the opposite, or are hidden, gives no button that allows", () => {
  for (const label of ["Do not run", "Allow\u200b", "x".repeat(31)]) {
    const choices = approvalChoices([
      { id: "y", label, allows: true },
      { id: "no", label: "Deny", allows: false },
    ]);
    expect(offerOf(command("ls", choices))).toEqual(denyOnly);
  }
});

test("tools whose terms the person has to accept are not answered from a notice", () => {
  expect(offerOf(toolsRequest())).toBeUndefined();
});

test("only a single question without options takes a written answer", () => {
  expect(offerOf(question())).toEqual({ buttons: [], reply: true });
  expect(offerOf(question(["A"]))).toBeUndefined();
  expect(offerOf(question([], 2))).toBeUndefined();
  expect(offerOf({ id: "r", kind: "trust", folder: "/code", why: null })).toBeUndefined();
  expect(offerOf({ id: "r", kind: "secret", what: "Token", why: null })).toBeUndefined();
});

test("an answer names the choice of its button or holds the words", () => {
  const offer = offerOf(command("ls"))!;
  expect(answerGiven(offer, { token: "1", button: 0 })).toEqual({
    kind: "approval",
    choice: "once",
  });
  expect(answerGiven(offer, { token: "1", button: 5 })).toBeTypeOf("string");
  const asked = offerOf(question())!;
  expect(answerGiven(asked, { token: "1", reply: "Port 80" })).toEqual({
    kind: "question",
    answers: [{ chosen: [], written: "Port 80" }],
  });
  expect(answerGiven(asked, { token: "1", reply: "  " })).toBeTypeOf("string");
  expect(answerGiven(asked, { token: "1", reply: "x".repeat(10_001) })).toBeTypeOf("string");
  expect(answerGiven(offer, { token: "1", reply: "yes" })).toBeTypeOf("string");
});
