import { describe, expect, test } from "vite-plus/test";
import { approvalChoices, type Request } from "../requests/model";
import { approvalRequest, questionRequest, secretRequest, trustRequest } from "../test/requests";
import { askAgain, heardAnswer, onceChoice, readsOnly, spokenRequest } from "./requests";

const command = (text: string) =>
  approvalRequest("r1", { subject: { kind: "command", command: text } });

const oneQuestion = (fields: Partial<Request & { kind: "question" }>["questions"]) =>
  ({ ...questionRequest(), questions: fields! }) as Request;

describe("spoken requests", () => {
  test("a command that only reads is read with yes or no", () => {
    const spoken = spokenRequest(command("git status --short"));
    expect(spoken.text).toBe("It asks to run git status --short. Allow it? Say yes or no.");
    expect(spoken.answer).toEqual({ kind: "approval", allow: "once", deny: "deny" });
  });

  test("a long command is cut short when read", () => {
    expect(spokenRequest(command("grep -r -n -i needle src lib docs tests")).text).toBe(
      "It asks to run grep -r -n -i needle src and more. Allow it? Say yes or no.",
    );
  });

  test("any other command needs a click", () => {
    for (const text of [
      "pnpm test",
      "rm -rf build",
      "git push",
      "git branch -D old",
      "cat a > b",
      "ls; rm x",
      "grep x $(cat y)",
      "sudo ls",
      "git diff --output=x",
    ]) {
      const spoken = spokenRequest(command(text));
      expect(spoken.answer, text).toBeNull();
      expect(spoken.text).toBe("It asks to run a command. Answer on screen.");
    }
  });

  test("a yes that allows more than the command needs a click", () => {
    const spoken = spokenRequest(
      approvalRequest("r1", {
        subject: { kind: "command", command: "git status" },
        more: "Runs outside the sandbox",
      }),
    );
    expect(spoken).toEqual({ text: "It asks to run a command. Answer on screen.", answer: null });
  });

  test("a yes never picks a choice that lasts", () => {
    const lasting = approvalChoices([
      { id: "a", label: "Allow for this session", allows: true },
      { id: "b", label: "Always allow", allows: true },
      { id: "d", label: "Deny", allows: false },
    ]);
    expect(onceChoice(lasting)).toBeNull();
    expect(
      spokenRequest(
        approvalRequest("r1", { choices: lasting, subject: { kind: "command", command: "ls" } }),
      ).answer,
    ).toBeNull();
    const acp = approvalChoices([
      { id: "0", label: "Allow — Once", allows: true },
      { id: "1", label: "Allow — Always", allows: true },
      { id: "2", label: "Deny — No", allows: false },
    ]);
    expect(onceChoice(acp)?.id).toBe("0");
    const reaching = approvalChoices([
      { id: "a", label: "Allow — Once and for all", allows: true, reach: "always" },
      { id: "d", label: "Deny", allows: false },
    ]);
    expect(onceChoice(reaching)).toBeNull();
    const single = approvalChoices([
      { id: "y", label: "Allow", allows: true },
      { id: "n", label: "Reject", allows: false },
    ]);
    expect(onceChoice(single)?.id).toBe("y");
  });

  test("edits name the files", () => {
    const edit = (paths: string[], omitted = 0) =>
      approvalRequest("r1", {
        subject: {
          kind: "edit",
          changes: paths.map((path) => ({ change: "modified", path, binary: true }) as const),
          changesOmitted: omitted,
        },
      });
    expect(spokenRequest(edit(["src/folders.ts"])).text).toBe(
      "It asks to edit folders.ts. Allow it? Say yes or no.",
    );
    expect(spokenRequest(edit(["src/a.ts", "src/b.ts"], 3)).text).toBe(
      "It asks to edit 5 files, starting with a.ts. Allow it? Say yes or no.",
    );
  });

  test("tools, trust, secrets and several questions need a click", () => {
    const tool = approvalRequest("r1", {
      subject: { kind: "tool", name: "ExitPlanMode", input: null },
    });
    expect(spokenRequest(tool)).toEqual({
      text: "It asks to use ExitPlanMode. Answer on screen.",
      answer: null,
    });
    expect(spokenRequest(trustRequest())).toEqual({
      text: "It asks to trust this folder. Answer on screen.",
      answer: null,
    });
    expect(spokenRequest(secretRequest())).toEqual({
      text: "It asks for a secret. Answer on screen.",
      answer: null,
    });
    expect(spokenRequest(questionRequest())).toEqual({
      text: "It asks 2 questions. Answer on screen.",
      answer: null,
    });
  });

  test("one question is read with its options", () => {
    const [first] = questionRequest().questions;
    expect(spokenRequest(oneQuestion([first]))).toEqual({
      text: "Which part first? Say Loop or Ports.",
      answer: { kind: "options", labels: ["Loop", "Ports"] },
    });
    expect(
      spokenRequest(
        oneQuestion([
          {
            header: null,
            text: "What should the branch be called",
            multiple: false,
            written: true,
            options: [],
          },
        ]),
      ),
    ).toEqual({
      text: "What should the branch be called? Say your answer.",
      answer: { kind: "written" },
    });
    const [, many] = questionRequest().questions;
    expect(spokenRequest(oneQuestion([many])).answer).toBeNull();
  });

  test("a long form message leaves a short field answerable by voice", () => {
    const [first] = questionRequest().questions;
    const message = "m".repeat(200);
    const field = { ...first, header: null, text: `${message}\nWhich part first?`, written: false };
    const spoken = spokenRequest(oneQuestion([{ ...field, fieldStart: message.length + 1 }]));
    expect(spoken.text).toBe("Which part first? Say Loop or Ports.");
    expect(heardAnswer(spoken.answer!, "Ports")).toEqual({
      kind: "question",
      answers: [{ chosen: ["Ports"], written: null }],
    });
    expect(spokenRequest(oneQuestion([field])).answer).toBeNull();
  });

  test("readsOnly", () => {
    expect(readsOnly("ls -la")).toBe(true);
    expect(readsOnly("git log --oneline")).toBe(true);
    expect(readsOnly("")).toBe(false);
    expect(readsOnly("git")).toBe(false);
    expect(readsOnly("ls *")).toBe(false);
  });
});

