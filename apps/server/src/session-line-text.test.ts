import {
  maxSessionLineLength,
  type ItemContent,
  type RequestDetails,
  type Tool,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { GivenSecrets } from "./given-secrets.ts";
import { answerText, failureText, holdText, requestText, StepText } from "./session-line-text.ts";

const secrets = new GivenSecrets();
const scrub = (...args: Parameters<GivenSecrets["scrub"]>) => secrets.scrub(...args);
const answer = (text: string) => answerText(text, scrub);
const size = (text: string) => Array.from(text).length;

type Subject = Extract<RequestDetails, { kind: "approval" }>["subject"];
const asks = (subject: Subject) =>
  requestText({ kind: "approval", title: "t", reason: null, subject, choices: [] }, scrub);
const runs = (command: string) => asks({ kind: "command", command });
const change = (path: string, kind: "modified" | "deleted" = "modified") => ({
  change: kind,
  path,
  binary: false,
  hunks: [],
  linesOmitted: 0,
});
const question = (text: string) => ({
  text,
  header: null,
  options: [],
  multiple: false,
  written: true,
});

describe("a request", () => {
  test("says what is asked", () => {
    expect(runs("git push")).toBe("Run this command? git push");
    const edits = (...changes: ReturnType<typeof change>[]) =>
      asks({ kind: "edit", changes, changesOmitted: 0 });
    expect(edits(change("/srv/api/src/cart.ts"))).toBe("Edit cart.ts?");
    expect(edits(change("a"), change("b"), change("c", "deleted"))).toBe("Edit 3 files?");
    expect(edits(change("C:\\api\\old.ts", "deleted"))).toBe("Delete old.ts?");
    expect(asks({ kind: "edit", changes: [change("a")], changesOmitted: 1999 })).toBe(
      "Edit 2,000 files?",
    );
    expect(asks({ kind: "tool", name: "mcp__tracker__create_issue", input: null })).toBe(
      "Use create_issue from tracker?",
    );
    expect(runs("npm install zod")).toBe("Install the package zod?");
    expect(runs("git push -u origin fix")).toBe("Run this command? git push -u origin fix");
    const named = { kind: "command", command: "git push -u origin fix" } as const;
    expect(
      requestText(
        {
          kind: "approval",
          title: "t",
          asks: "Push the branch fix to GitHub?",
          reason: null,
          subject: named,
          choices: [],
        },
        scrub,
      ),
    ).toBe("Push the branch fix to GitHub?");
    const one = question("Keep the **old** `/v1` route?");
    expect(requestText({ kind: "question", questions: [one] }, scrub)).toBe(
      "Keep the old /v1 route?",
    );
    expect(requestText({ kind: "question", questions: [one, one] }, scrub)).toBe(
      "Has 2 questions for you",
    );
    expect(requestText({ kind: "trust", folder: "/srv/api", why: null }, scrub)).toBe(
      "Asks to trust this folder",
    );
    expect(requestText({ kind: "secret", label: "Token", reason: null }, scrub)).toBe(
      "Needs a secret",
    );
  });

  test("a long command shows its program and first words, then an ellipsis", () => {
    const long = runs(`rm -rf ${"/srv/data/old ".repeat(30)}`);
    expect(long).toMatch(/^Run this command\? rm -rf \/srv\/data\/old .*\/srv\/data\/old …$/u);
    expect(size(long)).toBeLessThanOrEqual(maxSessionLineLength);
    expect(runs(`rm -rf /tmp/${"x".repeat(300)}`)).toBe("Run this command? rm -rf …");
    expect(runs(`TOKEN="${"a ".repeat(200)}" MODE=x rm -rf /srv`)).toBe(
      "Run this command? … rm -rf /srv",
    );
    const program = runs(`/opt/${"x".repeat(300)} --all`);
    expect(program).toMatch(/^Run this command\? \/opt\/x+…$/u);
    expect(size(program)).toBeLessThanOrEqual(maxSessionLineLength);
  });

  test("whatever a command leaves out leaves an ellipsis", () => {
    expect(runs("git status\nrm -rf /srv")).toBe("Run this command? git status …");
    expect(runs(`git status${" ".repeat(9000)}; rm -rf /srv`)).toBe(
      "Run this command? git status …",
    );
    expect(runs("# List the files\n\nrm -rf /srv")).toBe("Run this command? rm -rf /srv");
    expect(runs("# List \\\nrm -rf /srv\nls")).toBe("Run this command? rm -rf /srv …");
    expect(runs("rm \\\n  -rf /srv")).toBe("Run this command? rm -rf /srv");
    expect(runs("# nothing")).toBe("Run this command?");
  });

  test("a command shows where it holds characters that cannot be seen", () => {
    expect(runs("rm\t-rf \u202e/srv\u200b\u0007")).toBe("Run this command? rm -rf �/srv��");
  });
});

describe("an answer", () => {
  test.each([
    ["Fixed the login. All tests pass.", "Fixed the login."],
    ["## Summary\n\nI **fixed** the _login_ in `auth.ts`. Next…", "I fixed the login in auth.ts."],
    ["[Blue \\[big\\]](thread:766izfh9qBxFkaLASMFc1w) is there.", "Blue [big] is there."],
    ["- [x] Moved [the cart](https://x.test/a_(b)) to `lib`\n- More", "Moved the cart to lib"],
    ["```ts\nconst a = 1;\n```\nThat is the constant.", "That is the constant."],
    ["```sh\npnpm test\n```", "pnpm test"],
    ["# Done", "Done"],
    ["| a | b |\n| - | - |\n\nTwo columns.", "Two columns."],
    ["The fix is\nin version 3.2 of the app. Bye.", "The fix is in version 3.2 of the app."],
    ["> Quoted *words* here", "Quoted words here"],
    [
      "Use `__init__` and snake_case_names, 2 * 3 * 4",
      "Use __init__ and snake_case_names, 2 * 3 * 4",
    ],
    ["✅\n\nShipped it!", "Shipped it!"],
    ["登录已修复。测试通过。", "登录已修复。"],
    ["Left\u202eright\u0007 \u2066here", "Leftright here"],
    ["***\n \n", ""],
    ["", ""],
  ])("%j starts with %j", (text, line) => expect(answer(text)).toBe(line));

  test("is cut at a word with an ellipsis", () => {
    const line = answer(`${"word ".repeat(100)}.`);
    expect(line).toMatch(/word…$/u);
    expect(size(line)).toBeLessThanOrEqual(maxSessionLineLength);
    expect(answer("🐋".repeat(200))).toBe("");
    expect(answer("鯨".repeat(200))).toBe("鯨".repeat(maxSessionLineLength - 1) + "…");
    expect(answer("鯨".repeat(maxSessionLineLength))).toBe("鯨".repeat(maxSessionLineLength));
  });

  test("a failure says why in one sentence", () => {
    expect(failureText("The agent stopped. Try again.", scrub)).toBe("The agent stopped.");
    expect(failureText("\n\nError: __init__ failed\n  at a", scrub)).toBe("Error: __init__ failed");
    expect(failureText(" ", scrub)).toBe("The last turn failed");
  });
});

test("a secret is replaced before anything is cut, joined or stripped", () => {
  secrets.add(1, "hunter2 is_the_word");
  expect(runs("login hunter2 is_the_word")).toBe("Run this command? login [secret]");
  expect(answer("The key is hunter2 is_the_word. Bye.")).toBe("The key is [secret].");
  expect(answer("The key is **hunter2** is_the_word.")).toBe("The key is [secret].");
  const split = answer(`${"a".repeat(140)} hunter2 is_the_word`);
  expect(split).not.toContain("hunter2");
  expect(runs(`${"a".repeat(3990)}hunter2 is_the_word`)).not.toContain("hunter2");
  secrets.forget(1);
});

test("a hold says what runs", () => {
  expect(holdText("the *nightly* build")).toBe("the nightly build");
  expect(holdText()).toBe("Working");
});

describe("a step", () => {
  const output = { output: null, outputTruncated: false };
  const tool = (used: Tool, status: "running" | "done" | "declined" = "running"): ItemContent => ({
    kind: "tool",
    tool: used,
    status,
    duration: null,
  });
  const command = (text: string): Tool => ({
    kind: "command",
    command: text,
    exitCode: null,
    ...output,
  });
  const read = (path: string): Tool => ({ kind: "read", path, lines: null });
  const thinking: ItemContent = { kind: "thinking", text: "", streaming: true };
  const begin = () => new StepText("Getting started", scrub);

  test.each<[ItemContent, string]>([
    [tool(command("pnpm test")), "Running pnpm test"],
    [tool(read("/srv/api/cart.ts")), "Reading cart.ts"],
    [tool({ kind: "edit", changes: [change("a/b.ts")], changesOmitted: 0 }), "Editing b.ts"],
    [
      tool({ kind: "search", query: "total *", path: null, results: null, ...output }),
      "Searching for total *",
    ],
    [tool({ kind: "fetch", url: "https://a.test/x?key=1", ...output }), "Reading a.test"],
    [tool({ kind: "fetch", url: "nowhere", ...output }), "Reading a web page"],
    [
      tool({ kind: "other", name: "TodoRead", summary: null, input: null, ...output }),
      "Using TodoRead",
    ],
    [thinking, "Thinking"],
    [{ kind: "agent", author: "a", model: null, text: "Hi", streaming: true }, "Writing an answer"],
  ])("%j reads %j", (content, text) => {
    const step = begin();
    expect(step.text).toBe("Getting started");
    step.item("k", content, true);
    expect(step.text).toBe(text);
  });

  test("files read one after another are counted, until something else happens", () => {
    const step = begin();
    for (const name of ["a", "b", "b", "c", "d"]) step.item(name, tool(read(name), "done"), true);
    expect(step.text).toBe("Reading 4 files");
    step.item("t", thinking, true);
    step.item("e", tool(read("e")), true);
    expect(step.text).toBe("Reading e");
  });

  test("the last text stays when a tool ends, unless another still runs", () => {
    const step = begin();
    step.item("a", tool(command("pnpm test")), true);
    step.item("b", tool(command("ls")), true);
    expect(step.text).toBe("Running ls");
    step.item("b", tool(command("ls"), "done"), false);
    expect(step.text).toBe("Running pnpm test");
    step.item("a", tool(command("pnpm test"), "done"), false);
    step.item("a", tool(command("late"), "done"), false);
    step.item("c", tool(command("rm x"), "declined"), true);
    step.item("n", { kind: "notice", text: "Note" }, true);
    expect(step.text).toBe("Running pnpm test");
  });

  test("the plan's current step comes before the tool that runs", () => {
    const step = begin();
    step.item("a", tool(command("ls")), true);
    step.plan([
      { text: "Read", state: "done" },
      { text: "Fix the `cart`", state: "doing" },
    ]);
    step.item("b", tool(command("pnpm test")), true);
    expect(step.text).toBe("Fix the cart");
    step.plan([{ text: "Read", state: "done" }]);
    expect(step.text).toBe("Running pnpm test");
  });
});
