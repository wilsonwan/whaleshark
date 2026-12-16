import { openedGit } from "./holder";
import { App } from "../App";
import { DictationProvider } from "../dictation/source";
import { createMockDictationSource } from "../dictation/mock-source";
import { deferred } from "../test/agents";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { appFailures, failed } from "../sessions/project-actions";
import {
  head,
  openSession,
  repositoryOf,
  showGitTab,
  showPullRequestTab,
  startOpen,
  startPullRequest,
} from "../test/git";
import { resetCommitDrafts } from "./drafts";
import { forgeRegion } from "./PullRequestSection";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";
import { createMockGitSource, type MockGitOptions, type MockGitSource } from "./mock-source";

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
  const app = await startPullRequest({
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
  expect(calls(git, "generate")).toStrictEqual([
    {
      action: "generate",
      session: "s1",
      params: {
        ...(repo.suggestedBase ? { base: repo.suggestedBase } : {}),
        includeChanges: all !== null,
      },
    },
  ]);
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
  expect(calls(git, "status")).toHaveLength(3);
  expect(screen.queryByRole("form", { name: "Publish pull request" })).toBeNull();
  const item = await screen.findByRole("region", { name: forgeRegion(100) });
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  expect(item.contains(document.activeElement)).toBe(true);
  expect(
    screen.getByRole("button", { description: "pull request 100, draft, no checks" }),
  ).toBeTruthy();
});

