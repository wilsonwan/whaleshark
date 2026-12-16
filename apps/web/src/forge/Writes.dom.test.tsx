import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack, goForward } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { closePalette, openPalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";
import * as overlays from "../shell/overlays";
import { registerMove } from "../worktrees/move-command";
import { classifyFailure, projectWork, remember } from "./work";
import { initial } from "./draft";
import { showEverythingInForge, actionButton } from "../test/forge";

beforeEach(showEverythingInForge);

const region = () => screen.getByRole("region", { name: "Forge" });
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
  await press("Create issue");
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
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain("Changed");
});
test("a changed timestamp never silently advances the edited version", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "editIssue");
  await press("Edit");
  change("Body", "my work");
  const r = await forge.issue({ number: 2 });
  if (!r.ok) throw Error();
  r.value.issue.updatedAt++;
  r.value.issue.title = "Remote title";
  vi.spyOn(forge, "issue").mockResolvedValue(r);
  await press("Save");
  expect(send).not.toHaveBeenCalled();
  expect(field("Body").value).toBe("my work");
  await press("Use latest version");
  expect(field("Title").value).toBe("Remote title");
  await press("Save");
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...checks,
    number: 2,
    body: "my work",
    expectedUpdatedAt: r.value.issue.updatedAt,
  });
});
test("comments guard shortcuts, take one request and keep edits made after sending", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"addComment">>>();
  const send = vi.spyOn(forge, "addComment").mockReturnValueOnce(held.promise);
  await command("comment");
  change("Comment", "first");
  const enter = (extra = {}) =>
    fireEvent.keyDown(field("Comment"), { key: "Enter", ctrlKey: true, ...extra });
  await act(async () => {
    enter({ repeat: true });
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
test("a failed run uses its opaque id, accepts an unchanged result and ignores a second click", async () => {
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
});
test("cancel asks with workflow and attempt, never on dismissal", async () => {
  const forge = await open(1003);
  const send = vi.spyOn(forge, "cancelRun");
  expect(cmd("rerunFailed").available()).toBe(false);
  await press("Cancel run");
  const dialog = screen.getByRole("dialog", { name: "Cancel run #3?" });
  expect(dialog.textContent).toContain("CI · Attempt 1");
  await click(within(dialog).getByText("Cancel"));
  expect(send).not.toHaveBeenCalled();
  await press("Cancel run");
  await confirm();
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...checks, run: "1003" });
  expect(region().textContent).toContain("Cancellation request accepted.");
});
test.each(["signed-out", "login", "repository", "item", "permission", "refusal"] as const)(
  "a changed %s before dispatch stops the write and retains the draft",
  async (mode) => {
    const forge = await open();
    const send = vi.spyOn(forge, "addComment");
    await press("Comment");
    change("Comment", "private");
    const item = await forge.issue({ number: 2 });
    if (!item.ok) throw Error();
    if (mode === "login" || mode === "signed-out")
      vi.spyOn(forge, "account").mockResolvedValueOnce(
        ok(
          mode === "login"
            ? { state: "signed-in", login: "other" }
            : { state: "signed-out", message: "Sign in" },
        ),
      );
    else {
      if (mode === "repository") item.value.repository = { ...checks.repository, name: "other" };
      if (mode === "item") item.value.issue.number = 3;
      if (mode === "permission") item.value.issue.viewer.canComment = false;
      vi.spyOn(forge, "issue").mockResolvedValueOnce(
        mode === "refusal" ? failed("wait", "forge_rate_limited") : item,
      );
    }
    await press("Post comment");
    expect(send).not.toHaveBeenCalled();
    expect(region().textContent).toContain("Nothing sent.");
    expect(field("Comment").value).toBe("private");
    expect(button("Post comment").hasAttribute("disabled")).toBe(true);
  },
);
test.each(["forge_rate_limited", "forge_no_permission", "uncertain", "forge_failed"])(
  "a %s reply is plain, keeps the draft and never authorises another write",
  async (code) => {
    const forge = await open();
    const send = vi
      .spyOn(forge, "addComment")
      .mockResolvedValueOnce(
        failed(
          (code === "forge_failed" ? "The change may have happened. " : "") +
            "[link](https://example.org)\u202e",
          code,
        ),
      );
    await press("Comment");
    change("Comment", "held");
    await press("Post comment");
    expect(actions().querySelector("a")).toBeNull();
    expect(actions().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(field("Comment").value).toBe("held");
    if (code !== "forge_no_permission") {
      if (code !== "forge_rate_limited")
        expect(region().textContent).toContain("may have happened");
      expect(button("Post comment").hasAttribute("disabled")).toBe(true);
      await press("Load again");
      expect(field("Comment").value).toBe("held");
      if (code !== "forge_rate_limited") {
        expect(button("Post comment").hasAttribute("disabled")).toBe(true);
        change("Comment", "new text");
        expect(button("Post comment").hasAttribute("disabled")).toBe(false);
      }
    }
    expect(send).toHaveBeenCalledTimes(1);
  },
);
test.each(["refused", "wrong repository", "changed login"] as const)(
  "a %s follow-up preserves confirmed success and the last good version",
  async (mode) => {
    const forge = await open();
    const issue = await forge.issue({ number: 2 });
    if (!issue.ok) throw Error();
    const send = vi.spyOn(forge, "addComment");
    const other = {
      ...issue.value,
      repository: { ...checks.repository, name: "other" },
      issue: { ...issue.value.issue, title: "foreign" },
    };
    const read = vi
      .spyOn(forge, "issue")
      .mockResolvedValueOnce(issue)
      .mockResolvedValueOnce(mode === "refused" ? failed("Wait", "forge_rate_limited") : ok(other));
    if (mode === "changed login")
      vi.spyOn(forge, "account")
        .mockResolvedValueOnce(ok({ state: "signed-in", login: "ada" }))
        .mockResolvedValueOnce(ok({ state: "signed-in", login: "pat" }));
    await press("Comment");
    change("Comment", "text");
    await press("Post comment");
    expect(region().textContent).toContain("Comment posted.");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain("Improve navigation 2");
    expect(read).toHaveBeenCalledTimes(mode === "changed login" ? 1 : 2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(button("Load again")).toBeTruthy();
  },
);
test("a held creation blocks another attempt across navigation and its late reply cannot redirect or focus", async () => {
  const forge = setup();
  const held = deferred<Outcome<Reply<"createIssue">>>();
  const create = forge.createIssue;
  const send = vi.spyOn(forge, "createIssue").mockReturnValueOnce(held.promise);
  await command("issues");
  await press("New issue");
  change("Title", "pending");
  await press("Create issue");
  await click(row(2));
  await act(async () => goBack());
  expect(button("New issue").hasAttribute("disabled")).toBe(true);
  const focus = document.activeElement;
  const reply = await create(send.mock.calls[0]![0]);
  await act(async () => held.resolve(reply));
  expect(currentView(getHistory())).not.toHaveProperty("item");
  expect(document.activeElement).toBe(focus);
  await act(async () => goForward());
  await act(async () => goBack());
  await press("New issue");
  expect(field("Title").value).toBe("");
  expect(send).toHaveBeenCalledTimes(1);
});
test("a changed field or navigation during the sign-in check cancels dispatch", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "addComment");
  const account = vi.spyOn(forge, "account");
  await press("Comment");
  change("Comment", "first");
  for (const navigate of [false, true]) {
    const held = deferred<Outcome<Reply<"account">>>();
    account.mockReturnValueOnce(held.promise);
    await press("Post comment");
    if (navigate) await act(async () => goBack());
    else change("Comment", "edited");
    await act(async () => held.resolve(ok({ state: "signed-in", login: "ada" })));
    expect(send).not.toHaveBeenCalled();
  }
  await act(async () => goForward());
  await press("Comment");
  expect(field("Comment").value).toBe("edited");
  await press("Discard draft");
  await press("Comment");
  expect(field("Comment").value).toBe("");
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
  expect(labels).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 1, labels: [] });
  await press("Assignees");
  await press("Remove assignee ada");
  await press("Apply");
  expect(people).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 1, assignees: [] });
  await press("Milestone");
  change("Milestone number", "");
  await press("Apply");
  expect(milestone).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 1, milestone: null });
});

