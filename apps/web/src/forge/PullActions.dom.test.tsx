import { act, fireEvent, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack, goForward, showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import type { Reply } from "./source";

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
const button = (name: string | RegExp) => within(forgeView()).getByRole("button", { name });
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
async function open(n = 100) {
  const forge = setup();
  await show(n);
  return forge;
}
async function files() {
  await click(within(forgeView()).getByRole("tab", { name: "Files changed" }));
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
  await press(/Linked to a session/);
  await click(within(dialog()).getByText("Leave"));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "s" });
  await act(async () => goBack());
  await run("review");
  expect(field("Pending comment 1").value).toBe("edited");
  await click(within(actions()).getByRole("radio", { name: "Request changes" }));
  change("Review body", "change this");
  expect(review).not.toHaveBeenCalled();
  await press("Submit review");
  expect(review).toHaveBeenCalledExactlyOnceWith({
    ...destination,
    commit: head,
    event: "request-changes",
    body: "change this",
    comments: [{ path: "README.md", side: "old", startLine: 1, line: 2, body: "edited" }],
  });
  expect(single).not.toHaveBeenCalled();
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
test.each(["merge", "squash", "rebase"])(
  "unknown mergeability allows %s after an exact question",
  async (method) => {
    const forge = await open(106);
    const merge = vi.spyOn(forge, "merge");
    await run("merge");
    await choice("merge");
    change("Title", " custom ");
    change("Merge message", "message\u202e");
    if (method !== "merge") await choice(method);
    if (method === "rebase") await press("Merge pull request");
    else fireEvent.keyDown(field("Merge message"), { key: "Enter", ctrlKey: true });
    expect(merge).not.toHaveBeenCalled();
    const text = dialog().textContent;
    for (const part of [
      "Merge pull request #106?",
      "example/p1 · @ada",
      "Base main",
      "Method " + method,
      head,
      "Update the sidebar 106",
    ])
      expect(text).toContain(part);
    expect(text?.includes("custom")).toBe(method !== "rebase");
    expect(!!dialog().querySelector("[data-hidden-character]")).toBe(method !== "rebase");
    await click(within(dialog()).getByText("Cancel"));
    expect(merge).not.toHaveBeenCalled();
    await press("Merge pull request");
    await confirm();
    expect(merge).toHaveBeenCalledExactlyOnceWith({
      ...destination,
      number: 106,
      expectedHead: head,
      method,
      ...(method !== "rebase" && { title: "custom", message: "message\u202e" }),
    });
    expect(actions().textContent).toContain("c".repeat(40));
    expect(cmd("merge").available()).toBe(false);
    expect(within(actions()).queryByText(/^(Close|Reopen)$/)).toBeNull();
    await show(101);
    await run("merge");
    expect(field("Merge method").textContent).toContain(method);
  },
);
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
  expect(state.mock.calls).toEqual(["closed", "open"].map((state) => [{ ...destination, state }]));
});
test("a background update fixes the reviewed commit until fresh selections are explicit", async () => {
  const forge = await open(108);
  const update = vi.spyOn(forge, "updateBranch");
  const send = vi.spyOn(forge, "review");
  await line();
  await press("Start a review");
  change("Review body", "my review");
  await press("Update branch");
  expect(update).toHaveBeenCalledExactlyOnceWith({
    ...destination,
    number: 108,
    expectedHead: head,
  });
  expect(actions().textContent).toContain("Updating the branch on GitHub.");
  expect(actions().textContent).toContain(head);
  expect(button("Use latest version").hasAttribute("disabled")).toBe(true);
  await press("README.md");
  await press("Use latest version");
  expect(button("Submit review").hasAttribute("disabled")).toBe(true);
  await press("Select new line 1");
  await press("Use selected lines for comment 1");
  await press("Submit review");
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...destination,
    number: 108,
    commit: "b".repeat(40),
    event: "comment",
    body: "my review",
    comments: [{ path: "README.md", side: "new", line: 1, body: "please keep" }],
  });
});

