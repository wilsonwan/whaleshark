import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useContext, useReducer } from "react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { ForgePullRequest } from "@whaleshark/protocol";
import { createMockForgeSource } from "./mock-source";
import { writeActions, type ForgeView } from "./navigation";
import { newPullEdit, retireSubmission } from "./pull-draft";
import { PullActions, PullTools } from "./PullActions";
import { ok } from "../sessions/project-actions";
import { Writes } from "./Writes";
import { ForgeContext } from "./reads";
import { projectWork, type Work } from "./work";
import { showEverythingInForge } from "../test/forge";

beforeEach(showEverythingInForge);

const anchor = { path: "README.md", side: "new" as const, line: 1 };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string) => fireEvent.click(button(name));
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

test.each(["project", "owner", "repository", "account", "number", "thread"] as const)(
  "an invalid %s cannot offer thread actions",
  async (mode) => {
    const { pull, checks, refresh, access } = await setup();
    expect(button("Reply")).toBeTruthy();
    expect(button("Resolve")).toBeTruthy();
    if (mode === "owner") checks.repository.owner = "";
    if (mode === "project") access.view = { ...access.view, project: "" };
    if (mode === "repository") checks.repository.name = "a".repeat(101);
    if (mode === "account") checks.login = "bad\nlogin";
    if (mode === "number") pull.number = 0;
    if (mode === "thread") pull.threads[0]!.id = "untrusted/id";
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

test.each(["pending", "inactive", "asking"] as const)(
  "a %s route cannot open another pull form",
  async (mode) => {
    const { current, entry, refresh } = await setup();
    if (mode === "pending") entry.pending = Promise.resolve();
    if (mode === "inactive") current.mockReturnValue(false);
    if (mode === "asking") {
      refresh({ asking: true });
      expect(writeActions()).toEqual({});
    }
    click("Reply");
    expect(entry.drafts.size).toBe(0);
    expect(screen.queryByLabelText("Reply")).toBeNull();
  },
);

test("the thirty-second draft remains available while a thirty-third cannot open", async () => {
  const { entry, pull, work, setFull } = await setup();
  for (let i = 0; i < 31; i++)
    work.set(String(i), { drafts: new Map([["review", newPullEdit("review", pull)]]) });
  click("Comment");
  change("Comment", "keep");
  click("Cancel");
  click("Review");
  expect(setFull).toHaveBeenLastCalledWith(true);
  expect(entry.drafts.has("review")).toBe(false);
  click("Comment");
  expect(setFull).toHaveBeenLastCalledWith(false);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Comment").value).toBe("keep");
});

test.each(["invalid", "disabled", "asking"] as const)(
  "Ctrl+Enter cannot submit a pull form while %s",
  async (mode) => {
    const { refresh, send } = await setup();
    click("Comment");
    if (mode !== "invalid") change("Comment", "ready");
    refresh({ disabled: mode === "disabled", asking: mode === "asking" });
    fireEvent.keyDown(screen.getByLabelText("Comment"), { key: "Enter", ctrlKey: true });
    expect(send).not.toHaveBeenCalled();
  },
);

test.each(["pending", "inactive", "full", "old head", "retired", "blank"] as const)(
  "staging stops for a %s review or line",
  async (mode) => {
    const { entry, pull, startLine, current, refresh, send } = await setup();
    startLine();
    if (mode === "pending") entry.pending = Promise.resolve();
    else if (mode === "inactive") current.mockReturnValue(false);
    else if (mode === "blank") change("Line comment", " ");
    else {
      const review = newPullEdit("review", pull);
      if (mode === "full")
        review.draft.comments = Array.from({ length: 50 }, () => ({
          ...anchor,
          body: "line",
          commit: pull.headCommit,
        }));
      if (mode === "old head") review.pull.headCommit = "f".repeat(40);
      if (mode === "retired") retireSubmission(review, review, true);
      entry.drafts.set("review", review);
      refresh();
    }
    const add = button(entry.drafts.has("review") ? "Add to review" : "Start a review");
    if (mode !== "inactive" && mode !== "pending") expect(add.disabled).toBe(true);
    fireEvent.click(add);
    expect(screen.getByLabelText("Line comment")).toBeTruthy();
    expect(entry.drafts.has("lineComment")).toBe(true);
    expect(send).not.toHaveBeenCalled();
  },
);

test("a single staged line carries no range start and no write", async () => {
  const { entry, pull, startLine, send } = await setup();
  startLine();
  click("Start a review");
  const edit = entry.drafts.get("review");
  if (edit?.form !== "review") throw Error();
  expect(edit.draft.comments).toStrictEqual([{ ...anchor, body: "one", commit: pull.headCommit }]);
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

test("staging checks the remaining review capacity again when clicked", async () => {
  const { entry, pull, startLine } = await setup();
  const review = newPullEdit("review", pull);
  const pending = { ...anchor, body: "previous", commit: pull.headCommit };
  review.draft.comments = Array.from({ length: 49 }, () => pending);
  entry.drafts.set("review", review);
  startLine();
  const add = button("Add to review");
  expect(add.disabled).toBe(false);
  review.draft.comments.push(pending);
  fireEvent.click(add);
  expect(entry.drafts.get("review")).toBe(review);
  expect(screen.getByLabelText<HTMLTextAreaElement>("Line comment").value).toBe("one");
});