test("a partial replacement must be chosen afresh if the list becomes incomplete", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "setLabels");
  await press("Labels");
  const r = await forge.issue({ number: 2 });
  if (!r.ok) throw Error();
  r.value.issue.labelsMore = true;
  vi.spyOn(forge, "issue").mockResolvedValue(r);
  await press("Apply");
  expect(send).not.toHaveBeenCalled();
  await press("Use latest version");
  expect(button("Apply").hasAttribute("disabled")).toBe(true);
  await click(within(region()).getByRole("checkbox"));
  await press("Apply");
  expect(send).toHaveBeenCalledExactlyOnceWith({ ...checks, number: 2, labels: ["bug"] });
});

test("duplicate closing uses an issue selected in this repository, and changed fields dismiss the question", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "setIssueState");
  await press("Close");
  await click(within(region()).getByRole("radio", { name: "Duplicate" }));
  expect(button("Close issue").hasAttribute("disabled")).toBe(true);
  await press("Search issues");
  expect(button(/^#2 /).hasAttribute("disabled")).toBe(true);
  await press(/^#3 /);
  const input = field("Comment");
  await press("Close issue");
  expect(screen.getByRole("dialog").textContent).toContain("Duplicate of #3");
  fireEvent.change(input, { target: { value: "updated" } });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(send).not.toHaveBeenCalled();
  await press("Close issue");
  await confirm();
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...checks,
    number: 2,
    state: "closed",
    reason: "duplicate",
    duplicateOf: 3,
    comment: "updated",
  });
});