test("field limits count trimmed code points, unchanged body and UTF-8 branch bytes", async () => {
  const { git } = await open({}, { hold: ["generate"] });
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
  fireEvent.change(await waitFor(commit), { target: { value: "Other work" } });
  await showPullRequestTab();
  const button = () => screen.getByRole("button", { name: "Publish" });
  fireEvent.click(await waitFor(button));
  expect(field("Commit message").value).toBe("");
  fill();
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(button());
  await showGitTab();
  expect(commit().value).toBe("Other work");
  await showPullRequestTab();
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
  expect(calls(git, "status")).toHaveLength(3);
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
  expect(calls(git, "status")).toHaveLength(2);
  await act(async () => git.setConnected(true));
  expect(calls(git, "status")).toHaveLength(3);
  expect(calls(git, "getPullRequest")).toHaveLength(2);
  expect(calls(git, "publish")).toHaveLength(1);
  vi.spyOn(git, "publish").mockResolvedValueOnce(failed(appFailures.timeout));
  await act(async () => fireEvent.click(publish()));
  expect(form().getByText(appFailures.timeout)).toBeTruthy();
  expect(calls(git, "status")).toHaveLength(4);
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
  act(() => void openedGit()!.store.fetch());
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
  expect(await screen.findByRole("region", { name: forgeRegion(100) })).toBeTruthy();
  expect(screen.queryByText("No pull request")).toBeNull();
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
  act(() => void openedGit()!.store.fetch());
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
  expect(await screen.findByRole("region", { name: forgeRegion(100) })).toBeTruthy();
  expect(screen.queryByText("No pull request")).toBeNull();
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

const writing = "Writing a title and description…";
const again = () => form().getByRole("button", { name: "Write again" });
const release = (git: MockGitSource, index = 0) => act(async () => git.pending()[index]!.release());
const refresh = () => act(async () => openedGit()!.store.refresh());
const arrival = "Suggestion ready. Compared with develop.";
const replacement = {
  title: "Another title",
  body: "New details",
  generated: true,
  base: "dev",
  cut: false,
};
const announced = (text: string) =>
  expect(form().getByText(text).closest('[aria-live="polite"]')).toBeTruthy();

test("refocus, refresh and remount keep a single editable request", async () => {
  const { git } = await open({}, { hold: ["generate"] });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await refresh();
  const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  toggle();
  await act(async () => toggle());
  expect(calls(git, "generate")).toHaveLength(1);
  for (const name of ["Title", "Description"]) {
    expect(field(name).placeholder).toBe(writing);
    expect(field(name).readOnly).toBe(false);
  }
  expect(again().getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(again());
  expect(calls(git, "generate")).toHaveLength(1);
  field("Description").focus();
  await release(git);
  expect(document.activeElement).toBe(field("Description"));
  expect(field("Title").value).toBe("Update the project");
  expect(field("Description").value).toBe("Revise the examples and their tests.");
  expect(field("Commit message").value).toBe("Update the project");
  expect(field("Title").placeholder).toBe("");
  expect(field("Description").placeholder).toBe("");
  announced(arrival);
  expect(form().queryByText(/only part|did not write/)).toBeNull();
  expect(field("Base").value).toBe("");
  expect(disabled()).toBe(false);
  vi.spyOn(git, "generate").mockResolvedValueOnce({ ok: true, value: replacement });
  await act(async () => fireEvent.click(again()));
  expect(field("Title").value).toBe(replacement.title);
  expect(field("Description").value).toBe(replacement.body);
  expect(field("Commit message").value).toBe(replacement.title);
});

test("fallback text reports the actual comparison and cut without changing Base", async () => {
  const { git } = await open(
    { suggestedBase: "dev" },
    {
      hold: ["generate"],
      suggestion: { ...replacement, base: "ma\u202ein", generated: false, cut: true },
    },
  );
  change("Title", "My title");
  await release(git);
  expect(field("Title").value).toBe("My title");
  expect(field("Description").value).toBe(replacement.body);
  expect(field("Commit message").value).toBe(replacement.title);
  expect(field("Base").value).toBe("dev");
  announced("Suggestion ready. Compared with ma[U+202E]in.");
  expect(form().queryByText(hiddenNotice)).toBeNull();
  announced("The agent did not write this suggestion.");
  announced("The suggestion uses only part of the input.");
});

test("clearing the description and typing a commit message protect them across openings", async () => {
  const { git } = await open({}, { hold: ["generate"] });
  change("Description", "Removed");
  change("Description", "");
  change("Commit message", "My commit");
  await release(git);
  expect(field("Title").value).toBe("Update the project");
  expect(field("Description").value).toBe("");
  expect(field("Commit message").value).toBe("My commit");
  change("Title", "Mine");
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  await release(git);
  expect(field("Title").value).toBe("Mine");
  expect(field("Description").value).toBe("");
  expect(field("Commit message").value).toBe("My commit");
});

test.each(["Title", "Description"])(
  "confirm only the edits to %s present when asking again",
  async (name) => {
    const { git, user } = await open({}, { hold: ["generate"] });
    change(name, "Keep this");
    change("Commit message", "My commit");
    await release(git);
    const dialog = () => screen.getByRole("dialog", { name: "Replace your edits?" });
    await user.click(again());
    send(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(calls(git, "publish")).toHaveLength(0);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(again()));
    await user.click(again());
    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(calls(git, "generate")).toHaveLength(1);
    expect(field(name).value).toBe("Keep this");
    await user.click(again());
    await user.click(within(dialog()).getByRole("button", { name: "Replace" }));
    expect(again().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(again());
    expect(calls(git, "generate")).toHaveLength(2);
    change(name, "Later");
    change(name, "Keep this");
    await release(git);
    expect(field(name).value).toBe("Keep this");
    await user.click(again());
    await user.click(within(dialog()).getByRole("button", { name: "Replace" }));
    await release(git);
    expect(field(name).value).toBe(
      name === "Title" ? "Update the project" : "Revise the examples and their tests.",
    );
    expect(field("Commit message").value).toBe("My commit");
  },
);

test("unsupported leaves a manual form with a polite explanation", async () => {
  const { git } = await open({}, { hold: ["generate"] });
  fill();
  git.fail({ action: "generate", code: "unsupported", message: "No adapter" });
  await release(git);
  announced("This agent cannot suggest pull request text.");
  expect(form().queryByRole("button", { name: "Write again" })).toBeNull();
  expect(field("Title").placeholder).toBe("");
  expect(field("Description").placeholder).toBe("");
  expect(field("Title").value).toBe(" My title ");
  expect(field("Description").value).toBe("\nFull details.\n");
  expect(field("Commit message").value).toBe(" Save\nfiles ");
  expect(disabled()).toBe(false);
});

test("an invalid base postpones generation until the user asks with valid parameters", async () => {
  const { git } = await open({ suggestedBase: "bad..base" }, { hold: ["generate"] });
  expect(calls(git, "generate")).toHaveLength(0);
  expect(again().getAttribute("aria-disabled")).toBe("true");
  change("Base", "é".repeat(128));
  fireEvent.click(again());
  expect(calls(git, "generate")).toHaveLength(0);
  const base = "é".repeat(127) + "a";
  change("Base", base);
  git.edit("s1", (repo) => {
    repo.files = [];
  });
  await refresh();
  expect(calls(git, "generate")).toHaveLength(0);
  fireEvent.click(again());
  expect(calls(git, "generate")).toStrictEqual([
    { action: "generate", session: "s1", params: { base, includeChanges: false } },
  ]);
  await release(git);
  expect(field("Title").value).toBe("Update the project");
  expect(form().queryByRole("textbox", { name: "Commit message" })).toBeNull();
});

test.each(["pending", "timed_out", "generation_busy", "unknown_method", "git_failed"])(
  "manual publication works while generation is %s",
  async (code) => {
    const { git } = await open({}, { hold: ["generate", "publish"] });
    if (code !== "pending") {
      const message =
        code === "unknown_method"
          ? "This server cannot suggest pull request text yet."
          : code + "\u202e";
      git.fail({ action: "generate", code, message });
      await release(git);
      announced(message.replace("\u202e", "[U+202E]"));
      expect(field("Title").placeholder).toBe("");
      expect(field("Description").placeholder).toBe("");
      expect(again().getAttribute("aria-disabled")).not.toBe("true");
    }
    fill();
    expect(disabled()).toBe(false);
    if (code === "pending" || code === "unknown_method") send(field("Title"));
    else fireEvent.click(publish());
    expect(again().getAttribute("aria-disabled")).toBe("true");
    expect(field("Description").placeholder).toBe("");
    expect(calls(git, "generate")).toHaveLength(1);
    expect(calls(git, "publish")).toStrictEqual([
      {
        action: "publish",
        session: "s1",
        params: {
          title: " My title ",
          body: "\nFull details.\n",
          draft: false,
          commit: { message: " Save\nfiles ", all: false },
        },
      },
    ]);
    await release(git, code === "pending" ? 1 : 0);
    expect(screen.getByText("Opened #100.")).toBeTruthy();
  },
);

test("a failed replacement retains both edited fields and a retry protects later edits independently", async () => {
  const { git, user } = await open({}, { hold: ["generate"] });
  fill();
  await release(git);
  async function replace() {
    await user.click(again());
    await user.click(screen.getByRole("button", { name: "Replace" }));
  }
  git.fail({ action: "generate", code: "generation_busy", message: "Still writing.", once: true });
  await replace();
  await release(git);
  announced("Still writing.");
  expect(field("Title").value).toBe(" My title ");
  expect(field("Description").value).toBe("\nFull details.\n");
  expect(field("Commit message").value).toBe(" Save\nfiles ");
  await replace();
  change("Description", "Newer");
  await release(git);
  expect(field("Title").value).toBe("Update the project");
  expect(field("Description").value).toBe("Newer");
  expect(field("Commit message").value).toBe(" Save\nfiles ");
  expect(form().queryByText("Still writing.")).toBeNull();
});

for (const outcome of ["success", "failure"]) {
  test.each([
    "source",
    "machine",
    "connection",
    "session",
    "branch",
    "base",
    "includeChanges",
    "cancel",
  ])("ignore a late " + outcome + " after changing %s and returning", async (reason) => {
    const { git, rerender, sessions, files } = await startPullRequest({
      options: { hold: ["generate"] },
    });
    const old = deferred<Awaited<ReturnType<typeof git.generate>>>();
    const generate = vi.spyOn(git, "generate").mockReturnValueOnce(old.promise);
    const show = () => fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    show();
    expect(field("Title").placeholder).toBe(writing);
    switch (reason) {
      case "source": {
        const dictation = createMockDictationSource({ ticker: () => () => {} });
        const swap = (source: MockGitSource) =>
          act(async () =>
            rerender(
              <DictationProvider source={dictation}>
                <App source={sessions} files={files} git={source} />
              </DictationProvider>,
            ),
          );
        await swap(createMockGitSource({ repositories: { s1: repositoryOf() } }));
        await swap(git);
        break;
      }
      case "machine":
        await act(async () => git.setMachine("other"));
        await act(async () => git.setMachine("sample"));
        break;
      case "connection":
        await act(async () => git.setConnected(false));
        expect(again().getAttribute("aria-disabled")).toBe("true");
        expect(field("Title").placeholder).toBe("");
        await act(async () => git.setConnected(true));
        break;
      case "session":
        await openSession("s2");
        await openSession("s1");
        break;
      case "branch":
        for (const branch of ["topic", "main"]) {
          git.edit("s1", (repo) => {
            repo.branch = branch;
          });
          await refresh();
        }
        break;
      case "base":
        change("Base", "dev");
        change("Base", "");
        break;
      case "includeChanges":
        for (const files of [[], untracked]) {
          git.edit("s1", (repo) => {
            repo.files = files;
          });
          await refresh();
        }
        break;
      case "cancel":
        fireEvent.click(form().getByRole("button", { name: "Cancel" }));
        show();
        break;
    }
    if (reason !== "cancel") {
      expect(field("Title").placeholder).toBe("");
      expect(generate).toHaveBeenCalledOnce();
      fireEvent.click(again());
    }
    expect(generate).toHaveBeenCalledTimes(2);
    await act(async () =>
      old.resolve(outcome === "success" ? { ok: true, value: replacement } : failed("Old error.")),
    );
    expect(field("Title").placeholder).toBe(writing);
    expect(field("Title").value).toBe("");
    expect(field("Description").value).toBe("");
    expect(field("Commit message").value).toBe("");
    expect(form().queryByText(/Suggestion ready|Old error/)).toBeNull();
    await release(git);
    announced(arrival);
    expect(field("Title").value).toBe("Update the project");
  });

  test("ignore a late " + outcome + " after a failed Publish", async () => {
    const { git } = await open({}, { hold: ["generate"] });
    git.fail({ action: "publish", code: "git_busy", message: "Publish failed." });
    change("Title", "Manual");
    change("Commit message", "Commit");
    await act(async () => fireEvent.click(publish()));
    if (outcome === "failure")
      git.fail({ action: "generate", code: "git_failed", message: "Old error." });
    await release(git);
    expect(field("Description").value).toBe("");
    expect(field("Description").placeholder).toBe("");
    expect(form().queryByText(/Suggestion ready|Old error/)).toBeNull();
    announced("Publish failed.");
    expect(disabled()).toBe(false);
  });
}

test("a late answer cannot replace a newer comparison, even with the pane hidden", async () => {
  const { git } = await open({}, { hold: ["generate"] });
  change("Base", "next");
  fireEvent.click(again());
  expect(calls(git, "generate")[1]?.params).toEqual({ base: "next", includeChanges: true });
  await release(git, 1);
  const notice = "Suggestion ready. Compared with next.";
  announced(notice);
  await release(git);
  announced(notice);
  const toggle = () => fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  fireEvent.click(again());
  toggle();
  await act(async () => git.setConnected(false));
  await act(async () => git.setConnected(true));
  await act(async () => toggle());
  expect(form().queryByText(appFailures.connection_lost)).toBeNull();
  expect(field("Title").placeholder).toBe("");
  expect(calls(git, "generate")).toHaveLength(3);
});

test("publishing clears edit history for the next draft", async () => {
  const { git } = await open({}, { hold: ["generate"] });
  fill();
  await release(git);
  await act(async () => fireEvent.click(publish()));
  git.edit("s1", (repo) => {
    repo.pullRequest = null;
    repo.files = untracked;
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  await release(git);
  expect(field("Title").value).toBe("Update the project");
  expect(field("Description").value).toBe("Revise the examples and their tests.");
  expect(field("Commit message").value).toBe("Update the project");
});

const unsupportedOnce = {
  action: "generate",
  code: "unsupported",
  message: "No adapter",
  once: true,
} as const;

test("manual publication ends an unsupported opening and the next draft asks once", async () => {
  const { git } = await open({}, { failures: [unsupportedOnce] });
  await form().findByText("This agent cannot suggest pull request text.");
  fill();
  await act(async () => fireEvent.click(publish()));
  git.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Publish" })));
  expect(calls(git, "generate")).toHaveLength(2);
  expect(field("Title").value).toBe("Update the project");
  announced(arrival);
});

test("an unsupported opening stays manual across sessions until cancelled", async () => {
  const { git } = await open({}, { failures: [unsupportedOnce] });
  await form().findByText("This agent cannot suggest pull request text.");
  fill();
  await openSession("s2");
  await openSession("s1");
  expect(form().queryByRole("button", { name: "Write again" })).toBeNull();
  announced("This agent cannot suggest pull request text.");
  expect(calls(git, "generate")).toHaveLength(1);
  expect(field("Title").value).toBe(" My title ");
  expect(field("Description").value).toBe("\nFull details.\n");
  expect(field("Commit message").value).toBe(" Save\nfiles ");
  fireEvent.click(form().getByRole("button", { name: "Cancel" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Publish" })));
  expect(calls(git, "generate")).toHaveLength(2);
  announced(arrival);
  expect(field("Title").value).toBe(" My title ");
});

test("a clean comparison leaves a newly needed commit message blank until Write again", async () => {
  const { git } = await open({ files: [] }, { hold: ["generate"] });
  await release(git);
  announced(arrival);
  git.edit("s1", (repo) => {
    repo.files = untracked;
  });
  await refresh();
  expect(field("Title").value).toBe("Update the project");
  expect(field("Commit message").value).toBe("");
  expect(form().queryByText(arrival)).toBeNull();
  expect(calls(git, "generate")).toHaveLength(1);
  fireEvent.click(again());
  expect(calls(git, "generate").map((call) => call.params)).toStrictEqual([
    { includeChanges: false },
    { includeChanges: true },
  ]);
  await release(git);
  expect(field("Commit message").value).toBe("Update the project");
});

const hiddenNotice =
  "The suggested text contains hidden characters. They have been kept unchanged.";

test.each([
  { field: "title", title: "A\u200bB", body: "Two\nlines" },
  { field: "description", title: "Title", body: "A\u200fB" },
])(
  "announces hidden characters in the $field and keeps the exact suggested text",
  async ({ title, body }) => {
    const { git } = await open(
      {},
      { hold: ["generate"], suggestion: { ...replacement, title, body } },
    );
    await release(git);
    announced(hiddenNotice);
    expect(field("Title").value).toBe(title);
    expect(field("Description").value).toBe(body);
    await act(async () => fireEvent.click(publish()));
    expect(calls(git, "publish")[0]?.params).toMatchObject({
      title,
      body,
      commit: { message: title },
    });
  },
);
