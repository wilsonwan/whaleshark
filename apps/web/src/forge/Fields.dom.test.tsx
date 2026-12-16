import { act, fireEvent, render, screen } from "@testing-library/react";
import { maxForgeCommentLength, methodExamples, methods } from "@whaleshark/protocol";
import { useState } from "react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { initial, prepare, type Draft, type Form } from "./draft";
import { Fields } from "./Fields";
import { createMockForgeSource } from "./mock-source";
import { ForgeContext } from "./reads";
import type { Reply } from "./source";
import { showEverythingInForge } from "../test/forge";

beforeEach(showEverythingInForge);

const example = methods["forge.issue"].result.parse(methodExamples["forge.issue"].result[0]);
const { issue, repository } = example;
const page = methods["forge.issues"].result.parse(methodExamples["forge.issues"].result[0]);
const other = { ...repository, name: "elsewhere" };
function setup() {
  const forge = createMockForgeSource("sample");
  const detail = vi.spyOn(forge, "issue").mockResolvedValue(ok(example));
  const issues = vi.spyOn(forge, "issues").mockResolvedValue(ok(page));
  const choices = vi.spyOn(forge, "choices").mockResolvedValue(
    ok({
      labels: { items: [{ name: "Tri\u202eage", description: null, color: null }], more: true },
      assignable: { items: [{ login: "bob" }], more: true },
      milestones: {
        items: [{ title: "Winter", number: 5, dueOn: null, state: "open" }],
        more: true,
      },
    }),
  );
  const access = {
    forge,
    current: () => true,
    view: { kind: "forge", project: "sample", machine: "local", tab: "issues" } as const,
    redirect: vi.fn(),
    unavailable: vi.fn(),
  };
  async function open(form: Form, current = issue, saved?: Partial<Draft>) {
    const original = form === "createIssue" ? undefined : current;
    let draft = { ...initial(form, original), ...saved };
    function Editor() {
      const [value, change] = useState(draft);
      draft = value;
      return (
        <ForgeContext.Provider value={access}>
          <Fields
            form={form}
            issue={original}
            draft={value}
            login="ada"
            repository={repository}
            change={change}
          />
        </ForgeContext.Provider>
      );
    }
    await act(async () => {
      render(<Editor />);
    });
    return { read: () => draft, valid: () => typeof prepare(form, draft, original) === "function" };
  }
  return { open, detail, issues, choices };
}
function enter(name: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = async (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(button(name));
  });

for (const form of ["editIssue", "addComment", "setIssueState"] as const) {
  test(
    form + " reveals editable text, warns near its limit and previews hostile Markdown safely",
    async () => {
      const { read } = await setup().open(form);
      const comment = form !== "editIssue";
      const field = comment ? "Comment" : "Body";
      expect(
        !!screen.queryByText("Whaleshark adds a line saying this was sent from Whaleshark."),
      ).toBe(comment);
      const limit = comment ? maxForgeCommentLength : 65536;
      enter(field, "🐳".repeat(limit - 1001));
      expect(screen.queryByText("1001 characters remaining")).toBeNull();
      enter(field, "🐳".repeat(limit - 1000));
      screen.getByText("1000 characters remaining");
      enter(field, "🐳".repeat(limit + 1));
      screen.getByText("1 character over the limit");
      const value =
        "**strong**\u202e <script>1</script> ![alt](https://example.org) [no](javascript:x) [ok](https://example.org)";
      enter(field, value);
      expect(document.querySelector("[data-hidden-character]")).not.toBeNull();
      await click("Preview");
      expect(document.querySelector("strong")?.textContent).toBe("strong");
      expect(document.querySelector("script, img, a[href^='javascript:']")).toBeNull();
      expect(document.querySelector("[data-hidden-character]")).not.toBeNull();
      screen.getByRole("link", { name: "ok" });
      await click("Write");
      expect(read().body).toBe(value);
    },
  );
}

test("cut bodies stay intact and read-only", async () => {
  const { read } = await setup().open("editIssue", { ...issue, cut: true });
  expect(screen.getByRole("textbox", { name: "Body" }).hasAttribute("readonly")).toBe(true);
  enter("Title", "edited\u200b");
  expect(read().body).toBe(issue.body);
  expect(document.querySelector("[data-hidden-character]")).not.toBeNull();
});