test.each(["id", "headCommit", "attempt", "workflow", "number", "canCancel"] as const)(
  "a changed %s cancels a confirmed stop",
  async (key) => {
    const forge = await open(1003);
    const send = vi.spyOn(forge, "cancelRun");
    const r = await forge.run({ run: "1003" });
    if (!r.ok) throw Error();
    Object.assign(r.value.run, {
      [key]: {
        id: "1004",
        headCommit: "b".repeat(40),
        attempt: 2,
        workflow: "another",
        number: 4,
        canCancel: false,
      }[key],
    });
    vi.spyOn(forge, "run").mockResolvedValueOnce(r);
    await press("Cancel run");
    await confirm();
    expect(send).not.toHaveBeenCalled();
    expect(region().textContent).toContain("Nothing sent");
  },
);
test("changed sign-in never inherits a comment, and restoring it restores the original text", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "addComment");
  await press("Comment");
  change("Comment", "mine");
  vi.spyOn(forge, "account").mockResolvedValueOnce(ok({ state: "signed-in", login: "other" }));
  await command("refresh");
  await press("Comment");
  expect(field("Comment").value).toBe("");
  await command("refresh");
  await press("Comment");
  expect(field("Comment").value).toBe("mine");
  expect(send).not.toHaveBeenCalled();
});
test.each(["", " ", "bad\tlogin", "a".repeat(40)])(
  "an invalid account %j disables commands and submission until reload",
  async (login) => {
    const forge = setup();
    vi.spyOn(forge, "account").mockResolvedValueOnce(ok({ state: "signed-in", login }));
    await command("issues");
    expect(cmd("newIssue").available()).toBe(false);
    expect(button("New issue").hasAttribute("disabled")).toBe(true);
    await press("Load again");
    expect(cmd("newIssue").available()).toBe(true);
  },
);
test("the rate limit blocks a partial close without losing the posted state or retrying", async () => {
  const forge = await open();
  const send = vi
    .spyOn(forge, "setIssueState")
    .mockResolvedValueOnce(failed("Commented. Wait", "forge_rate_limited"));
  const read = vi.spyOn(forge, "issue");
  await press("Close");
  change("Comment", "posted");
  await press("Close issue");
  await confirm();
  expect(read).toHaveBeenCalledTimes(1);
  expect(field("Comment").value).toBe("");
  expect(button("Close issue").hasAttribute("disabled")).toBe(true);
  read.mockResolvedValueOnce(failed("Still limited", "forge_rate_limited"));
  await press("Load again");
  expect(button("Close issue").hasAttribute("disabled")).toBe(true);
  await press("Load again");
  expect(button("Close issue").hasAttribute("disabled")).toBe(false);
  expect(send).toHaveBeenCalledTimes(1);
});

