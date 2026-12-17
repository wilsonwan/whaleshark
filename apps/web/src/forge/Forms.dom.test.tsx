import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext, useReducer, useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { maxForgeCommentLength, methodExamples, methods } from "@whaleshark/protocol";
import type { ForgePullRequest } from "@whaleshark/protocol";
import { initial, prepare, type Draft, type Form } from "./draft";
import { Fields } from "./Fields";
import { createMockForgeSource } from "./mock-source";
import { writeActions, type ForgeView } from "./navigation";
import { newPullEdit } from "./pull-draft";
import { PullActions, PullTools } from "./PullActions";
import { failed, ok } from "../sessions/project-actions";
import { Writes } from "./Writes";
import { ForgeContext } from "./reads";
import { projectWork, type Work } from "./work";
import { showEverythingInForge } from "../test/forge";

beforeEach(showEverythingInForge);

const anchor = { path: "README.md", side: "new" as const, line: 1 };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const press = async (name: string) => {
  await act(async () => {
    fireEvent.click(button(name));
  });
};
const change = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });

async function target(patch: Partial<ForgePullRequest> = {}) {
  const forge = createMockForgeSource("sample");
  const detail = await forge.pullRequest({ number: 108 });
  if (!detail.ok) throw Error();
  const pull = { ...detail.value.pullRequest, ...patch };
  const checks = { repository: detail.value.repository, login: "ada" };
  const work = projectWork();
  const entry: Work = { drafts: new Map() };
  work.set("active", entry);
  const current = vi.fn(() => true);
  const access = {
    work,
    forge,
    current,
    redirect: vi.fn(),
    unavailable: vi.fn(),
    view: {
      kind: "forge",
      machine: "local",
      project: "sample",
      item: "108",
      tab: "pullRequests",
    } satisfies ForgeView,
  };
  return { checks, entry, pull, work, access, current };
}
async function setup(patch: Partial<ForgePullRequest> = {}) {
  const { checks, entry, pull, work, access, current } = await target(patch);
  const send = vi.fn();
  const ask = vi.fn();
  const setFull = vi.fn();
  function File() {
    const tools = useContext(PullTools)!;
    return (
      <>
        {tools.thread(pull.threads[0]!)}
        {tools.select && (
          <button
            onClick={() => {
              tools.viewed();
              tools.select?.(anchor);
            }}
          >
            Select line
          </button>
        )}
      </>
    );
  }
  function View({ disabled = false, asking = false }: { disabled?: boolean; asking?: boolean }) {
    const [, update] = useReducer((i: number) => i + 1, 0);
    return (
      <ForgeContext.Provider value={access}>
        <PullActions
          pull={pull}
          checks={checks}
          entry={entry}
          workKey="active"
          frame={(controls) => controls}
          disabled={disabled}
          asking={asking}
          send={send}
          ask={ask}
          update={update}
          setFull={setFull}
        >
          <File />
        </PullActions>
      </ForgeContext.Provider>
    );
  }
  const { rerender } = render(<View />);
  function refresh(options: { disabled?: boolean; asking?: boolean } = {}) {
    rerender(<View {...options} />);
  }
  function startLine() {
    click("Select line");
    click("Comment on selected lines");
    change("Line comment", "one");
  }
  return { pull, entry, work, current, checks, send, setFull, refresh, startLine, access };
}

