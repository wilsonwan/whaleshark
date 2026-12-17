import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { closePalette, openPalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";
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
test.each(["login", "permission"] as const)(
  "a changed %s before dispatch stops the write and retains the draft",
  async (mode) => {
    const forge = await open();
    const send = vi.spyOn(forge, "addComment");
    await press("Comment");
    change("Comment", "private");
    const item = await forge.issue({ number: 2 });
    if (!item.ok) throw Error();
    if (mode === "login")
      vi.spyOn(forge, "account").mockResolvedValueOnce(ok({ state: "signed-in", login: "other" }));
    else {
      item.value.issue.viewer.canComment = false;
      vi.spyOn(forge, "issue").mockResolvedValueOnce(item);
    }
    await press("Post comment");
    expect(send).not.toHaveBeenCalled();
    expect(region().textContent).toContain("Nothing sent.");
    expect(field("Comment").value).toBe("private");
    expect(button("Post comment").hasAttribute("disabled")).toBe(true);
  },
);
test.each(["forge_no_permission", "uncertain"])(
  "a %s reply is plain, keeps the draft and never authorises another write",
  async (code) => {
    const forge = await open();
    const send = vi
      .spyOn(forge, "addComment")
      .mockResolvedValueOnce(failed("[link](https://example.org)\u202e", code));
    await press("Comment");
    change("Comment", "held");
    await press("Post comment");
    expect(actions().querySelector("a")).toBeNull();
    expect(actions().querySelector("[data-hidden-character]")).toBeTruthy();
    expect(field("Comment").value).toBe("held");
    if (code === "uncertain") {
      expect(region().textContent).toContain("may have happened");
      expect(button("Post comment").hasAttribute("disabled")).toBe(true);
      await press("Load again");
      expect(field("Comment").value).toBe("held");
      expect(button("Post comment").hasAttribute("disabled")).toBe(true);
      change("Comment", "new text");
      expect(button("Post comment").hasAttribute("disabled")).toBe(false);
    }
    expect(send).toHaveBeenCalledTimes(1);
  },
);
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
  ["addComment", 2, "Comment", "Post comment"],
  ["cancelRun", 1003, "Cancel run", "Cancel run"],
] as const)(
  "an immediate refusal sends once on double click for %s on %i via %s",
  async (method, n, op, primary) => {
    const forge = setup();
    await command(n > 1000 ? "runs" : "issues");
    if (n) await click(row(n));
    const send = vi
      .spyOn(forge, method)
      .mockResolvedValue(failed<never>("Refused.", "forge_no_permission"));
    if (op !== primary) await press(op);
    if (op === "New issue") change("Title", "test title");
    if (op === "Comment") change("Comment", "body");
    const asks = op === "Cancel run";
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

test("plain Enter cannot submit a comment, and Escape keeps the draft for the next open", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "addComment");
  await press("Comment");
  change("Comment", "unsent");
  await act(async () => {
    fireEvent.keyDown(field("Comment"), { key: "Enter" });
  });
  expect(send).not.toHaveBeenCalled();
  fireEvent.keyDown(field("Comment"), { key: "Escape" });
  expect(within(region()).queryByLabelText("Comment")).toBeNull();
  await press("Comment");
  expect(field("Comment").value).toBe("unsent");
});

test("new issue is list-only and a confirmation hides commands", async () => {
  await open();
  expect(cmd("newIssue").available()).toBe(false);
  expect(cmd("comment").available()).toBe(true);
  await press("Close");
  await press("Close issue");
  expect(cmd("comment").available()).toBe(false);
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