test("a creation conflict reloads the list and account once and never retries on a failed read", async () => {
  const forge = setup();
  await command("issues");
  await press("New issue");
  change("Title", "unsaved");
  const create = vi
    .spyOn(forge, "createIssue")
    .mockResolvedValueOnce(failed("Moved", "forge_conflict"));
  const original = forge.issues;
  const list = vi
    .spyOn(forge, "issues")
    .mockImplementationOnce(original)
    .mockResolvedValueOnce(failed("Wait", "forge_rate_limited"));
  await press("Create issue");
  expect(list).toHaveBeenCalledTimes(2);
  expect(field("Title").value).toBe("unsaved");
  expect(button("Create issue").hasAttribute("disabled")).toBe(true);
  await press("Load again");
  expect(button("Create issue").hasAttribute("disabled")).toBe(true);
  await press("Use latest version");
  expect(button("Create issue").hasAttribute("disabled")).toBe(false);
  expect(create).toHaveBeenCalledTimes(1);
});

test("an open dialog blocks both local Enter handlers and a held key cannot confirm", async () => {
  const forge = setup();
  await command("issues");
  const list = vi.spyOn(forge, "issues");
  const search = screen.getByRole("textbox", { name: "Search" });
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  document.body.append(dialog);
  try {
    fireEvent.keyDown(search, { key: "Enter" });
    expect(list).not.toHaveBeenCalled();
    await click(row(2));
    await press("Comment");
    const send = vi.spyOn(forge, "addComment");
    change("Comment", "test");
    await act(async () => {
      fireEvent.keyDown(field("Comment"), { key: "Enter", ctrlKey: true });
    });
    expect(send).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
  }
  await press("Close");
  await press("Close issue");
  const confirm = within(screen.getByRole("dialog")).getByText("Confirm");
  expect(fireEvent.keyDown(confirm, { key: "Enter", repeat: true })).toBe(false);
});

test("a confirmed creation reported as an error retires the submitted draft until reload", async () => {
  const forge = setup();
  const send = vi
    .spyOn(forge, "createIssue")
    .mockResolvedValue(failed("Created issue #42. Load it again.", "forge_failed"));
  await command("issues");
  await press("New issue");
  change("Title", "once");
  await press("Create issue");
  expect(button("New issue").hasAttribute("disabled")).toBe(true);
  expect(region().textContent).toContain("Created issue #42");
  await press("Load again");
  await press("New issue");
  expect(field("Title").value).toBe("");
  expect(send).toHaveBeenCalledTimes(1);
});

