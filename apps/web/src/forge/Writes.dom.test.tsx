import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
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
import { projectWork, remember } from "./work";
import { initial } from "./draft";

const region = () => screen.getByRole("region", { name: "Forge actions" });
const button = (name: string | RegExp) => within(region()).getByRole("button", { name });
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
  enter({ repeat: true });
  enter({ isComposing: true });
  act(() => openPalette());
  fireEvent.keyDown(document.querySelector("textarea[aria-label=Comment]")!, {
    key: "Enter",
    ctrlKey: true,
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
  fireEvent.click(button("Rerun all jobs"), { detail: 2 });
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
    expect(region().querySelector("a")).toBeNull();
    expect(region().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(field("Comment").value).toBe("held");
    if (code !== "forge_no_permission") {
      if (code !== "forge_rate_limited")
        expect(region().textContent).toContain("may have happened");
      expect(button("Post comment").hasAttribute("disabled")).toBe(true);
      await press("Load again");
      expect(field("Comment").value).toBe("held");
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
  expect(within(region()).queryAllByRole("button")).toHaveLength(0);
  expect(cmd("comment").available()).toBe(false);
  await command("runs");
  await click(row(1001));
  expect(cmd("rerunFailed").available()).toBe(false);
  expect(
    within(region())
      .getAllByRole("button")
      .map((b) => b.textContent),
  ).toEqual(["Rerun all jobs"]);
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

test.each(["headCommit", "attempt", "workflow", "number", "canCancel"] as const)(
  "a changed %s cancels a confirmed stop",
  async (key) => {
    const forge = await open(1003);
    const send = vi.spyOn(forge, "cancelRun");
    const r = await forge.run({ run: "1003" });
    if (!r.ok) throw Error();
    Object.assign(r.value.run, {
      [key]: {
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