test("searches suggestions, identifies caps and accepts exact values absent from each list", async () => {
  const { read, valid } = await setup().open("createIssue");
  enter("Title", "new");
  for (const name of ["labels", "assignees", "milestones"])
    screen.getByText(new RegExp("More " + name + " are available"));
  expect(document.querySelector("[data-hidden-character]")).not.toBeNull();
  enter("Label", "not listed");
  expect(screen.queryByRole("button", { name: /Tri/ })).toBeNull();
  await click("Add label");
  enter("Label", "tri");
  await click(/Tri/);
  enter("Assignee", "notlisted");
  expect(screen.queryByText("bob")).toBeNull();
  await click("Add assignee");
  await click("Assign yourself");
  expect(button("Assign yourself").hasAttribute("disabled")).toBe(true);
  await click("bob");
  enter("Search milestones", "summer");
  expect(screen.queryByText("#5 Winter")).toBeNull();
  enter("Search milestones", "win");
  await click("#5 Winter");
  expect(read().milestone).toBe("5");
  enter("Milestone number", "6");
  expect(read()).toMatchObject({
    labels: ["not listed", "Tri\u202eage"],
    assignees: ["notlisted", "ada", "bob"],
    milestone: "6",
  });
  expect(valid()).toBe(true);
});

for (const form of ["setLabels", "setAssignees"] as const) {
  test(form + " requires explicit confirmation after each change to a partial set", async () => {
    const { valid } = await setup().open(form, { ...issue, labelsMore: true, assigneesMore: true });
    expect(valid()).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: /Clear all/ }));
    expect(valid()).toBe(true);
    await click(form === "setLabels" ? /Tri/ : "bob");
    expect(valid()).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: /Replace all/ }));
    expect(valid()).toBe(true);
    await click(/Remove/);
    expect(valid()).toBe(false);
  });
}

test("only same-repository issue results can become links, with a one-line query of at most 256 points", async () => {
  const { open, issues } = setup();
  const { read } = await open("addSubIssue");
  const limit = "🐳".repeat(256);
  for (const value of [limit + "a", "a\u0085", "a\0"]) {
    enter("Child issue", value);
    expect(button("Search issues").hasAttribute("disabled")).toBe(true);
  }
  enter("Child issue", limit);
  issues.mockResolvedValueOnce(ok({ ...page, repository: other }));
  await click("Search issues");
  expect(issues).toHaveBeenCalledExactlyOnceWith({ filter: { state: "all", query: limit } });
  screen.getByText(/repository changed/);
  expect(screen.queryByText(/#41/)).toBeNull();
  issues.mockResolvedValueOnce(ok({ ...page, next: "next" }));
  await click("Search issues");
  expect(button(/#41/).hasAttribute("disabled")).toBe(true);
  issues.mockResolvedValueOnce(ok({ ...page, items: [{ ...issue, number: 42, title: "other" }] }));
  await click("Next issues");
  expect(issues).toHaveBeenLastCalledWith({
    filter: { state: "all", query: limit },
    cursor: "next",
  });
  await click("#42 other");
  expect(read().related).toBe("42");
  await click("Clear child issue");
  expect(read().related).toBe("");
});

test("an abandoned search cannot supply a link", async () => {
  const { open, issues } = setup();
  const held = deferred<Outcome<Reply<"issues">>>();
  issues.mockReturnValueOnce(held.promise);
  await open("setIssueState");
  fireEvent.click(screen.getByRole("radio", { name: "Duplicate" }));
  await click("Search issues");
  enter("Original issue", "changed");
  await act(async () => held.resolve(ok(page)));
  expect(screen.queryByText(/#41/)).toBeNull();
});

test("verify the item before asking for suggestions and again before showing them", async () => {
  const { open, choices, detail } = setup();
  detail.mockResolvedValueOnce(ok({ ...example, issue: { ...issue, number: 42 } }));
  await open("setLabels");
  expect(choices).not.toHaveBeenCalled();
  screen.getByText(/repository or issue changed/);
  detail
    .mockResolvedValueOnce(ok(example))
    .mockResolvedValueOnce(ok({ ...example, repository: other }));
  await click("Try again");
  expect(choices).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Tri/)).toBeNull();
  detail.mockResolvedValueOnce(failed("Rate limited", "forge_rate_limited"));
  await click("Try again");
  screen.getByText("Rate limited");
  expect(choices).toHaveBeenCalledTimes(1);
});

test("a failed suggestion request leaves exact entry available", async () => {
  const { open, choices } = setup();
  choices.mockResolvedValueOnce(failed("Denied", "forge_no_permission"));
  const { read } = await open("createIssue");
  screen.getByText("Denied");
  enter("Label", "exact");
  await click("Add label");
  expect(read().labels).toEqual(["exact"]);
});

test("losing permission preserves a closing comment until explicitly cleared and allows closing without it", async () => {
  const locked = { ...issue, viewer: { ...issue.viewer, canComment: false } };
  const { read, valid } = await setup().open("setIssueState", locked, { body: "keep this" });
  expect(valid()).toBe(false);
  expect(read().body).toBe("keep this");
  expect(screen.getByRole("textbox", { name: "Comment" }).hasAttribute("readonly")).toBe(true);
  await click("Clear comment");
  expect(read().body).toBe("");
  expect(valid()).toBe(true);
  expect(screen.queryByRole("textbox", { name: "Comment" })).toBeNull();
  expect(screen.queryByText(/Whaleshark adds a line/)).toBeNull();
});