test.each(["before", "during"] as const)(
  "a foreign issue search %s verification blocks creation until reload",
  async (when) => {
    const forge = setup();
    const send = vi.spyOn(forge, "createIssue");
    await command("issues");
    await press("New issue");
    change("Title", "keep");
    const held = deferred<Outcome<Reply<"issues">>>();
    const page = await forge.issues({});
    if (!page.ok) throw Error();
    page.value.repository.name = "foreign";
    vi.spyOn(forge, "issues").mockReturnValueOnce(held.promise);
    await press("Search issues");
    const account = deferred<Outcome<Reply<"account">>>();
    if (when === "during") {
      vi.spyOn(forge, "account").mockReturnValueOnce(account.promise);
      await press("Create issue");
    }
    await act(async () => held.resolve(page));
    await act(async () => account.resolve(ok({ state: "signed-in", login: "ada" })));
    await press("Create issue");
    expect(send).not.toHaveBeenCalled();
    expect(button("Create issue").hasAttribute("disabled")).toBe(true);
    await press("Load again");
    expect(field("Title").value).toBe("keep");
    expect(button("Create issue").hasAttribute("disabled")).toBe(false);
  },
);

test("a foreign metadata verification blocks Apply until reload", async () => {
  const forge = await open();
  const item = await forge.issue({ number: 2 });
  if (!item.ok) throw Error();
  item.value.repository.name = "foreign";
  vi.spyOn(forge, "issue").mockResolvedValueOnce(item);
  await press("Labels");
  expect(button("Apply").hasAttribute("disabled")).toBe(true);
  await press("Load again");
  expect(button("Apply").hasAttribute("disabled")).toBe(false);
});

test("a refresh started during an edit cannot overwrite the fresh item", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"editIssue">>>();
  const edit = forge.editIssue;
  const send = vi.spyOn(forge, "editIssue").mockReturnValueOnce(held.promise);
  await press("Edit");
  change("Title", "saved title");
  await press("Save");
  const old = await forge.issue({ number: 2 });
  const refresh = deferred<Outcome<Reply<"issue">>>();
  const read = vi.spyOn(forge, "issue").mockReturnValueOnce(refresh.promise);
  await command("refresh");
  const result = await edit(send.mock.calls[0]![0]);
  await act(async () => held.resolve(result));
  await act(async () => refresh.resolve(old));
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain("saved title");
  expect(read).toHaveBeenCalledTimes(2);
  expect(region().textContent).toContain("Issue saved.");
});

