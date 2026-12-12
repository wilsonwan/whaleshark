import { deferred } from "../test/agents";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { appFailures, failed } from "../sessions/project-actions";
import { head, openSession, repositoryOf, startOpen } from "../test/git";
import { resetCommitDrafts } from "./drafts";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions, MockGitSource } from "./mock-source";

afterEach(resetCommitDrafts);

const form = () => within(screen.getByRole("form", { name: "Publish pull request" }));
const field = (name: string) => form().getByRole<HTMLInputElement>("textbox", { name });
const change = (name: string, value: string) =>
  fireEvent.change(field(name), { target: { value } });
const publish = () => form().getByRole("button", { name: "Publish" });
const disabled = () => publish().getAttribute("aria-disabled") === "true";
const calls = (git: MockGitSource, action: string) => git.calls.filter((c) => c.action === action);
const send = (element: HTMLElement, props = {}) =>
  fireEvent.keyDown(element, { key: "Enter", ctrlKey: true, ...props });
const untracked = [{ path: "new", worktree: "x" }];
async function open(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const app = await startOpen({
    repositories: { s1: repositoryOf(change), s2: repositoryOf() },
    options,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Publish" }));
  expect(document.activeElement).toBe(field("Title"));
  return app;
}

function fill() {
  change("Title", " My title ");
  change("Description", "\nFull details.\n");
  if (form().queryByRole("textbox", { name: "Commit message" }))
    change("Commit message", " Save\nfiles ");
}

test.each<[MockRepositoryInit, string, boolean | null]>([
  [
    { suggestedBase: "dev" },
    "Commits the 3 staged files, pushes main and opens a pull request into dev.",
    false,
  ],
  [
    { files: untracked },
    "Commits the 1 changed file, pushes main and opens a pull request into the repository's default branch.",
    true,
  ],
  [
    { files: untracked, report: { complete: false } },
    "Commits all 1+ changed files, pushes main and opens a pull request into the repository's default branch.",
    true,
  ],
  [
    { files: [], suggestedBase: "dev", upstream: { name: "origin/main", ahead: 2 } },
    "Pushes 2 commits on main and opens a pull request into dev.",
    null,
  ],
  [
    { files: [], upstream: null },
    "Pushes main and opens a pull request into the repository's default branch.",
    null,
  ],
])("sends exactly what the plan describes for %j", async (repo, plan, all) => {
  const { git } = await open(repo);
  expect(screen.queryByRole("region", { name: "Files" })).toBeNull();
  expect(field("Base").value).toBe(repo.suggestedBase ?? "");
  if (!repo.suggestedBase)
    expect(field("Base").placeholder).toBe("The repository's default branch");
  expect(form().getByText(plan)).toBeTruthy();
  expect(!!form().queryByRole("textbox", { name: "Commit message" })).toBe(all !== null);
  fill();
  const draft = form().getByRole("checkbox", { name: "Open as draft" });
  expect(draft.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(draft);
  expect(calls(git, "publish")).toEqual([]);
  fireEvent.click(publish());
  const notice = await screen.findByText("Opened #100.");
  expect(notice.closest('[aria-live="polite"]')).toBeTruthy();
  expect(calls(git, "publish")).toStrictEqual([
    {
      action: "publish",
      session: "s1",
      params: {
        title: " My title ",
        body: "\nFull details.\n",
        draft: true,
        ...(repo.suggestedBase ? { base: "dev" } : {}),
        ...(all === null ? {} : { commit: { all, message: " Save\nfiles " } }),
      },
    },
  ]);
  expect(calls(git, "status")).toHaveLength(2);
  expect(screen.queryByRole("form", { name: "Publish pull request" })).toBeNull();
  const region = screen.getByRole("region", { name: "Pull request" });
  expect(document.activeElement).toBe(region);
  expect(region.textContent).toContain("#100 My title");
  expect(region.textContent).toContain("Draft");
  expect(
    screen.getByRole("button", { description: "pull request 100, draft, no checks" }),
  ).toBeTruthy();
});

test("field limits count trimmed code points, unchanged body and UTF-8 branch bytes", async () => {
  const { git } = await open();
  expect(disabled()).toBe(true);
  fill();
  const edit = (name: string, value: string, valid: boolean) => {
    change(name, value);
    expect(disabled()).toBe(!valid);
  };
  edit("Title", " ", false);
  edit("Title", "😀".repeat(200), true);
  expect(form().queryByText(/\/256/)).toBeNull();
  edit("Title", "😀".repeat(201), true);
  expect(form().getByText("201/256")).toBeTruthy();
  edit("Title", "😀".repeat(257), false);
  edit("Title", "x\u2028y", false);
  edit("Title", " " + "😀".repeat(256) + " ", true);
  edit("Description", "😀".repeat(65_537), false);
  edit("Description", "😀".repeat(65_536), true);
  edit("Base", "bad..name", false);
  edit("Base", "é".repeat(128), false);
  edit("Base", "é".repeat(127) + "a", true);
  edit("Base", "x", true);
  edit("Commit message", " ", false);
  send(field("Title"));
  expect(calls(git, "publish")).toHaveLength(0);
  edit("Commit message", "😀".repeat(20_001), false);
  edit("Commit message", " " + "😀".repeat(20_000) + " ", true);
});

test("Cancel returns focus and retains fields separately from the commit box", async () => {
  await startOpen();
  const commit = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Commit message" });
  fireEvent.change(commit(), { target: { value: "Other work" } });
  const button = () => screen.getByRole("button", { name: "Publish" });
  fireEvent.click(button());
  expect(field("Commit message").value).toBe("");
  fill();
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(button());
  expect(commit().value).toBe("Other work");
  fireEvent.click(button());
  expect(field("Commit message").value).toBe(" Save\nfiles ");
});

test.each(["Title", "Description", "Base", "Commit message", "Open as draft"])(
  "Ctrl+Enter from %s ignores composition and locks the pending form",
  async (name) => {
    const { git } = await open({}, { hold: ["publish"] });
    fill();
    const item = name === "Open as draft" ? form().getByRole("checkbox") : field(name);
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { shiftKey: true },
      { altKey: true },
      { ctrlKey: false },
    ])
      send(item, extra);
    expect(calls(git, "publish")).toEqual([]);
    send(item);
    expect(form().getByRole("button", { name: "Publishing…" }).getAttribute("aria-busy")).toBe(
      "true",
    );
    for (const input of form().getAllByRole<HTMLInputElement>("textbox"))
      expect(input.readOnly).toBe(true);
    expect(form().getByRole("checkbox").getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(form().getByRole("button", { name: "Cancel" }));
    send(item);
    expect(calls(git, "publish")).toHaveLength(1);
    expect(field("Title").value).toBe(" My title ");
    await act(async () => git.pending()[0]!.release());
    expect(screen.getByText("Opened #100.")).toBeTruthy();
  },
);

test("a failed push after commit keeps the form, rereads status and shows a recovered link", async () => {
  const { git, sessions } = await open({
    files: untracked,
    upstream: { name: "origin/main", ahead: 1, behind: 1 },
  });
  fill();
  fireEvent.click(publish());
  const failure = await form().findByText(/^Committed [0-9a-f]{7}\. The remote/);
  expect(failure.closest('[aria-live="polite"]')).toBeTruthy();
  expect(field("Title").value).toBe(" My title ");
  expect(form().queryByRole("textbox", { name: "Commit message" })).toBeNull();
  expect(form().getByText(/^Pushes 2 commits on main/)).toBeTruthy();
  expect(calls(git, "status")).toHaveLength(2);
  const link = sampleLink(12, head);
  git.edit("s1", (repo) => {
    repo.pullRequest = link;
    repo.upstream!.behind = 0;
  });
  await act(async () => sessions.setPullRequest("s1", summaryOf(link)));
  expect(screen.getByText("#12 Update the project")).toBeTruthy();
  expect(calls(git, "refreshPullRequest")).toHaveLength(1);
  fireEvent.click(publish());
  expect(await screen.findByText("Pushed to #12.")).toBeTruthy();
  expect(screen.getByText("#12 Update the project")).toBeTruthy();
  expect(calls(git, "publish")[1]?.params).toEqual({
    title: " My title ",
    body: "\nFull details.\n",
    draft: false,
  });
});

test("a lost reply waits for reconnect, a timeout reads immediately and neither retries Publish", async () => {
  const { git } = await open({}, { hold: ["publish"] });
  fill();
  fireEvent.click(publish());
  await act(async () => git.setConnected(false));
  expect(form().getByText(appFailures.connection_lost)).toBeTruthy();
  expect(disabled()).toBe(true);
  expect(calls(git, "status")).toHaveLength(1);
  await act(async () => git.setConnected(true));
  expect(calls(git, "status")).toHaveLength(2);
  expect(calls(git, "getPullRequest")).toHaveLength(2);
  expect(calls(git, "publish")).toHaveLength(1);
  vi.spyOn(git, "publish").mockResolvedValueOnce(failed(appFailures.timeout));
  await act(async () => fireEvent.click(publish()));
  expect(form().getByText(appFailures.timeout)).toBeTruthy();
  expect(calls(git, "status")).toHaveLength(3);
  expect(calls(git, "getPullRequest")).toHaveLength(3);
  expect(git.publish).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "an outcome survives changing sessions, with return before completion %s",
  async (early) => {
    const { git } = await open({}, { hold: ["publish"] });
    fill();
    fireEvent.click(publish());
    await openSession("s2");
    expect(screen.queryByRole("form", { name: "Publish pull request" })).toBeNull();
    if (early) {
      await openSession("s1");
      expect(field("Title").readOnly).toBe(true);
    }
    await act(async () => git.pending()[0]!.release());
    if (!early) {
      expect(screen.queryByText("Opened #100.")).toBeNull();
      await openSession("s1");
    }
    expect(screen.getByText("Opened #100.")).toBeTruthy();
    git.edit("s1", (repo) => {
      repo.pullRequest = null;
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    expect(field("Title").value).toBe("");
  },
);

test("the same session id on two machines keeps separate drafts and failure outcomes", async () => {
  const { git } = await open({}, { hold: ["publish"] });
  fill();
  git.fail({ action: "publish", code: "git_busy", message: "Busy here." });
  fireEvent.click(publish());
  await act(async () => git.setMachine("other"));
  fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  expect(field("Title").value).toBe("");
  change("Title", "Other");
  await act(async () => git.pending()[0]!.release());
  expect(screen.queryByText("Busy here.")).toBeNull();
  await act(async () => git.setMachine("sample"));
  expect(field("Title").value).toBe(" My title ");
  expect(form().getByText("Busy here.")).toBeTruthy();
  await act(async () => git.setMachine("other"));
  expect(field("Title").value).toBe("Other");
});

test("connection, account, remote and write changes gate a filled form", async () => {
  const { git } = await open({}, { hold: ["fetch"] });
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
  expect(disabled()).toBe(true);
  send(field("Base"));
  expect(calls(git, "publish")).toEqual([]);
  await act(async () => git.pending()[0]!.release());
  expect(disabled()).toBe(false);
  git.setAccount({ state: "unavailable", message: "Missing gh." });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(disabled()).toBe(true);
  git.setAccount({ state: "signed-in", login: "ada" });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(disabled()).toBe(false);
  git.edit("s1", (repo) => {
    repo.destination = null;
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(disabled()).toBe(true);
  expect(field("Title").value).toBe(" My title ");
});

test("a late refresh cannot replace the link returned by Publish", async () => {
  const { git } = await open();
  fill();
  const delayed = deferred<Awaited<ReturnType<typeof git.refreshPullRequest>>>();
  vi.spyOn(git, "refreshPullRequest").mockReturnValueOnce(delayed.promise);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  fireEvent.click(publish());
  await screen.findByText("Opened #100.");
  await act(async () =>
    delayed.resolve({
      ok: true,
      value: {
        pullRequest: null,
        repository: null,
        branch: "main",
        upstream: false,
        suggestedBase: null,
      },
    }),
  );
  expect(screen.getByText("#100 My title")).toBeTruthy();
});

test("a failed status read after Publish leaves the failure and the draft on screen", async () => {
  const { git } = await open();
  fill();
  git.fail({ action: "publish", code: "same_branch", message: "Choose another base." });
  git.fail({ action: "status", code: "git_busy", message: "Busy reading status.", once: true });
  await act(async () => fireEvent.click(publish()));
  expect(screen.getByText("Busy reading status.")).toBeTruthy();
  expect(field("Title").value).toBe(" My title ");
  expect(form().getByText("Choose another base.")).toBeTruthy();
  expect(disabled()).toBe(true);
});

test.each(["git_busy", "connection_lost"])(
  "holding Ctrl+Enter never repeats Publish after %s",
  async (reason) => {
    const { git } = await open();
    fill();
    if (reason === "git_busy") git.fail({ action: "publish", code: reason, message: "Busy." });
    else git.setHold(["publish"]);
    const title = field("Title");
    await act(async () => send(title));
    if (reason === "connection_lost") {
      await act(async () => git.setConnected(false));
      await act(async () => git.setConnected(true));
    }
    expect(disabled()).toBe(false);
    expect(document.activeElement).toBe(title);
    await act(async () => send(title, { repeat: true }));
    expect(calls(git, "publish")).toHaveLength(1);
  },
);

test("pressing Publish twice sends one request", async () => {
  const { git } = await open({}, { hold: ["publish"] });
  fill();
  const button = publish();
  fireEvent.click(button);
  fireEvent.click(button);
  expect(calls(git, "publish")).toHaveLength(1);
  await act(async () => git.pending()[0]!.release());
});

test.each([
  { success: true, reply: "before" },
  { success: true, reply: "after" },
  { success: false, reply: "before" },
  { success: false, reply: "after" },
])(
  "a hidden result is shown once on return, success $success, reply $reply switching",
  async ({ success, reply }) => {
    const { git } = await open({}, { hold: ["publish"] });
    const message = success ? "Opened #100." : "Pushed. Create failed.";
    if (!success) git.fail({ action: "publish", code: "forge_failed", message });
    fill();
    fireEvent.click(publish());
    const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
    toggle();
    const release = () => act(async () => git.pending()[0]!.release());
    if (reply === "before") await release();
    await openSession("s2");
    if (reply === "after") await release();
    await act(async () => toggle());
    expect(screen.queryByText(message)).toBeNull();
    await openSession("s1");
    expect(screen.queryByText(message)).toBeTruthy();
    if (!success) expect(field("Title").value).toBe(" My title ");
    await openSession("s2");
    await openSession("s1");
    expect(screen.queryByText(message)).toBeNull();
  },
);

test("a pending fetch still blocks Publish on returning to the session", async () => {
  const { git } = await open({}, { hold: ["fetch", "publish"] });
  fill();
  fireEvent.click(screen.getByRole("button", { name: "Fetch" }));
  expect(disabled()).toBe(true);
  await openSession("s2");
  await openSession("s1");
  send(field("Title"));
  expect(calls(git, "publish")).toHaveLength(0);
  expect(disabled()).toBe(true);
  await act(async () => git.pending()[0]!.release());
  expect(disabled()).toBe(false);
  send(field("Title"));
  expect(calls(git, "publish")).toHaveLength(1);
  await act(async () => git.pending()[0]!.release());
});

test("a publish completes in its original machine's checkout and directory", async () => {
  const { git, sessions } = await open({}, { hold: ["publish"] });
  fill();
  fireEvent.click(publish());
  await act(async () => git.setMachine("other"));
  await act(async () => git.pending()[0]!.release());
  const summary = () => sessions.getState()?.sessions.find((row) => row.id === "s1")?.pullRequest;
  expect(summary()).toBeNull();
  expect(await git.getPullRequest("s1")).toMatchObject({ value: { pullRequest: null } });
  expect(await git.status("s1")).toMatchObject({
    value: { repository: { counts: { staged: 3 } } },
  });
  expect(screen.queryByText("#100")).toBeNull();
  await act(async () => git.setMachine("sample"));
  expect(summary()?.number).toBe(100);
  expect(screen.getByText("Opened #100.")).toBeTruthy();
  expect(screen.getByText("#100 My title")).toBeTruthy();
  await act(async () => git.setMachine("other"));
  expect(summary()).toBeNull();
  expect(screen.queryByText("#100")).toBeNull();
});

test("publish failures retain line breaks and tabs while exposing hidden controls", async () => {
  const { git } = await open();
  fill();
  git.fail({
    action: "publish",
    code: "forge_failed",
    message: "Pushed.\n\tCreate failed.\r\n\u202e\u001b",
  });
  await act(async () => fireEvent.click(publish()));
  const error = form().getByText(/^Pushed/);
  expect(error.textContent).toBe("Pushed.\n\tCreate failed.\r\n[U+202E]\\x1b");
  expect(error.classList.contains("whitespace-pre-wrap")).toBe(true);
});