test.each([
  "behind",
  "draft",
  "closed",
  "automatic",
  "merged",
  "line",
  "pending",
  "comparison",
  "comment",
  "edit",
  "reply",
  "merge",
  "enable",
  "additional line",
] as const)("unavailable writes disable every %s action", async (mode) => {
  const { entry, pull, refresh, startLine, send } = await setup();
  const names = ["Comment", "Edit", "Review", "Reply", "Resolve"];
  if (mode === "draft" || mode === "closed" || mode === "merged") {
    pull.state = mode;
    refresh();
    if (mode === "draft") names.push("Ready for review", "Close");
    if (mode === "closed") names.push("Reopen");
    for (const name of ["Merge", "Set automatic merging", "Update branch", "Convert to draft"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    if (mode === "merged") expect(screen.queryByText(/^(Close|Reopen)$/)).toBeNull();
    if (mode !== "draft") {
      names.splice(names.indexOf("Review"), 1);
      expect(screen.queryByRole("button", { name: "Review", hidden: true })).toBeNull();
    }
  } else if (mode === "automatic") {
    pull.autoMerge = true;
    pull.threads[0]!.resolved = true;
    refresh();
    names.splice(names.indexOf("Resolve"), 1, "Unresolve", "Disable automatic merging");
    expect(screen.queryByText("Set automatic merging")).toBeNull();
  } else if (mode === "behind") {
    names.push("Convert to draft", "Merge", "Close", "Set automatic merging", "Update branch");
  } else if (mode === "comment" || mode === "reply") {
    const label = mode === "comment" ? "Comment" : "Reply";
    click(label);
    change(label, "body");
    names.push("Post " + mode);
  } else if (mode === "edit") {
    click("Edit");
    change("Title", "changed");
    names.push("Save");
  } else if (mode === "merge" || mode === "enable") {
    const form = mode === "merge" ? "merge" : "setAutoMerge";
    entry.drafts.set(form, newPullEdit(form, pull, "squash"));
    click(mode === "merge" ? "Merge" : "Set automatic merging");
    names.push(mode === "merge" ? "Merge pull request" : "Enable automatic merging");
  } else if (mode === "additional line") {
    click("Review");
    change("Review body", "summary");
    startLine();
    names.push("Add to review");
  } else if (mode === "line") {
    startLine();
    names.push(
      "Comment on selected lines",
      "Add single comment",
      "Start a review",
      "Discard draft",
    );
  } else {
    startLine();
    click("Start a review");
    names.push("Discard comment 1", "Discard draft");
    if (mode === "pending") {
      change("Review body", "summary");
      names.push("Submit review");
    } else {
      pull.headCommit = "b".repeat(40);
      refresh();
      expect(button("Use selected lines for comment 1").disabled).toBe(true);
      expect(button("Use latest version").disabled).toBe(true);
      click("Select line");
      names.push("Use selected lines for comment 1", "Use latest version");
    }
  }
  for (const name of names) expect(button(name).disabled, name).toBe(false);
  entry.pending = Promise.resolve();
  refresh({ disabled: true });
  for (const name of names) expect(button(name).disabled, name).toBe(true);
  expect(screen.queryByText("Select line")).toBeNull();
  expect(writeActions()).toEqual({});
  expect(send).not.toHaveBeenCalled();
});

test("only an open pull behind its base can update and clean pulls cannot enable automatic merging", async () => {
  const { pull, refresh } = await setup({ mergeable: "clean" });
  expect(screen.queryByText("Update branch")).toBeNull();
  expect(screen.queryByText("Set automatic merging")).toBeNull();
  pull.mergeable = "behind";
  pull.viewer.canMerge = false;
  refresh();
  expect(button("Update branch")).toBeTruthy();
  expect(screen.queryByText("Merge")).toBeNull();
  expect(screen.queryByText("Set automatic merging")).toBeNull();
  expect(writeActions()?.merge).toBeUndefined();
});

test.each(["repository", "thread"] as const)(
  "an invalid %s cannot offer thread actions",
  async (mode) => {
    const { pull, checks, refresh } = await setup();
    expect(button("Reply")).toBeTruthy();
    expect(button("Resolve")).toBeTruthy();
    if (mode === "repository") checks.repository.name = "a".repeat(101);
    else pull.threads[0]!.id = "untrusted/id";
    refresh();
    expect(screen.queryByText("Reply")).toBeNull();
    expect(screen.queryByText("Resolve")).toBeNull();
  },
);

test("Resolve blocks repeated and composing Enter and ignores the second click", async () => {
  const { send } = await setup();
  const resolve = button("Resolve");
  for (const options of [{ repeat: true }, { isComposing: true }]) {
    expect(fireEvent.keyDown(resolve, { key: "Enter", ...options })).toBe(false);
    expect(fireEvent.keyDown(resolve, { key: "Tab", ...options })).toBe(true);
  }
  expect(fireEvent.keyDown(resolve, { key: "Enter" })).toBe(true);
  fireEvent.click(resolve, { detail: 2 });
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(resolve, { detail: 1 });
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(["invalid", "disabled"] as const)(
  "Ctrl+Enter cannot submit a pull form while %s",
  async (mode) => {
    const { refresh, send } = await setup();
    click("Comment");
    if (mode !== "invalid") change("Comment", "ready");
    refresh({ disabled: mode === "disabled" });
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Enter", ctrlKey: true });
    expect(send).not.toHaveBeenCalled();
  },
);

test.each(["full", "blank"] as const)("staging stops for a %s review or line", async (mode) => {
  const { entry, pull, startLine, refresh, send } = await setup();
  startLine();
  if (mode === "blank") change("Line comment", " ");
  else {
    const review = newPullEdit("review", pull);
    review.draft.comments = Array.from({ length: 50 }, () => ({
      ...anchor,
      body: "line",
      commit: pull.headCommit,
    }));
    entry.drafts.set("review", review);
    refresh();
  }
  const add = button(entry.drafts.has("review") ? "Add to review" : "Start a review");
  expect(add.disabled).toBe(true);
  fireEvent.click(add);
  expect(screen.getByLabelText("Line comment")).toBeTruthy();
  expect(entry.drafts.has("lineComment")).toBe(true);
  expect(send).not.toHaveBeenCalled();
});

test.each(["no merge commit", "automatic merging off", "different automatic method"] as const)(
  "the action notice follows the result with %s",
  async (mode) => {
    const { access, checks, pull } = await target();
    const { forge } = access;
    const merge = vi.spyOn(forge, "merge").mockResolvedValue(ok({ merged: true, commit: null }));
    const auto = vi.spyOn(forge, "setAutoMerge").mockResolvedValue(
      ok({
        autoMerge:
          mode === "automatic merging off"
            ? { enabled: false, method: null }
            : { enabled: true, method: "rebase" },
      }),
    );
    await act(async () => {
      render(
        <ForgeContext.Provider value={access}>
          <Writes
            target={{ pullRequest: pull, repository: checks.repository }}
            stale={false}
            reload={vi.fn()}
          />
        </ForgeContext.Provider>,
      );
    });
    const merging = mode === "no merge commit";
    click(merging ? "Merge" : "Set automatic merging");
    fireEvent.click(screen.getByLabelText("Merge method"));
    const option = screen.getByRole("option", { name: "squash" });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    await act(async () => {
      if (merging) {
        click("Merge pull request");
      } else click("Enable automatic merging");
    });
    if (merging)
      await act(async () => {
        fireEvent.click(within(screen.getByRole("dialog")).getByText("Confirm"));
      });
    const expected = merging
      ? "Pull request merged."
      : mode === "automatic merging off"
        ? "Automatic merging disabled."
        : "Automatic merging enabled by rebase.";
    expect(screen.getByRole("status").textContent).toBe(expected);
    expect((merging ? merge : auto).mock.calls).toEqual([
      [expect.objectContaining({ method: "squash", expectedHead: pull.headCommit })],
    ]);
  },
);

async function writesSetup() {
  const forge = createMockForgeSource("project");
  const result = await forge.pullRequest({ number: 100 });
  if (!result.ok) throw Error();
  const detail = result.value;
  const reload = vi.fn();
  const access = {
    reads: new Set<() => void>(),
    current: () => true,
    work: projectWork(),
    forge,
    redirect: vi.fn(),
    unavailable: vi.fn(),
    view: {
      kind: "forge",
      machine: "local",
      project: "project",
      tab: "pullRequests",
      item: "100",
    } as const,
  };
  const page = (stale = false, target = detail) => (
    <ForgeContext.Provider value={access}>
      <Writes target={target} stale={stale} reload={reload} />
    </ForgeContext.Provider>
  );
  const { rerender } = render(page());
  await act(async () => {});
  const account = vi.spyOn(forge, "account");
  const post = vi.spyOn(forge, "addComment");
  await press("Comment");
  fireEvent.change(screen.getByLabelText("Comment"), { target: { value: "draft" } });
  return {
    forge,
    detail,
    reload,
    account,
    post,
    refresh: (stale = false, target = detail) => rerender(page(stale, target)),
  };
}
test.each(["stale read", "failed account"] as const)(
  "a %s disables existing forms and commands",
  async (mode) => {
    const { refresh, account, detail, post, reload } = await writesSetup();
    if (mode === "failed account") account.mockResolvedValueOnce(failed("unavailable"));
    await act(async () =>
      refresh(mode === "stale read", mode === "failed account" ? { ...detail } : detail),
    );
    expect(button("Post comment").disabled).toBe(true);
    expect(writeActions()).toEqual({});
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Enter", ctrlKey: true });
    expect(post).not.toHaveBeenCalled();
    if (mode === "failed account") {
      await press("Load again");
      expect(reload).toHaveBeenCalledOnce();
    } else expect(screen.queryByText("Load again")).toBeNull();
  },
);
test("a question rejects held Enter and composition and Escape never confirms it", async () => {
  const { forge } = await writesSetup();
  const close = vi.spyOn(forge, "setPullRequestState");
  await press("Close");
  for (const key of [{ repeat: true }, { isComposing: true }]) {
    expect(fireEvent.keyDown(button("Confirm"), { key: "Enter", ...key })).toBe(false);
    expect(fireEvent.keyDown(button("Confirm"), { key: "Tab", ...key })).toBe(true);
  }
  await act(async () => {
    fireEvent.keyDown(button("Confirm"), { key: "Escape" });
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(close).not.toHaveBeenCalled();
});

describe("issue fields", () => {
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
      return {
        read: () => draft,
        valid: () => typeof prepare(form, draft, original) === "function",
      };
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

  for (const form of ["editIssue", "addComment"] as const) {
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

  for (const form of ["setLabels"] as const) {
    test(form + " requires explicit confirmation after each change to a partial set", async () => {
      const { valid } = await setup().open(form, {
        ...issue,
        labelsMore: true,
        assigneesMore: true,
      });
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
    issues.mockResolvedValueOnce(
      ok({ ...page, items: [{ ...issue, number: 42, title: "other" }] }),
    );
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
});
