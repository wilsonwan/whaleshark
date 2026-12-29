import { handledShortcut } from "../test/keys";
import { act, fireEvent, screen, waitFor, within, render } from "@testing-library/react";
import { beforeEach, expect, test, vi, describe } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { writeSavedSetting } from "../saved-settings";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions";
import { closePalette, openPalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";
import { classifyFailure, projectWork, remember, type Work } from "./work";
import { initial, prepare, type Draft, type Form } from "./draft";
import { showEverythingInForge, actionButton, forgeColumn } from "../test/forge";
import { useContext, useReducer, useState } from "react";
import {
  maxForgeCommentLength,
  methodExamples,
  methods,
  type ForgePullRequest,
} from "@whaleshark/protocol";
import { Fields } from "./Fields";
import { writeActions, type ForgeView } from "./navigation";
import { newPullEdit } from "./pull-draft";
import { PullActions, PullTools } from "./PullActions";
import { Writes } from "./Writes";
import { ForgeContext } from "./reads";

describe("issue and run writes", () => {
  beforeEach(showEverythingInForge);

  const region = () => forgeColumn();
  const actions = () => screen.getByRole("region", { name: "Forge actions" });
  const button = (name: string | RegExp) => actionButton(region(), name);
  const field = (name: string) => within(region()).getByLabelText<HTMLInputElement>(name);
  const click = async (el: HTMLElement) => {
    await act(async () => {
      fireEvent.click(el);
    });
  };
  const press = (name: string | RegExp) => click(button(name));
  const change = (name: string, value: string) =>
    fireEvent.change(field(name), { target: { value } });
  const cmd = (id: string) => commandById("forge." + id);
  const command = async (id: string) => {
    await act(async () => {
      expect(runCommand(cmd(id))).toBe(true);
    });
  };
  const confirm = () => click(within(screen.getByRole("dialog")).getByText("Confirm"));
  const row = (n: number) => document.querySelector<HTMLElement>('[data-row="' + n + '"]')!;
  const checks = {
    repository: { forge: "github", owner: "example", name: "p1" },
    login: "ada",
  } as const;
  function setup() {
    const source = createMockSource({ projects: [project("p1")], sessions: [] });
    const forge = createMockForgeSource("p1");
    source.forge = () => forge;
    renderApp({ source });
    return forge;
  }
  async function open(n = 2) {
    const forge = setup();
    await command(n > 1000 ? "runs" : "issues");
    await click(row(n));
    return forge;
  }
  test("a comment begun and left shows that it waits", async () => {
    await open();
    await click(within(region()).getByRole("tab", { name: /^Activity/ }));
    const box = () =>
      within(region()).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    const leave = (value: string) => {
      fireEvent.change(box(), { target: { value } });
      fireEvent.keyDown(box(), { key: "Escape" });
    };
    await press("Write a comment");
    leave(" ");
    await press("Write a comment");
    leave("looks good");
    await press("Continue your comment");
    expect(box().value).toBe("looks good");
    await press("Discard draft");
    expect(button("Write a comment")).toBeTruthy();
  });
  test("new issue opens its number and keeps both partial failures even when the issue cannot load", async () => {
    const forge = setup();
    const create = forge.createIssue;
    const send = vi.spyOn(forge, "createIssue").mockImplementation(async (params) => {
      const r = await create(params);
      if (!r.ok) return r;
      return ok({ ...r.value, metadataFailed: "**labels**\u202e", parentFailed: "no parent" });
    });
    vi.spyOn(forge, "issue").mockResolvedValue(failed("Read refused"));
    expect(cmd("newIssue").available()).toBe(false);
    await command("issues");
    await command("newIssue");
    expect(region().textContent).toContain("example/p1 · @ada");
    change("Title", "   New item   ");
    change("Body", "Description");
    await press("Assign yourself");
    await press("Cancel");
    expect(send).not.toHaveBeenCalled();
    await press("New issue");
    const lists = vi.spyOn(forge, "issues");
    await press("Create issue");
    expect(
      lists.mock.calls.filter(
        ([p]) => p.limit === 30 && p.filter?.state === "open" && !p.filter.assignee,
      ),
    ).toHaveLength(1);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      title: "New item",
      body: "Description",
      assignees: ["ada"],
      labels: [],
      parent: null,
      milestone: null,
    });
    expect(currentView(getHistory())).toMatchObject({ item: "160" });
    expect(screen.getByText("Read refused")).toBeTruthy();
    const text = screen.getByText(/Created issue #160/);
    expect(text.textContent).toContain("**labels**");
    expect(text.textContent).toContain("no parent");
    expect(text.querySelector("[data-hidden-character]")).toBeTruthy();
    await act(async () => goBack());
    await press("New issue");
    expect(field("Title").value).toBe("");
    expect(send).toHaveBeenCalledTimes(1);
  });
  test("the key of the Forge opens it from anywhere, and that of New issue works only there and ends in the first field", async () => {
    writeSavedSetting("keyboard.shortcuts", { "forge.issues": "Alt+J", "forge.newIssue": "Alt+K" });
    setup();
    const keyDown = async (key: string) => {
      await act(async () => {
        fireEvent.keyDown(document.activeElement!, { key, altKey: true });
      });
    };
    await keyDown("j");
    await waitFor(() => expect(region().contains(document.activeElement)).toBe(true));
    act(() => screen.getByRole("button", { name: "Bots" }).focus());
    await keyDown("k");
    expect(within(region()).queryByLabelText("Title")).toBeNull();
    act(() => row(2).focus());
    await keyDown("k");
    await waitFor(() => expect(document.activeElement).toBe(field("Title")));
  });
  test("a cut issue allows a title-only edit, a conflict requires explicit comparison", async () => {
    const forge = await open(1);
    const send = vi
      .spyOn(forge, "editIssue")
      .mockResolvedValueOnce(failed("New version", "forge_conflict"));
    await press("Edit");
    expect(field("Body").readOnly).toBe(true);
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    change("Title", "Changed");
    await press("Save");
    expect(region().textContent).toContain("New version");
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await press("Use latest version");
    await press("Save");
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall?.[0]).toEqual({
      ...checks,
      title: "Changed",
      number: 1,
      expectedUpdatedAt: Date.UTC(2026, 9, 1) - 1000,
    });
    expect(screen.getByRole("heading", { level: 2, name: "Changed" })).toBeTruthy();
  });
  test("an issue description becoming incomplete stops a save even at the same timestamp", async () => {
    const forge = await open();
    const send = vi.spyOn(forge, "editIssue");
    await press("Edit");
    change("Body", field("Body").value + "\nMore detail");
    const latest = await forge.issue({ number: 2 });
    if (!latest.ok) throw Error();
    latest.value.issue.cut = true;
    vi.spyOn(forge, "issue").mockResolvedValue(latest);
    await press("Save");
    expect(send).not.toHaveBeenCalled();
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await press("Use latest version");
    expect(field("Body").readOnly).toBe(true);
    expect(button("Save").hasAttribute("disabled")).toBe(true);
  });
  test("comments guard shortcuts, take one request and keep edits made after sending", async () => {
    const forge = await open();
    const held = deferred<Outcome<Reply<"addComment">>>();
    const send = vi.spyOn(forge, "addComment").mockReturnValueOnce(held.promise);
    await command("comment");
    change("Comment", "first");
    await act(async () => {
      fireEvent.keyDown(field("Comment"), { key: "Enter" });
    });
    fireEvent.keyDown(field("Comment"), { key: "Escape" });
    expect(within(region()).queryByLabelText("Comment")).toBeNull();
    await press("Comment");
    expect(field("Comment").value).toBe("first");
    const enter = (extra = {}) =>
      fireEvent.keyDown(field("Comment"), { key: "Enter", ctrlKey: true, ...extra });
    await act(async () => {
      enter({ repeat: true });
      enter({ shiftKey: true });
      enter({ altKey: true });
      enter({ metaKey: true });
      handledShortcut(field("Comment"), "Enter", { ctrlKey: true });
    });
    await act(async () => {
      enter({ isComposing: true });
    });
    act(() => openPalette());
    await act(async () => {
      fireEvent.keyDown(document.querySelector("textarea[aria-label=Comment]")!, {
        key: "Enter",
        ctrlKey: true,
      });
    });
    act(() => closePalette());
    expect(send).not.toHaveBeenCalled();
    await act(async () => {
      enter();
      enter();
      fireEvent.click(button("Post comment"));
    });
    expect(send).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 2, body: "first" });
    expect(cmd("comment").available()).toBe(false);
    change("Comment", "second");
    const r = await forge.comment({ id: "1" });
    if (!r.ok) throw Error();
    await act(async () => held.resolve(r));
    expect(field("Comment").value).toBe("second");
    expect(region().textContent).toContain("Comment posted.");
    await press("Post comment");
    expect(send).toHaveBeenCalledTimes(2);
    await click(within(region()).getByRole("tab", { name: "Activity" }));
    expect(screen.getByText(/second/)).toBeTruthy();
  });
  test("a close confirms once, keeps a cancelled draft and never reposts a successful comment", async () => {
    const forge = await open();
    const send = vi
      .spyOn(forge, "setIssueState")
      .mockResolvedValueOnce(failed("Commented. Refused", "forge_no_permission"));
    const comment = vi.spyOn(forge, "addComment");
    await press("Close");
    change("Comment", "done");
    fireEvent.keyDown(field("Comment"), { key: "Enter", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Close issue #2?" });
    expect(dialog.textContent).toContain("posts first");
    expect(dialog.textContent).toContain("done");
    await click(within(dialog).getByText("Cancel"));
    expect(field("Comment").value).toBe("done");
    expect(send).not.toHaveBeenCalled();
    await press("Close issue");
    await confirm();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      number: 2,
      state: "closed",
      reason: "completed",
      comment: "done",
    });
    expect(region().textContent).toContain("Commented. Refused");
    expect(field("Comment").value).toBe("");
    await press("Close issue");
    await confirm();
    expect(send.mock.lastCall?.[0]).toEqual({
      ...checks,
      number: 2,
      state: "closed",
      reason: "completed",
    });
    await press("Reopen");
    expect(send.mock.lastCall?.[0]).toEqual({ ...checks, number: 2, state: "open" });
    expect(comment).not.toHaveBeenCalled();
  });
  test("add a child, dismiss removal, then confirm just the link", async () => {
    const forge = await open();
    const add = vi.spyOn(forge, "addSubIssue"),
      remove = vi.spyOn(forge, "removeSubIssue");
    await press("Add sub-issue");
    await press("Search issues");
    await press(/^#6 /);
    await press("Add");
    expect(add).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 2, child: 6 });
    await press("Remove #6");
    const dialog = screen.getByRole("dialog", { name: "Remove #6 from the sub-issues of #2?" });
    expect(dialog.textContent).toContain("leaves #6's state unchanged");
    await click(within(dialog).getByText("Cancel"));
    expect(remove).not.toHaveBeenCalled();
    await press("Remove #6");
    await confirm();
    expect(remove).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 2, child: 6 });
  });
  test("a run from an older server has no way to approve", async () => {
    const forge = setup();
    const result = await forge.run({ run: "1005" });
    if (!result.ok) throw new Error();
    delete result.value.run.approval;
    vi.spyOn(forge, "run").mockResolvedValue(result);
    await command("runs");
    await click(row(1005));
    expect(region().textContent).toContain("Waits for your yes");
    expect(region().textContent).not.toContain("Let it run");
  });

  test("only a reviewed fork commit can start, with no success notice", async () => {
    const forge = setup();
    const result = await forge.run({ run: "1002" });
    if (!result.ok) throw new Error();
    const approval = {
      login: "bay",
      fork: "bay/widget",
      number: 42,
      files: [".github/workflows/build.yml"],
    };
    const held = {
      ...result.value.run,
      result: "needs-action" as const,
      canRerun: false,
      approval,
    };
    const read = vi.spyOn(forge, "run").mockResolvedValue(ok({ ...result.value, run: held }));
    const send = vi.spyOn(forge, "approveRun").mockResolvedValue(ok({ run: held }));
    await command("runs");
    await click(row(1002));
    expect(region().textContent).toContain("Waits for your yes");
    for (const word of ["PR #42", "@bay", "bay/widget", ...approval.files])
      expect(region().textContent).toContain(word);
    await press("Let it run");
    const dialog = screen.getByRole("dialog");
    for (const word of [
      "@bay",
      "bay/widget",
      "Commit · " + held.headCommit,
      ...approval.files,
      "minutes",
      "workflows allow",
    ])
      expect(dialog.textContent).toContain(word);
    expect(send).not.toHaveBeenCalled();
    const newer = { ...held, headCommit: "b".repeat(40), approval: { ...approval, files: [] } };
    read.mockResolvedValue(ok({ ...result.value, run: newer }));
    await confirm();
    expect(send).not.toHaveBeenCalled();
    await press("Let it run");
    expect(screen.getByRole("dialog").textContent).toContain("No changes in .github.");
    await confirm();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      run: "1002",
      headCommit: newer.headCommit,
    });
    expect(region().textContent).not.toContain("accepted");
  });

  test("a failed run reruns by its opaque id once per click, and cancel asks with workflow and attempt, never on dismissal", async () => {
    const forge = await open(1002);
    const result = await forge.run({ run: "1002" });
    if (!result.ok) throw Error();
    const send = vi.spyOn(forge, "rerunRun").mockResolvedValue(ok({ run: result.value.run }));
    await command("rerunFailed");
    expect(send).toHaveBeenCalledExactlyOnceWith({ ...checks, run: "1002", failedOnly: true });
    expect(region().textContent).toContain("Rerun request accepted.");
    await press("Rerun all jobs");
    await act(async () => {
      fireEvent.click(button("Rerun all jobs"), { detail: 2 });
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.lastCall?.[0]).toEqual({ ...checks, run: "1002", failedOnly: false });
    await act(async () => goBack());
    await click(row(1003));
    const cancel = vi.spyOn(forge, "cancelRun");
    expect(cmd("rerunFailed").available()).toBe(false);
    await press("Cancel run");
    const dialog = screen.getByRole("dialog", { name: "Cancel run #3?" });
    expect(dialog.textContent).toContain("CI · Attempt 1");
    await click(within(dialog).getByText("Cancel"));
    expect(cancel).not.toHaveBeenCalled();
    await press("Cancel run");
    await confirm();
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ ...checks, run: "1003", expectedAttempt: 1 });
    expect(region().textContent).toContain("Cancellation request accepted.");
  });
  test("a changed login before dispatch stops the write and retains the draft", async () => {
    const forge = await open();
    const send = vi.spyOn(forge, "addComment");
    await press("Comment");
    change("Comment", "private");
    vi.spyOn(forge, "account").mockResolvedValueOnce(ok({ state: "signed-in", login: "other" }));
    await press("Post comment");
    expect(send).not.toHaveBeenCalled();
    expect(region().textContent).toContain("Nothing sent.");
    expect(field("Comment").value).toBe("private");
    expect(button("Post comment").hasAttribute("disabled")).toBe(true);
  });
  test("an uncertain reply is plain, keeps the draft and never authorises another write", async () => {
    const forge = await open();
    const send = vi
      .spyOn(forge, "addComment")
      .mockResolvedValueOnce(failed("[link](https://example.org)\u202e", "uncertain"));
    await press("Comment");
    change("Comment", "held");
    await press("Post comment");
    expect(actions().querySelector("a")).toBeNull();
    expect(actions().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(field("Comment").value).toBe("held");
    expect(region().textContent).toContain("may have happened");
    expect(button("Post comment").hasAttribute("disabled")).toBe(true);
    await press("Load again");
    expect(field("Comment").value).toBe("held");
    expect(button("Post comment").hasAttribute("disabled")).toBe(true);
    change("Comment", "new text");
    expect(button("Post comment").hasAttribute("disabled")).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });
  test("read-only permissions hide actions and commands, including failed jobs on a successful run", async () => {
    const forge = setup();
    const r = await forge.issue({ number: 2 });
    if (!r.ok) throw Error();
    r.value.issue.viewer = { canEdit: false, canComment: false };
    vi.spyOn(forge, "issue").mockResolvedValue(r);
    await command("issues");
    await click(row(2));
    expect(within(actions()).queryAllByRole("button")).toHaveLength(0);
    expect(
      within(region())
        .queryAllByRole("button", { hidden: true })
        .map((b) => b.textContent),
    ).not.toContain("Comment");
    expect(within(region()).queryByRole("button", { name: "Labels" })).toBeNull();
    expect(cmd("comment").available()).toBe(false);
    await command("runs");
    await click(row(1001));
    expect(cmd("rerunFailed").available()).toBe(false);
    const shown = within(region())
      .getAllByRole("button", { hidden: true })
      .map((b) => b.textContent);
    expect(shown).toContain("Rerun all jobs");
    expect(shown).not.toContain("Rerun failed jobs");
  });
  test("a project holds 32 drafts and refuses a 33rd without dropping work", () => {
    const work = projectWork();
    for (let i = 0; i <= 32; i++) {
      const key = String(i);
      work.set(key, { drafts: new Map() });
      expect(
        remember(work, key, { form: "addComment", draft: { ...initial("addComment"), body: key } }),
      ).toBe(i < 32);
    }
    expect(work.get("0")?.drafts.get("addComment")?.draft.body).toBe("0");
    work.get("0")!.drafts.clear();
    expect(remember(work, "32", { form: "addComment", draft: initial("addComment") })).toBe(true);
  });

  test("a label added at the same timestamp blocks a replacement", async () => {
    const forge = await open(1);
    const send = vi.spyOn(forge, "setLabels");
    await press("Labels");
    await press("Remove label design");
    const latest = await forge.issue({ number: 1 });
    if (!latest.ok) throw Error();
    const { issue } = latest.value;
    issue.labels = [...issue.labels, { ...issue.labels[0]!, name: "backend" }];
    vi.spyOn(forge, "issue").mockResolvedValue(latest);
    await press("Apply");
    expect(send).not.toHaveBeenCalled();
    expect(button("Apply").hasAttribute("disabled")).toBe(true);
  });

  test("metadata changes require Apply and support clearing each whole field", async () => {
    const forge = await open(1);
    const labels = vi.spyOn(forge, "setLabels"),
      people = vi.spyOn(forge, "setAssignees"),
      milestone = vi.spyOn(forge, "setMilestone");
    await press("Labels");
    await press("Remove label design");
    fireEvent.blur(field("Label"));
    fireEvent.keyDown(field("Label"), { key: "Escape" });
    expect(labels).not.toHaveBeenCalled();
    await press("Labels");
    await press("Apply");
    expect(labels).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      number: 1,
      expectedUpdatedAt: expect.any(Number),
      labels: [],
    });
    await press("Assignees");
    await press("Remove assignee ada");
    await press("Apply");
    expect(people).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      number: 1,
      expectedUpdatedAt: expect.any(Number),
      assignees: [],
    });
    await press("Milestone");
    change("Milestone number", "");
    await press("Apply");
    expect(milestone).toHaveBeenCalledExactlyOnceWith({
      ...checks,
      number: 1,
      expectedUpdatedAt: expect.any(Number),
      milestone: null,
    });
  });

  test("server outcomes distinguish accepted, uncertain, partial, conflict and refused changes", () => {
    for (const message of [
      "Created issue #42. Load it again.",
      "Edited the issue. Load it again.",
      "Changed the issue state. Load it again.",
      "GitHub accepted the request. Load the issue again.",
      "GitHub accepted the cancellation. Load the run again.",
      "GitHub accepted the rerun. Load the run again.",
    ]) {
      expect(
        classifyFailure({ code: "forge_failed", message: message + " More details." }),
      ).toEqual({
        confirmed: true,
        uncertain: false,
        blocked: true,
        commented: false,
        conflict: false,
      });
    }
    expect(
      classifyFailure({ message: "Commented. Changed the issue state. Load it again." }),
    ).toMatchObject({ commented: true, confirmed: true, blocked: true });
    expect(
      classifyFailure({ message: "Commented. The change may have happened. Load the item again." }),
    ).toMatchObject({ commented: true, uncertain: true, blocked: true });
    expect(classifyFailure({ message: "Commented. Refused." })).toMatchObject({
      commented: true,
      confirmed: false,
      uncertain: false,
    });
    expect(classifyFailure({ message: "Refused.", code: "forge_conflict" })).toMatchObject({
      conflict: true,
      blocked: false,
    });
    for (const code of ["forge_signed_out", "forge_rate_limited", "forge_unavailable", "uncertain"])
      expect(classifyFailure({ message: "Wait", code }).blocked).toBe(true);
    expect(classifyFailure({ message: "No. Created issue #2.", code: "forge_failed" })).toEqual({
      confirmed: false,
      uncertain: false,
      commented: false,
      blocked: false,
      conflict: false,
    });
  });
});