test("reopening invalidates an earlier child search", async () => {
  const forge = await open();
  await press("Close");
  await press("Close issue");
  await confirm();
  await press("Add sub-issue");
  const held = deferred<Outcome<Reply<"issues">>>();
  const old = await forge.issues({});
  vi.spyOn(forge, "issues").mockReturnValueOnce(held.promise);
  await press("Search issues");
  await press("Reopen");
  await act(async () => held.resolve(old));
  expect(within(region()).queryByRole("button", { name: /^#3 / })).toBeNull();
  expect(button("Search issues").hasAttribute("disabled")).toBe(false);
});

test.each(["dismiss", "focus", "new draft"] as const)(
  "a late creation after %s updates the list without taking focus",
  async (mode) => {
    const forge = setup();
    const held = deferred<Outcome<Reply<"createIssue">>>();
    const create = forge.createIssue;
    const send = vi.spyOn(forge, "createIssue").mockReturnValueOnce(held.promise);
    await command("issues");
    await press("New issue");
    change("Title", "created title");
    await press("Create issue");
    if (mode === "dismiss") await press("Cancel");
    if (mode === "focus") screen.getByRole("button", { name: "Search" }).focus();
    if (mode === "new draft") {
      change("Title", "next");
      field("Title").focus();
    }
    const focus = document.activeElement;
    const result = await create(send.mock.calls[0]![0]);
    if (!result.ok) throw Error();
    await act(async () =>
      held.resolve(
        ok({ ...result.value, metadataFailed: "metadata warning", parentFailed: "parent warning" }),
      ),
    );
    expect(currentView(getHistory())).not.toHaveProperty("item");
    expect(document.activeElement).toBe(focus);
    expect(row(160)?.textContent).toContain("created title");
    expect(region().textContent).toContain("metadata warning parent warning");
    if (mode === "new draft") expect(field("Title").value).toBe("next");
  },
);

test("an edited body survives comparison through a cut and then a complete version", async () => {
  const forge = await open();
  const item = await forge.issue({ number: 2 });
  if (!item.ok) throw Error();
  await press("Edit");
  change("Body", "my unsaved body");
  for (const cut of [true, false]) {
    item.value.issue = {
      ...item.value.issue,
      cut,
      updatedAt: item.value.issue.updatedAt + 1,
      body: cut ? "partial" : "complete",
    };
    vi.spyOn(forge, "issue").mockResolvedValueOnce(ok({ ...item.value }));
    await command("refresh");
    await press("Use latest version");
    expect(field("Body").value).toBe("my unsaved body");
  }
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
    expect(classifyFailure({ code: "forge_failed", message: message + " More details." })).toEqual({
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

test.each([
  ["createIssue", 0, "New issue", "Create issue"],
  ["editIssue", 2, "Edit", "Save"],
  ["addComment", 2, "Comment", "Post comment"],
  ["setIssueState", 2, "Close", "Close issue"],
  ["setIssueState", 7, "Reopen", "Reopen"],
  ["setLabels", 2, "Labels", "Apply"],
  ["setAssignees", 2, "Assignees", "Apply"],
  ["setMilestone", 2, "Milestone", "Apply"],
  ["addSubIssue", 2, "Add sub-issue", "Add"],
  ["removeSubIssue", 1, "Remove #2", "Remove #2"],
  ["rerunRun", 1002, "Rerun all jobs", "Rerun all jobs"],
  ["rerunRun", 1002, "Rerun failed jobs", "Rerun failed jobs"],
  ["cancelRun", 1003, "Cancel run", "Cancel run"],
] as const)(
  "an immediate refusal sends once on double click for %s on %i via %s",
  async (method, n, op, primary) => {
    const forge = setup();
    if (n === 7) await forge.setIssueState({ ...checks, number: 7, state: "open" });
    await command(n > 1000 ? "runs" : "issues");
    if (n) await click(row(n));
    if (n === 7) {
      await press("Close");
      await press("Close issue");
      await confirm();
    }
    const send = vi
      .spyOn(forge, method)
      .mockResolvedValue(failed<never>("Refused.", "forge_no_permission"));
    if (op !== primary) await press(op);
    if (op === "New issue" || op === "Edit") change("Title", "test title");
    if (op === "Comment") change("Comment", "body");
    if (op === "Add sub-issue") {
      await press("Search issues");
      await press(/^#6 /);
    }
    const asks = op === "Close" || op === "Remove #2" || op === "Cancel run";
    for (const detail of [1, 2]) {
      if (asks) await press(primary);
      const action = asks
        ? within(screen.getByRole("dialog")).getByRole("button", { name: "Confirm" })
        : button(primary);
      expect(action.hasAttribute("disabled")).toBe(false);
      await act(async () => {
        fireEvent.click(action, { detail });
      });
      expect(send).toHaveBeenCalledTimes(1);
    }
  },
);

test.each(["repeat", "composition", "plain Enter", "palette", "move dialog"] as const)(
  "a %s key event alone cannot submit a comment",
  async (mode) => {
    const forge = await open();
    const send = vi.spyOn(forge, "addComment");
    await press("Comment");
    change("Comment", "unsent");
    const palette = vi.spyOn(overlays, "overlayOpen").mockReturnValue(mode === "palette");
    const clear = registerMove(mode === "move dialog", () => false);
    try {
      await act(async () => {
        fireEvent.keyDown(field("Comment"), {
          key: "Enter",
          ctrlKey: mode !== "plain Enter",
          repeat: mode === "repeat",
          isComposing: mode === "composition",
        });
      });
      expect(send).not.toHaveBeenCalled();
    } finally {
      clear();
      palette.mockRestore();
    }
    fireEvent.keyDown(field("Comment"), { key: "Escape" });
    expect(within(region()).queryByLabelText("Comment")).toBeNull();
    await press("Comment");
    expect(field("Comment").value).toBe("unsent");
  },
);

test("new issue is list-only and a confirmation hides commands", async () => {
  await open();
  expect(cmd("newIssue").available()).toBe(false);
  expect(cmd("comment").available()).toBe(true);
  await press("Close");
  await press("Close issue");
  expect(cmd("comment").available()).toBe(false);
});
test.each(["state", "assigneesMore", "child", "canEdit"] as const)(
  "a changed issue %s prevents link removal",
  async (mode) => {
    const forge = await open(1);
    const send = vi.spyOn(forge, "removeSubIssue");
    const r = await forge.issue({ number: 1 });
    if (!r.ok) throw Error();
    const { issue } = r.value;
    if (mode === "state") issue.state = "closed";
    if (mode === "assigneesMore") issue.assigneesMore = true;
    if (mode === "child") issue.subIssueItems = [];
    if (mode === "canEdit") issue.viewer.canEdit = false;
    vi.spyOn(forge, "issue").mockResolvedValueOnce(r);
    await press("Remove #2");
    await confirm();
    expect(send).not.toHaveBeenCalled();
    expect(region().textContent).toContain("Nothing sent.");
  },
);
test.each(["canRerun", "result"] as const)("a changed run %s prevents a rerun", async (mode) => {
  const forge = await open(1002);
  const send = vi.spyOn(forge, "rerunRun");
  const r = await forge.run({ run: "1002" });
  if (!r.ok) throw Error();
  if (mode === "result") r.value.run.result = "passed";
  else r.value.run.canRerun = false;
  vi.spyOn(forge, "run").mockResolvedValueOnce(r);
  await command("rerunFailed");
  expect(send).not.toHaveBeenCalled();
});
test("a newer closing comment survives a partially successful close", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"setIssueState">>>();
  vi.spyOn(forge, "setIssueState").mockReturnValueOnce(held.promise);
  await press("Close");
  change("Comment", "old");
  await press("Close issue");
  await confirm();
  change("Comment", "new");
  await act(async () => held.resolve(failed("Commented. Failed to close", "forge_failed")));
  expect(field("Comment").value).toBe("new");
});
test("comment drafts stay with their item and repository", async () => {
  const forge = await open();
  await press("Comment");
  change("Comment", "mine");
  await act(async () => goBack());
  await click(row(3));
  await press("Comment");
  expect(field("Comment").value).toBe("");
  await act(async () => goBack());
  const foreign = createMockForgeSource("other");
  vi.spyOn(forge, "issues").mockImplementationOnce(foreign.issues);
  vi.spyOn(forge, "issue").mockImplementationOnce(foreign.issue);
  await command("refresh");
  await click(row(2));
  await press("Comment");
  expect(field("Comment").value).toBe("");
});
test.each(["dismiss", "navigate", "reload"] as const)(
  "a %s during item verification prevents dispatch",
  async (mode) => {
    const forge = await open();
    const send = vi.spyOn(forge, "addComment");
    const held = deferred<Outcome<Reply<"issue">>>();
    const item = await forge.issue({ number: 2 });
    vi.spyOn(forge, "issue").mockReturnValueOnce(held.promise);
    await press("Comment");
    change("Comment", "mine");
    await press("Post comment");
    if (mode === "dismiss") await press("Cancel");
    if (mode === "navigate") await act(async () => goBack());
    if (mode === "reload") await command("refresh");
    await act(async () => held.resolve(item));
    expect(send).not.toHaveBeenCalled();
  },
);

test("navigation in the dispatch turn stops verification before the first await", async () => {
  const forge = await open(1002);
  const account = vi.spyOn(forge, "account");
  const send = vi.spyOn(forge, "rerunRun");
  await act(async () => {
    runCommand(cmd("rerunFailed"));
    goBack();
  });
  expect(account).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("a foreign search keeps work stale through a concurrent account reload", async () => {
  const forge = setup();
  await command("issues");
  await press("New issue");
  change("Title", "keep");
  const held = deferred<Outcome<Reply<"account">>>();
  vi.spyOn(forge, "account").mockReturnValueOnce(held.promise);
  const send = vi.spyOn(forge, "createIssue");
  const foreign = createMockForgeSource("elsewhere");
  vi.spyOn(forge, "issues").mockImplementationOnce(foreign.issues);
  await press("Create issue");
  await press("Search issues");
  await command("refresh");
  await act(async () => held.resolve(ok({ state: "signed-in", login: "ada" })));
  expect(send).not.toHaveBeenCalled();
  expect(button("Create issue").hasAttribute("disabled")).toBe(true);
  await press("Load again");
  expect(button("Create issue").hasAttribute("disabled")).toBe(false);
});

test("a late reply after the post-write account check cannot refresh another item", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"issue">>>();
  const item = await forge.issue({ number: 2 });
  const read = vi
    .spyOn(forge, "issue")
    .mockResolvedValueOnce(item)
    .mockReturnValueOnce(held.promise);
  await press("Comment");
  change("Comment", "mine");
  await press("Post comment");
  expect(read).toHaveBeenCalledTimes(2);
  await act(async () => goBack());
  await click(row(3));
  const focus = document.activeElement;
  await act(async () => held.resolve(item));
  expect(screen.getByRole("heading", { level: 2 }).textContent).toContain("Improve navigation 3");
  expect(document.activeElement).toBe(focus);
  expect(region().textContent).not.toContain("Comment posted");
});

test("a confirmed error retires only the submitted creation and keeps a newer draft", async () => {
  const forge = setup();
  const held = deferred<Outcome<Reply<"createIssue">>>();
  vi.spyOn(forge, "createIssue").mockReturnValueOnce(held.promise);
  await command("issues");
  await press("New issue");
  change("Title", "first");
  await press("Create issue");
  change("Title", "second");
  await act(async () => held.resolve(failed("Created issue #42. Load it again.", "forge_failed")));
  expect(field("Title").value).toBe("second");
  expect(button("Create issue").hasAttribute("disabled")).toBe(true);
  await press("Load again");
  expect(button("Create issue").hasAttribute("disabled")).toBe(false);
  expect(field("Title").value).toBe("second");
});

test.each(["rerun", "cancel"] as const)(
  "an accepted %s error blocks all further actions until reload",
  async (kind) => {
    const rerun = kind === "rerun";
    const forge = await open(rerun ? 1002 : 1003);
    const message =
      "GitHub accepted the " + (rerun ? "rerun" : "cancellation") + ". Load the run again.";
    const send = vi
      .spyOn(forge, rerun ? "rerunRun" : "cancelRun")
      .mockResolvedValue(failed(message, "forge_failed"));
    const name = rerun ? "Rerun all jobs" : "Cancel run";
    await press(name);
    if (!rerun) await confirm();
    expect(button(name).hasAttribute("disabled")).toBe(true);
    expect(cmd("rerunFailed").available()).toBe(false);
    await press("Load again");
    expect(button(name).hasAttribute("disabled")).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  },
);

test("leaving during the creation follow-up cannot open the new issue over another view", async () => {
  const forge = setup();
  await command("issues");
  await press("New issue");
  change("Title", "once");
  const held = deferred<Outcome<Reply<"issues">>>();
  const original = forge.issues;
  const list = vi
    .spyOn(forge, "issues")
    .mockImplementationOnce(original)
    .mockReturnValueOnce(held.promise);
  await press("Create issue");
  expect(list).toHaveBeenCalledTimes(2);
  await click(row(2));
  const focus = document.activeElement;
  await act(async () => held.resolve(await original({})));
  expect(currentView(getHistory())).toMatchObject({ item: "2" });
  expect(document.activeElement).toBe(focus);
});