test("comment preview, dismissal, repeated keys and double clicks require one explicit send", async () => {
  const forge = await open();
  const post = vi.spyOn(forge, "addComment");
  const trigger = button("Comment");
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
test("a held submission clears only submitted lines and never takes focus from a newer review", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"review">>>();
  const post = vi.spyOn(forge, "review").mockReturnValueOnce(held.promise);
  await line();
  await press("Start a review");
  change("Review body", "first");
  await press("Submit review");
  expect(cmd("review").available()).toBe(false);
  change("Review body", "second");
  field("Review body").focus();
  const focus = document.activeElement;
  fireEvent.keyDown(field("Review body"), { key: "Enter", ctrlKey: true });
  await act(async () => held.resolve(ok({ review: { state: "commented", submittedAt: 1 } })));
  expect(document.activeElement).toBe(focus);
  expect(field("Review body").value).toBe("second");
  expect(within(actions()).queryByLabelText("Pending comment 1")).toBeNull();
  expect(post).toHaveBeenCalledTimes(1);
  await press("Submit review");
  expect(post.mock.lastCall?.[0]).toMatchObject({ body: "second", comments: [] });
});
test.each(["line", "review", "merge", "automatic", "update"] as const)(
  "a moved head before %s never rebinds or dispatches",
  async (mode) => {
    const forge = await open(108);
    const send = vi.spyOn(
      forge,
      (
        {
          line: "lineComment",
          review: "review",
          merge: "merge",
          automatic: "setAutoMerge",
          update: "updateBranch",
        } as const
      )[mode],
    );
    if (mode === "line") await line();
    if (mode === "review") {
      await press("Review");
      change("Review body", "original");
    }
    if (mode === "merge" || mode === "automatic") {
      await press(mode === "merge" ? "Merge" : "Set automatic merging");
      await choice("squash");
    }
    const detail = await forge.pullRequest({ number: 108 });
    if (!detail.ok) throw Error();
    detail.value.pullRequest.headCommit = moved;
    vi.spyOn(forge, "pullRequest").mockResolvedValue(detail);
    const primary = {
      line: "Add single comment",
      review: "Submit review",
      merge: "Merge pull request",
      automatic: "Enable automatic merging",
      update: "Update branch",
    }[mode];
    await press(primary);
    if (mode === "merge") await confirm();
    expect(send).not.toHaveBeenCalled();
    expect(forgeView().textContent).toContain(moved);
    expect(actions().textContent).toContain("Nothing sent");
    if (mode !== "update") {
      expect(actions().textContent).toContain(head);
      expect(button(primary).hasAttribute("disabled")).toBe(true);
      if (mode === "merge" || mode === "automatic") {
        await press("Use latest version");
        expect(field("Merge method").textContent).toContain("Choose a method");
      }
      if (mode === "line" || mode === "review")
        expect(
          button(mode === "line" ? "Use selected lines" : "Use latest version").hasAttribute(
            "disabled",
          ),
        ).toBe(true);
    }
  },
);
test.each(["login", "repository", "item", "thread", "permission", "dismiss", "edit"] as const)(
  "a changed %s during the last check cancels a reply",
  async (mode) => {
    const forge = await open();
    const post = vi.spyOn(forge, "reply");
    await press("Reply");
    change("Reply", "mine");
    const check = deferred<Outcome<Reply<"account">>>();
    vi.spyOn(forge, "account").mockReturnValueOnce(check.promise);
    await press("Post reply");
    const detail = await forge.pullRequest({ number: 100 });
    if (!detail.ok) throw Error();
    if (mode === "repository") detail.value.repository.name = "new";
    if (mode === "thread") detail.value.pullRequest.threads[0]!.id = "different";
    if (mode === "permission") detail.value.pullRequest.threads[0]!.canReply = false;
    if (mode === "item") {
      await show(101);
      await act(async () => goBack());
    }
    if (mode === "dismiss") await press("Cancel");
    if (mode === "edit") change("Reply", "new");
    vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(detail);
    await act(async () =>
      check.resolve(ok({ state: "signed-in", login: mode === "login" ? "other" : "ada" })),
    );
    expect(post).not.toHaveBeenCalled();
    if (mode === "login" || mode === "repository") {
      expect(cmd("comment").available()).toBe(false);
      expect(button("Load again")).toBeTruthy();
    }
    if (mode === "thread" || mode === "permission")
      expect(button("Post reply").hasAttribute("disabled")).toBe(true);
  },
);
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
test("a conflict refreshes once, keeps the draft across a cut, and requires comparison", async () => {
  const forge = await open(101);
  const original = await forge.pullRequest({ number: 101 });
  if (!original.ok) throw Error();
  const p = original.value.pullRequest;
  const send = vi
    .spyOn(forge, "editPullRequest")
    .mockResolvedValueOnce(failed("someone edited", "forge_conflict"));
  await press("Edit");
  change("Body", "my description");
  const account = vi.spyOn(forge, "account");
  const read = vi
    .spyOn(forge, "pullRequest")
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce(
      ok({
        ...original.value,
        pullRequest: { ...p, body: "short", cut: true, updatedAt: p.updatedAt + 1 },
      }),
    );
  await press("Save");
  expect(read.mock.calls).toEqual(Array(2).fill([{ number: 101, refresh: true }]));
  expect(account.mock.calls).toEqual(Array(2).fill([{ refresh: true }]));
  expect(actions().textContent).toContain("forge_conflict someone edited");
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  await press("Use latest version");
  expect(field("Body").readOnly).toBe(true);
  expect(field("Body").value).toBe("my description");
  expect(button("Save").hasAttribute("disabled")).toBe(true);
  await run("refresh");
  await press("Use latest version");
  expect(field("Body").value).toBe("my description");
  expect(send).toHaveBeenCalledExactlyOnceWith({
    ...destination,
    number: 101,
    expectedUpdatedAt: p.updatedAt,
    body: "my description",
  });
});
test.each([
  "uncertain",
  "forge_no_permission",
  "forge_rate_limited",
  "forge_unavailable",
  "forge_signed_out",
])("a %s failure retains review text and pending lines without replay", async (code) => {
  const forge = await open();
  const send = vi.spyOn(forge, "review").mockResolvedValueOnce(failed("refusal", code));
  await line();
  await press("Start a review");
  change("Review body", "mine");
  await press("Submit review");
  expect(actions().textContent).toContain(code + " refusal");
  if (code === "uncertain") expect(actions().textContent).toContain("may have happened");
  if (code !== "forge_no_permission") await press("Load again");
  expect(field("Review body").value).toBe("mine");
  expect(field("Pending comment 1").value).toBe("please keep");
  expect(send).toHaveBeenCalledTimes(1);
  if (code === "uncertain") {
    expect(button("Submit review").hasAttribute("disabled")).toBe(true);
    change("Review body", "new");
    expect(button("Submit review").hasAttribute("disabled")).toBe(true);
    change("Pending comment 1", "fresh");
    expect(button("Submit review").hasAttribute("disabled")).toBe(false);
  }
});
test("a posted line with a failed read is never sent twice", async () => {
  const forge = await open();
  const send = vi
    .spyOn(forge, "lineComment")
    .mockResolvedValueOnce(
      failed("Posted the line comment. Load the pull request again.", "forge_failed"),
    );
  await line();
  await press("Add single comment");
  expect(actions().textContent).toContain("Posted the line comment.");
  await press("Load again");
  await press("Comment on selected lines");
  expect(field("Line comment").value).toBe("");
  expect(send).toHaveBeenCalledTimes(1);
});
test("a possibly merged reply retires the choice even after reload", async () => {
  const forge = await open();
  const send = vi
    .spyOn(forge, "merge")
    .mockResolvedValueOnce(
      failed("The pull request may have merged. Load it again.", "forge_failed"),
    );
  await press("Merge");
  await choice("merge");
  await press("Merge pull request");
  await confirm();
  await press("Load again");
  expect(button("Merge pull request").hasAttribute("disabled")).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
});
test("a failed follow-up keeps the confirmed success and stops an earlier refresh overwriting it", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"addComment">>>();
  const pending = deferred<Outcome<Reply<"pullRequest">>>();
  const old = await forge.pullRequest({ number: 100 });
  if (!old.ok) throw Error();
  const result = await forge.comment({ id: "1" });
  vi.spyOn(forge, "addComment").mockReturnValueOnce(held.promise);
  await press("Comment");
  change("Comment", "posted");
  await press("Post comment");
  vi.spyOn(forge, "pullRequest")
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(failed("read failed"));
  await run("refresh");
  await act(async () => held.resolve(result));
  old.value.pullRequest.title = "obsolete";
  await act(async () => pending.resolve(old));
  expect(actions().textContent).toContain("Comment posted. read failed");
  expect(forgeView().textContent).not.toContain("obsolete");
  expect(button("Load again")).toBeTruthy();
});
test.each(["base", "headline", "methods", "state", "authorisation"] as const)(
  "a change to %s cancels merge after confirmation",
  async (term) => {
    const forge = await open();
    const send = vi.spyOn(forge, "merge");
    await run("merge");
    await choice("squash");
    await press("Merge pull request");
    const data = await forge.pullRequest({ number: 100 });
    if (!data.ok) throw Error();
    const p = data.value.pullRequest;
    if (term === "base") p.base = "release";
    if (term === "headline") p.commits[0]!.headline = "changed";
    if (term === "methods") p.mergeMethods = ["merge"];
    if (term === "state") p.state = "closed";
    if (term === "authorisation") p.viewer.canMerge = false;
    vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(data);
    await confirm();
    expect(send).not.toHaveBeenCalled();
    expect(actions().textContent).toContain("Nothing sent");
  },
);
test("a stale merge question goes away on refresh and offers no previous method once withdrawn", async () => {
  const forge = await open();
  const send = vi.spyOn(forge, "merge").mockResolvedValueOnce(failed("no", "merge_refused"));
  await run("merge");
  await choice("squash");
  await press("Merge pull request");
  await confirm();
  await press("Merge pull request");
  const data = await forge.pullRequest({ number: 100 });
  if (!data.ok) throw Error();
  data.value.pullRequest.mergeMethods = ["rebase"];
  vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(data);
  await run("refresh");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(button("Merge pull request").hasAttribute("disabled")).toBe(true);
  await show(101);
  await run("merge");
  expect(field("Merge method").textContent).toContain("Choose a method");
  expect(send).toHaveBeenCalledTimes(1);
});
test("a late reply after leaving and returning holds other controls and cannot overwrite a fresh read", async () => {
  const forge = await open();
  const held = deferred<Outcome<Reply<"addComment">>>();
  const send = vi.spyOn(forge, "addComment").mockReturnValueOnce(held.promise);
  const result = await forge.comment({ id: "1" });
  await press("Comment");
  change("Comment", "first");
  await press("Post comment");
  await show(101);
  await act(async () => goBack());
  expect(cmd("review").available()).toBe(false);
  const read = vi.spyOn(forge, "pullRequest");
  const focus = document.activeElement;
  await act(async () => held.resolve(result));
  expect(document.activeElement).toBe(focus);
  expect(read).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(1);
  await press("Load again");
  await press("Comment");
  expect(field("Comment").value).toBe("");
});