describe("pull request actions", () => {
  beforeEach(showEverythingInForge);

  const head = "a".repeat(40);
  const moved = "b".repeat(64);
  const destination = {
    repository: { forge: "github", owner: "example", name: "p1" },
    login: "ada",
    number: 100,
  } as const;
  const actions = () => screen.getByRole("region", { name: "Forge actions" });
  const forgeView = () => screen.getByRole("region", { name: "Forge" });
  const dialog = () => screen.getByRole("dialog");
  const button = (name: string | RegExp) => actionButton(forgeView(), name);
  const field = (name: string) => within(actions()).getByLabelText<HTMLInputElement>(name);
  const change = (name: string, value: string) =>
    fireEvent.change(field(name), { target: { value } });
  const click = async (el: HTMLElement, options = {}) => {
    await act(async () => {
      fireEvent.click(el, options);
    });
  };
  const press = (name: string | RegExp) => click(button(name));
  const confirm = () => click(within(dialog()).getByText("Confirm"));
  const cmd = (id: string) => commandById("forge." + id);
  const run = async (id: string) => {
    await act(async () => {
      expect(runCommand(cmd(id))).toBe(true);
    });
  };
  const choice = async (name: string) => {
    await click(field("Merge method"));
    fireEvent.pointerDown(screen.getByRole("option", { name }));
    await click(screen.getByRole("option", { name }));
  };
  function setup() {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
    const forge = createMockForgeSource("p1", "s");
    source.forge = () => forge;
    renderApp({ source });
    return forge;
  }
  const show = async (number = 100) =>
    act(async () =>
      showView({
        kind: "forge",
        project: "p1",
        machine: "local",
        tab: "pullRequests",
        item: String(number),
      }),
    );
  test("Revert opens the new draft in the same project without a confirmation", async () => {
    const forge = setup();
    await act(async () =>
      showView({
        kind: "forge",
        project: "p1",
        machine: "local",
        tab: "pullRequests",
        item: "104",
        origin: { session: "s", url: "https://github.com/example/p1/pull/104" },
      }),
    );
    const send = vi.spyOn(forge, "revertPullRequest");
    await press("Revert");
    const form = within(dialog());
    expect(form.getByLabelText<HTMLInputElement>("Title").value).toBe(
      'Revert "Update the sidebar 104"',
    );
    expect(form.getByLabelText<HTMLTextAreaElement>("Description").value).toBe("Reverts #104.");
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "  " } });
    const submit = form.getByRole("button", { name: "Create pull request" });
    expect(submit.hasAttribute("disabled")).toBe(true);
    fireEvent.change(form.getByLabelText("Title"), { target: { value: "Undo" } });
    fireEvent.change(form.getByLabelText("Description"), { target: { value: "Try later" } });
    await click(form.getByRole("checkbox", { name: "Draft" }));
    await click(submit);
    expect(send).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      number: 104,
      title: "Undo",
      body: "Try later",
      draft: true,
    });
    expect(currentView(getHistory())).toMatchObject({ item: "160", project: "p1" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(button("Ready for review").hasAttribute("disabled")).toBe(false);
  });
  test("Revert uses the number when the original title would be too long", async () => {
    const forge = await open(104);
    const result = await forge.pullRequest({ number: 104 });
    if (!result.ok) throw Error(result.failure.message);
    const pull = { ...result.value.pullRequest, title: "a".repeat(256) };
    expect(newPullEdit("revertPullRequest", pull).draft.title).toBe("Revert #104");
  });
  test("a pending revert locks the fields and stays open until the new pull opens", async () => {
    const forge = await open(104);
    const held = deferred<Outcome<Reply<"revertPullRequest">>>();
    const send = vi.spyOn(forge, "revertPullRequest").mockReturnValue(held.promise);
    await press("Revert");
    const form = within(dialog());
    await click(form.getByText("Create pull request"));
    const title = form.getByLabelText<HTMLInputElement>("Title");
    const body = form.getByLabelText<HTMLTextAreaElement>("Description");
    const draft = form.getByRole("checkbox", { name: "Draft" });
    expect(title.readOnly).toBe(true);
    expect(body.readOnly).toBe(true);
    expect(draft.hasAttribute("data-disabled")).toBe(true);
    fireEvent.change(body, { target: { value: "later" } });
    await click(draft);
    fireEvent.keyDown(title, { key: "Escape" });
    expect(dialog().contains(title)).toBe(true);
    expect(form.queryByRole("button", { name: "Close" })).toBeNull();
    const cancel = form.getByRole("button", { name: "Cancel" });
    expect(cancel.hasAttribute("disabled")).toBe(true);
    await click(cancel);
    await act(async () => held.resolve(ok({ number: 105 })));
    expect(send).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(currentView(getHistory())).toMatchObject({ item: "105" });
  });
  test("a late revert reply does not move you from another pull", async () => {
    const forge = await open(104);
    const held = deferred<Outcome<Reply<"revertPullRequest">>>();
    const send = vi.spyOn(forge, "revertPullRequest").mockReturnValue(held.promise);
    await press("Revert");
    await click(within(dialog()).getByText("Create pull request"));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ draft: false }));
    await show(101);
    await act(async () => held.resolve(ok({ number: 160 })));
    expect(currentView(getHistory())).toMatchObject({ item: "101" });
  });
  test("a conflict keeps the revert open on the original pull", async () => {
    const forge = await open(104);
    vi.spyOn(forge, "revertPullRequest").mockResolvedValue(
      failed("GitHub found conflicts.", "forge_conflict"),
    );
    await press("Revert");
    await click(within(dialog()).getByText("Create pull request"));
    expect(within(dialog()).getByRole("alert").textContent).toBe("GitHub found conflicts.");
    expect(currentView(getHistory())).toMatchObject({ item: "104" });
  });
  async function open(n = 100) {
    const forge = setup();
    await show(n);
    return forge;
  }
  async function files() {
    await click(within(forgeView()).getByRole("tab", { name: "Files" }));
    await press("README.md");
  }
  async function line() {
    await files();
    await press("Select old line 1");
    await click(button("Select old line 2"), { shiftKey: true });
    expect(actions().textContent).toContain("README.md old lines 1–2");
    await press("Comment on selected lines");
    change("Line comment", "please keep");
  }
  const canUnload = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  test("leaving the page needs confirmation until the last pending comment is discarded", async () => {
    await open();
    await line();
    await press("Start a review");
    expect(canUnload()).toBe(false);
    expect(field("Pending comment 1").value).toBe("please keep");
    await press("Discard comment 1");
    expect(canUnload()).toBe(true);
  });
  test("pending lines stay local through Back and a session link and post in a single review", async () => {
    const forge = await open();
    const single = vi.spyOn(forge, "lineComment");
    const review = vi.spyOn(forge, "review");
    await line();
    await press("Start a review");
    change("Pending comment 1", "edited");
    await press("Select new line 1");
    await press("Comment on selected lines");
    change("Line comment", "second");
    await press("Add to review");
    await press("Discard comment 2");
    await act(async () => goBack());
    await click(within(dialog()).getByText("Stay"));
    expect(field("Pending comment 1").value).toBe("edited");
    const waiting = () => within(forgeView()).getByRole("region", { name: "Your review" });
    expect(waiting().textContent).toContain("1 comment waits to be sent");
    expect(within(forgeView()).getByText("Waits to be sent with your review")).toBeTruthy();
    await click(within(forgeView()).getByRole("tab", { name: "Overview" }));
    expect(waiting()).toBeTruthy();
    await press(/^Session s/);
    await click(within(dialog()).getByText("Leave"));
    expect(currentView(getHistory())).toEqual({ kind: "session", id: "s" });
    expect(canUnload()).toBe(false);
    await act(async () => goBack());
    await click(within(waiting()).getByRole("button", { name: "Finish review" }));
    expect(field("Pending comment 1").value).toBe("edited");
    await click(within(actions()).getByRole("radio", { name: "Request changes" }));
    change("Review body", "change this");
    expect(review).not.toHaveBeenCalled();
    await press("Submit review");
    expect(canUnload()).toBe(true);
    expect(review).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      commit: head,
      event: "request-changes",
      body: "change this",
      comments: [{ path: "README.md", side: "old", startLine: 1, line: 2, body: "edited" }],
    });
    expect(single).not.toHaveBeenCalled();
    expect(within(forgeView()).queryByRole("region", { name: "Your review" })).toBeNull();
    await act(async () => goForward());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  test("a posted line refreshes threads and replies and resolution use only the thread id", async () => {
    const forge = await open();
    const single = vi.spyOn(forge, "lineComment");
    const reply = vi.spyOn(forge, "reply");
    const resolve = vi.spyOn(forge, "resolveThread");
    await line();
    await press("Add single comment");
    expect(single).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      path: "README.md",
      side: "old",
      startLine: 1,
      line: 2,
      body: "please keep",
      commit: head,
    });
    const thread = () =>
      within(within(forgeView()).getByRole("group", { name: "README.md old line 1–2" }));
    expect(thread().getByText(/please keep/)).toBeTruthy();
    const response = await single.mock.results[0]!.value;
    if (!response.ok) throw Error();
    const id = "thread-" + response.value.comment.id;
    await click(thread().getByText("Reply"));
    change("Reply", "thanks");
    await press("Post reply");
    expect(reply).toHaveBeenCalledExactlyOnceWith({ ...destination, thread: id, body: "thanks" });
    await click(thread().getByText("Resolve"));
    await click(thread().getByText("Unresolve"));
    expect(resolve.mock.calls).toEqual(
      [true, false].map((resolved) => [{ ...destination, thread: id, resolved }]),
    );
  });
  test("only approvals allow an empty body and the cut description stays out of title edits", async () => {
    const forge = await open();
    const edit = vi.spyOn(forge, "editPullRequest");
    const review = vi.spyOn(forge, "review");
    await press("Edit");
    expect(field("Body").readOnly).toBe(true);
    change("Title", " New title ");
    await press("Save");
    expect(edit).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      title: "New title",
      expectedUpdatedAt: Date.UTC(2026, 9, 1) - 100000,
    });
    await run("review");
    expect(button("Submit review").hasAttribute("disabled")).toBe(true);
    await click(within(actions()).getByRole("radio", { name: "Approve" }));
    await press("Submit review");
    expect(review).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      event: "approve",
      body: "",
      commit: head,
      comments: [],
    });
  });
  test("unknown mergeability allows squash after an exact question", async () => {
    const forge = await open(106);
    const merge = vi.spyOn(forge, "merge");
    await run("merge");
    await choice("merge");
    change("Title", " custom ");
    change("Merge message", "message\u202e");
    await choice("squash");
    fireEvent.keyDown(field("Merge message"), { key: "Enter", ctrlKey: true });
    expect(merge).not.toHaveBeenCalled();
    const text = dialog().textContent;
    for (const part of [
      "Merge pull request #106?",
      "example/p1 · @ada",
      "Base main",
      "Method squash",
      head,
      "Update the sidebar 106",
      "custom",
    ])
      expect(text).toContain(part);
    expect(dialog().querySelector("[data-hidden-character]")).toBeTruthy();
    await click(within(dialog()).getByText("Cancel"));
    expect(merge).not.toHaveBeenCalled();
    await press("Merge pull request");
    await confirm();
    expect(merge).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      number: 106,
      expectedHead: head,
      expectedBase: "main",
      method: "squash",
      title: "custom",
      message: "message\u202e",
    });
    expect(actions().textContent).toContain("c".repeat(40));
    expect(cmd("merge").available()).toBe(false);
    expect(within(actions()).queryByText(/^(Close|Reopen)$/)).toBeNull();
    await show(101);
    await run("merge");
    expect(field("Merge method").textContent).toContain("squash");
  });
  test("a refusal is plain, preserves the message and never starts automatic merging", async () => {
    const forge = await open(105);
    const merge = vi
      .spyOn(forge, "merge")
      .mockResolvedValueOnce(failed("**No**\u202e", "merge_refused"));
    const auto = vi.spyOn(forge, "setAutoMerge");
    await press("Merge");
    await choice("squash");
    change("Merge message", "keep");
    await press("Merge pull request");
    await confirm();
    expect(actions().textContent).toContain("merge_refused **No**");
    expect(actions().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(field("Merge message").value).toBe("keep");
    expect(merge).toHaveBeenCalledTimes(1);
    expect(auto).not.toHaveBeenCalled();
    await press("Set automatic merging");
    expect(button("Enable automatic merging").hasAttribute("disabled")).toBe(true);
    await choice("rebase");
    await press("Enable automatic merging");
    expect(actions().textContent).toContain("enabled by rebase");
    await press("Disable automatic merging");
    const base = { ...destination, number: 105 };
    expect(auto.mock.calls).toEqual([
      [{ ...base, enabled: true, method: "rebase", expectedHead: head }],
      [{ ...base, enabled: false }],
    ]);
  });
  test("more reviewers keep the query, earlier names and selections", async () => {
    const forge = await open();
    const choices = vi.spyOn(forge, "choices");
    const base = { labels: { items: [], more: false }, milestones: { items: [], more: false } };
    choices
      .mockResolvedValueOnce(
        ok({
          ...base,
          assignable: { items: [{ login: "sky" }, { login: "lee" }], more: true },
          teams: { items: [], more: true },
          next: "later",
        }),
      )
      .mockResolvedValueOnce(
        ok({
          ...base,
          assignable: { items: [{ login: "winter" }], more: false },
          teams: { items: [{ slug: "web" }], more: false },
        }),
      );
    await press("Ask for a review");
    await press("sky");
    fireEvent.change(within(forgeView()).getByLabelText("Find people or teams"), {
      target: { value: "web" },
    });
    await press("Load more reviewers");
    expect(choices).toHaveBeenLastCalledWith({ reviewers: true, cursor: "later" });
    expect(within(forgeView()).queryByRole("button", { name: "winter" })).toBeNull();
    await press("example/web");
    for (const label of ["Remove sky", "lee", "winter"]) expect(button(label)).toBeTruthy();
    expect(within(forgeView()).queryByRole("button", { name: "Load more reviewers" })).toBeNull();
  });
  test("choosing reviewers stays local until confirmed and take back keeps other requests", async () => {
    const forge = await open();
    const ask = vi.spyOn(forge, "requestReviews");
    await press("Ask for a review");
    const field = within(forgeView()).getByLabelText("Find people or teams");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(document.activeElement).toBe(button("lee"));
    fireEvent.keyDown(button("lee"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(button("sky"));
    fireEvent.keyDown(button("sky"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(button("lee"));
    fireEvent.keyDown(button("lee"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(field);
    fireEvent.change(within(forgeView()).getByLabelText("Find people or teams"), {
      target: { value: "le" },
    });
    expect(within(forgeView()).queryByRole("button", { name: "sky" })).toBeNull();
    await press("lee");
    expect(button("Remove lee").textContent).toBe("");
    await press("Remove lee");
    await press("lee");
    await press("example/web");
    expect(ask).not.toHaveBeenCalled();
    await press("Ask for a review");
    expect(ask).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      reviewers: ["lee"],
      teams: ["web"],
      remove: false,
    });
    await press("Take back request for example/web");
    expect(ask).toHaveBeenLastCalledWith({
      ...destination,
      reviewers: [],
      teams: ["web"],
      remove: true,
    });
    expect(button("Take back request for lee")).toBeTruthy();
  });
  test("cancel without notifying anyone and keep the selection on a refusal", async () => {
    const forge = await open(103);
    const ask = vi
      .spyOn(forge, "requestReviews")
      .mockResolvedValueOnce(failed("GitHub refused the request.", "forge_failed"));
    await press("Ask for a review");
    await press("lee");
    await press("Cancel");
    expect(ask).not.toHaveBeenCalled();
    await press("Ask for a review");
    expect(button("Ask for a review").hasAttribute("disabled")).toBe(true);
    await press("sky");
    await press("Ask for a review");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(button("Remove sky")).toBeTruthy();
    expect(actions().textContent).toContain("GitHub refused the request.");
  });
  test("an open pull without permission shows waiting and past reviewers without controls", async () => {
    const forge = setup();
    const read = forge.pullRequest;
    forge.pullRequest = async (p) => {
      const reply = await read(p);
      if (reply.ok) {
        const pull = reply.value.pullRequest;
        expect(pull.state).toBe("open");
        pull.viewer.canRequestReviews = false;
        pull.requestedReviewers = [{ login: "lee" }];
        pull.reviews = [{ author: { login: "sky" }, state: "approved", submittedAt: 1 }];
      }
      return reply;
    };
    await show(101);
    const reviewers = within(forgeView()).getByRole("region", { name: "Reviewers" });
    expect(reviewers.textContent).toContain("lee");
    expect(reviewers.textContent).toContain("sky");
    expect(within(reviewers).queryAllByRole("button")).toHaveLength(0);
  });
  test("ask again by the review and hide requests when the pull closes", async () => {
    const forge = setup();
    const read = forge.pullRequest;
    forge.pullRequest = async (p) => {
      const reply = await read(p);
      if (reply.ok)
        reply.value.pullRequest.reviews = [
          { author: { login: "sky" }, state: "approved", submittedAt: 1 },
        ];
      return reply;
    };
    const ask = vi.spyOn(forge, "requestReviews");
    await show(101);
    await press("Ask again for sky");
    expect(ask).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      number: 101,
      remove: false,
      reviewers: ["sky"],
      teams: [],
    });
    expect(button("Take back request for sky")).toBeTruthy();
    await show(107);
    expect(within(forgeView()).queryByRole("button", { name: "Ask for a review" })).toBeNull();
    expect(within(forgeView()).queryByRole("button", { name: "Ask again for sky" })).toBeNull();
  });
  test("draft, ready, close and reopen follow the current state", async () => {
    const forge = await open();
    const draft = vi.spyOn(forge, "setDraft");
    const state = vi.spyOn(forge, "setPullRequestState");
    await press("Convert to draft");
    await press("Ready for review");
    expect(draft.mock.calls).toEqual([true, false].map((draft) => [{ ...destination, draft }]));
    await press("Close");
    expect(dialog().textContent).toContain(
      "Close pull request #100? It will be closed without merging.",
    );
    expect(state).not.toHaveBeenCalled();
    await confirm();
    await press("Reopen");
    expect(state.mock.calls).toEqual(
      ["closed", "open"].map((state) => [{ ...destination, state }]),
    );
  });
  test("a comment begun and left shows that it waits", async () => {
    await open();
    await click(within(forgeView()).getByRole("tab", { name: "Activity" }));
    const box = () =>
      within(forgeView()).getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
    const leave = (value: string) => {
      fireEvent.change(box(), { target: { value } });
      fireEvent.keyDown(box(), { key: "Escape" });
    };
    await press("Write a comment");
    leave(" ");
    await press("Write a comment");
    leave("looks good");
    await press("Continue your comment");
    expect(box().value).toBe("looks good");
    await press("Discard draft");
    expect(button("Write a comment")).toBeTruthy();
  });
  test("comment preview, dismissal, repeated keys and double clicks require one explicit send", async () => {
    const forge = await open();
    const post = vi.spyOn(forge, "addComment");
    const trigger = button("More actions");
    trigger.focus();
    await run("comment");
    const body = "**hello**\u202e <img src='x'> ![](https://example.org/image)";
    change("Comment", body);
    expect(actions().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(actions().textContent).toContain("sent from Whaleshark");
    await press("Preview");
    expect(actions().querySelector("strong")?.textContent).toBe("hello");
    expect(actions().querySelector("img")).toBeNull();
    await press("Write");
    fireEvent.keyDown(field("Comment"), { key: "Escape" });
    expect(document.activeElement).toBe(trigger);
    await press("Comment");
    const enter = (options = {}) =>
      fireEvent.keyDown(field("Comment"), { key: "Enter", ctrlKey: true, ...options });
    enter({ repeat: true });
    enter({ isComposing: true });
    await click(button("Post comment"), { detail: 2 });
    expect(post).not.toHaveBeenCalled();
    await act(async () => {
      enter();
      enter();
      fireEvent.click(button("Post comment"));
    });
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...destination, body });
    await press("Comment");
    expect(field("Comment").value).toBe("");
  });
  test("a comment is written at the end of the activity, and stays when another tab opens", async () => {
    const forge = await open();
    const post = vi.spyOn(forge, "addComment");
    const tab = (name: string) => click(within(forgeView()).getByRole("tab", { name }));
    await tab("Activity");
    const last = within(forgeView()).getAllByRole("article").at(-1)!;
    await press("Write a comment");
    const box = within(forgeView()).getByLabelText<HTMLTextAreaElement>("Comment");
    expect(document.activeElement).toBe(box);
    expect(last.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.change(box, { target: { value: "looks good" } });
    await tab("Overview");
    expect(field("Comment").value).toBe("looks good");
    await tab("Activity");
    await press("Post comment");
    expect(post).toHaveBeenCalledExactlyOnceWith({ ...destination, body: "looks good" });
  });
  async function writeComment() {
    await open();
    await click(within(forgeView()).getByRole("tab", { name: "Activity" }));
    const opener = button("Write a comment");
    opener.focus();
    await press("Write a comment");
    const comment = () => within(forgeView()).queryByRole("textbox", { name: "Comment" });
    fireEvent.change(comment()!, { target: { value: "looks good" } });
    return { opener, comment };
  }
  test.each(["Escape", "Cancel"])(
    "after %s the keyboard is on the button that opened the comment, once it shows again",
    async (way) => {
      const { opener, comment } = await writeComment();
      const formAtFocus: unknown[] = [];
      opener.addEventListener("focus", () => formAtFocus.push(comment()));
      if (way === "Escape") fireEvent.keyDown(comment()!, { key: "Escape" });
      else {
        button(way).focus();
        await press(way);
      }
      expect(document.activeElement).toBe(opener);
      expect(formAtFocus).toEqual([null]);
    },
  );
  test("after a comment is posted the keyboard is on the title of the item", async () => {
    await writeComment();
    button("Post comment").focus();
    await press("Post comment");
    await waitFor(() => expect(document.activeElement?.tagName).toBe("H2"));
  });
  test("a moved head before merge never rebinds or dispatches", async () => {
    const forge = await open(108);
    const send = vi.spyOn(forge, "merge");
    await press("Merge");
    await choice("squash");
    const detail = await forge.pullRequest({ number: 108 });
    if (!detail.ok) throw Error();
    detail.value.pullRequest.headCommit = moved;
    vi.spyOn(forge, "pullRequest").mockResolvedValue(detail);
    await press("Merge pull request");
    await confirm();
    expect(send).not.toHaveBeenCalled();
    expect(forgeView().textContent).toContain(moved);
    expect(actions().textContent).toContain("Nothing sent");
    expect(actions().textContent).toContain(head);
    expect(button("Merge pull request").hasAttribute("disabled")).toBe(true);
    await press("Use latest version");
    expect(field("Merge method").textContent).toContain("Choose a method");
  });
  test("viewer and thread capabilities and offered methods restrict forms and commands", async () => {
    const forge = setup();
    const data = await forge.pullRequest({ number: 100 });
    if (!data.ok) throw Error();
    const p = data.value.pullRequest;
    p.viewer = { canEdit: false, canMerge: false, canReview: false };
    Object.assign(p.threads[0]!, { canReply: false, canResolve: false });
    vi.spyOn(forge, "pullRequest").mockResolvedValue(data);
    await show();
    for (const name of ["Edit", "Merge", "Reply", "Resolve"])
      expect(within(forgeView()).queryByRole("button", { name })).toBeNull();
    expect(cmd("merge").available()).toBe(false);
    await run("review");
    expect(within(actions()).getAllByRole("radio")).toHaveLength(1);
    expect(within(actions()).getByRole("radio", { name: "Comment" })).toBeTruthy();
    p.viewer.canMerge = true;
    p.mergeMethods = [];
    await run("refresh");
    expect(cmd("merge").available()).toBe(false);
    p.mergeMethods = ["squash"];
    await run("refresh");
    await run("merge");
    await click(field("Merge method"));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["squash"]);
  });
});

describe("forms", () => {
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
          {tools.mergeStep && (
            <button disabled={tools.mergeStep.disabled} onClick={tools.mergeStep.run}>
              {tools.mergeStep.label}
            </button>
          )}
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
      if (mode === "merged") {
        expect(screen.queryByText(/^(Close|Reopen)$/)).toBeNull();
        expect(screen.queryByText("Revert")).toBeNull();
      }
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
        base: pull.base,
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
      test(
        form + " requires explicit confirmation after each change to a partial set",
        async () => {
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
        },
      );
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
});