describe("heard answers", () => {
  const approval = { kind: "approval", allow: "once", deny: "deny" } as const;

  test("a clear yes or no answers an approval", () => {
    for (const said of ["Yes.", "yeah", "OK", "Go ahead please", "allow it"])
      expect(heardAnswer(approval, said), said).toEqual({ kind: "approval", choice: "once" });
    for (const said of ["No.", "nope", "Deny", "do not", "no thanks"])
      expect(heardAnswer(approval, said), said).toEqual({ kind: "approval", choice: "deny" });
  });

  test("anything unclear asks again", () => {
    for (const said of [
      "",
      "yes no",
      "maybe",
      "yes but first run the tests",
      "no yes",
      "I think so",
    ])
      expect(heardAnswer(approval, said), said).toBeNull();
    expect(askAgain(approval)).toBe("Say yes or no.");
  });

  test("an option is chosen only when it alone is said", () => {
    const options = { kind: "options", labels: ["Loop", "Ports"] } as const;
    expect(heardAnswer(options, "Ports.")).toEqual({
      kind: "question",
      answers: [{ chosen: ["Ports"], written: null }],
    });
    expect(heardAnswer(options, "the loop")).toEqual({
      kind: "question",
      answers: [{ chosen: ["Loop"], written: null }],
    });
    expect(heardAnswer(options, "loop and ports")).toBeNull();
    expect(askAgain(options)).toBe("Say Loop or Ports.");
  });

  test("a written answer takes what was said", () => {
    expect(heardAnswer({ kind: "written" }, "  fix-loop  ")).toEqual({
      kind: "question",
      answers: [{ chosen: [], written: "fix-loop" }],
    });
    expect(heardAnswer({ kind: "written" }, " . ")).toBeNull();
  });
});
