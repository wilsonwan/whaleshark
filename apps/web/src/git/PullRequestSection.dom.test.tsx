import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { createMockForgeSource } from "../forge/mock-source";
import { forgeActions, writeActions } from "../forge/navigation";
import { updateLayout, withTools } from "../layout/layout";
import { deferred } from "../test/agents";
import { actionButton } from "../test/forge";
import {
  head,
  openSession,
  repositoryOf,
  showGitTab,
  showPullRequestTab,
  startGit,
  startOpen,
  startPullRequest,
} from "../test/git";
import { session } from "../test/sessions";
import { openedGit } from "./holder";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepository, MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions, MockGitSource } from "./mock-source";
import type { LinkedPullRequest } from "./source";
import { forgeRegion } from "./PullRequestSection";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const section = () => within(screen.getByRole("region", { name: "Pull request" }));
const button = (name: string) => section().getByRole("button", { name });
const publish = () => section().queryByRole("button", { name: "Publish" });
const linked = (fields: Partial<LinkedPullRequest> = {}) => ({
  ...sampleLink(12, head),
  ...fields,
});
const start = (repo: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) =>
  startPullRequest({ repositories: { s1: repositoryOf(repo) }, options });
const calls = (git: MockGitSource, action: string) => git.calls.filter((c) => c.action === action);
const focus = () => {
  window.dispatchEvent(new Event("focus"));
};
const refresh = () => commandById("git.refreshPullRequest");
const view = () => commandById("git.openPullRequest");
const create = () => commandById("git.publish");
const selected = () =>
  screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;

test("the pull request has a tab of its own, and Publish from the command palette opens its form", async () => {
  await startOpen();
  await screen.findByRole("button", { name: "Fetch" });
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  await showPullRequestTab();
  expect(await screen.findByText("No pull request")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
  await showGitTab();
  await waitFor(() => expect(create().available()).toBe(true));
  await act(async () => create().run());
  expect(selected()).toBe("Pull request");
  expect(await screen.findByRole("form", { name: "Publish pull request" })).toBeTruthy();
});

test("a linked pull request shows its Forge view, and pending review comments survive a reconnect and warn before leaving", async () => {
  const { sessions, git } = startGit({
    sessions: [
      session("s1", {
        title: "Alpha",
        pullRequest: { number: 100, state: "open", checks: "passed", failed: 0, pending: 0 },
      }),
      session("s2", { title: "Beta" }),
    ],
  });
  const forge = createMockForgeSource("p1", "s1");
  sessions.forge = () => forge;
  act(() => updateLayout((state, window) => withTools(state, false, window)));
  await openSession("s1");
  await showPullRequestTab();
  const name = "Pull request #100 on GitHub";
  const item = () => screen.getByRole("region", { name });
  await screen.findByRole("region", { name });
  expect(await within(item()).findByRole("button", { name: /Work on this/ })).toBeTruthy();
  expect(actionButton(item(), "Convert to draft")).toBeTruthy();
  expect(within(item()).queryByRole("button", { name: "Show list" })).toBeNull();
  expect(forgeActions()).toBeUndefined();
  expect(writeActions()).toBeUndefined();
  const press = async (label: string, role = "button") =>
    act(async () => {
      fireEvent.click(
        role === "button"
          ? actionButton(item(), label)
          : within(item()).getByRole(role, { name: label }),
      );
    });
  await press("Files", "tab");
  await press("README.md");
  await press("Select new line 1");
  await press("Comment on selected lines");
  fireEvent.change(within(item()).getByLabelText("Line comment"), {
    target: { value: "keep this line" },
  });
  await press("Start a review");
  act(() => git.setConnected(false));
  await act(async () => git.setConnected(true));
  await screen.findByRole("region", { name });
  await press("Files", "tab");
  expect(within(item()).getByLabelText<HTMLTextAreaElement>("Pending comment 1").value).toBe(
    "keep this line",
  );
  await openSession("s2");
  expect(screen.getByRole("dialog", { name: "Leave with pending review comments?" })).toBeTruthy();
});

test("loading, a bounded read error, retry, and a signed-in account", async () => {
  const { git } = await start(
    {},
    {
      hold: ["getPullRequest"],
      failures: [
        {
          action: "getPullRequest",
          code: "failed",
          message: "😀".repeat(4000) + "extra",
          once: true,
        },
      ],
    },
  );
  expect(section().getByRole("status").textContent).toContain("Loading");
  expect(publish()).toBeNull();
  git.setHold([]);
  await act(async () => git.pending()[0]!.release());
  expect(section().getByText("😀".repeat(4000))).toBeTruthy();
  await act(async () => fireEvent.click(button("Try again")));
  expect(section().getByText("No pull request")).toBeTruthy();
  expect(publish()).toBeTruthy();
  expect(calls(git, "account")[0]?.params).toEqual({ refresh: true });
});

test("a signed-out account can be retried", async () => {
  const { git } = await start(
    {},
    { account: { state: "signed-out", message: "Run gh auth login" } },
  );
  expect(section().getByText("Run gh auth login")).toBeTruthy();
  expect(publish()).toBeNull();
  expect(create().available()).toBe(false);
  git.setAccount({ state: "signed-in", login: "ada" });
  await act(async () => fireEvent.click(button("Try again")));
  expect(calls(git, "account").map((c) => c.params)).toEqual([{}, { refresh: true }]);
  expect(publish()).toBeTruthy();
});

test("a repository with no GitHub remote needs no account until focus discovers one", async () => {
  const { git } = await start({ destination: null });
  expect(
    section().getByText(
      "This repository has no remote on GitHub, so a pull request cannot be published from here.",
    ),
  ).toBeTruthy();
  expect(publish()).toBeNull();
  expect(calls(git, "account")).toEqual([]);
  expect(create().available()).toBe(false);
  git.edit("s1", (repo) => {
    repo.destination = { forge: "github", owner: "sample", name: "work" };
  });
  await act(async () => focus());
  expect(calls(git, "account")).toHaveLength(1);
  expect(publish()).toBeTruthy();
  expect(create().available()).toBe(true);
});

test("an account failure and a change of remote leave the stored link visible, and Try again survives removing it", async () => {
  const { git, sessions } = await start(
    { pullRequest: linked() },
    { failures: [{ action: "account", code: "old", message: "Cannot read account.", once: true }] },
  );
  expect(section().getByText("Cannot read account.")).toBeTruthy();
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  git.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  await act(async () => sessions.setPullRequest("s1", null));
  expect(section().getByText("Cannot read account.")).toBeTruthy();
  expect(calls(git, "account")).toHaveLength(1);
  await act(async () => fireEvent.click(button("Try again")));
  expect(publish()).toBeTruthy();
  git.edit("s1", (repo) => {
    repo.pullRequest = linked({ state: "closed" });
  });
  await act(async () => sessions.setPullRequest("s1", summaryOf(linked({ state: "closed" }))));
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  git.edit("s1", (repo) => {
    repo.destination = null;
  });
  await act(async () => focus());
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  expect(publish()).toBeNull();
});

test("a failed check opens the list, failures come first and only absolute HTTPS addresses link", async () => {
  const url = "https://example.com/check/1";
  const items: LinkedPullRequest["checks"]["items"] = Array.from({ length: 99 }, (_, i) => ({
    name: `Job ${i}`,
    state: "passed",
    url:
      [
        null,
        "http://example.com",
        "//example.com",
        "https://",
        "mailto:x@y",
        "https:bad",
        "javascript:bad",
        "https://a b/",
      ][i] ?? null,
  }));
  items.push({ name: "Test\u202e\n", state: "failed", url });
  const pullRequest = linked({
    title: "Title\t\u202e",
    head: "head\u202e",
    base: "base\u202e",
    checks: {
      items,
      truncated: true,
      summary: "failed",
      counts: { passed: 244, pending: 2, failed: 1, skipped: 3 },
    },
  });
  await start({ pullRequest });
  expect(section().getByText("#12 Title\\t[U+202E]")).toBeTruthy();
  expect(section().getByText("head[U+202E] → base[U+202E]")).toBeTruthy();
  expect(section().getByText("1 of 250 checks failed, 3 skipped")).toBeTruthy();
  expect(section().getByText("Showing 100 of 250 checks.")).toBeTruthy();
  const list = section().getByRole("list", { name: "Checks, 100" });
  expect(list.closest("details")?.open).toBe(true);
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(100);
  expect(rows[0]).toBe(within(list).getByRole("listitem", { name: "Test[U+202E]\\n, failed" }));
  expect(within(list).getByRole("link").getAttribute("href")).toBe(url);
  const open = section().getByRole("link", { name: "Open on GitHub" });
  expect(open.getAttribute("href")).toBe(pullRequest.url);
  expect(open.getAttribute("target")).toBe("_blank");
});

test("check summaries use the full totals", async () => {
  const { git, sessions } = await start({ pullRequest: linked({ url: null }) });
  expect(section().getByText("Open")).toBeTruthy();
  const cases: [LinkedPullRequest["checks"]["summary"], number, number, number, number, string][] =
    [
      ["pending", 3, 0, 2, 0, "Checks running: 2 of 5"],
      ["passed", 5, 0, 0, 0, "All 5 checks passed"],
      ["failed", 4, 1, 0, 0, "1 of 5 checks failed"],
      ["passed", 3, 0, 0, 2, "3 of 5 checks passed, 2 skipped"],
      ["none", 0, 0, 0, 0, "No checks"],
    ];
  for (const [summary, passed, failed, pending, skipped, text] of cases) {
    const link = linked({
      url: null,
      checks: {
        summary,
        counts: { passed, failed, pending, skipped },
        items: [],
        truncated: false,
      },
    });
    git.edit("s1", (repo) => {
      repo.pullRequest = link;
    });
    await act(async () => sessions.setPullRequest("s1", summaryOf(link)));
    expect(section().getByText(text)).toBeTruthy();
    expect(section().queryByRole("link")).toBeNull();
    expect(view().available()).toBe(false);
  }
});

test("a matching draft head ahead of its upstream uses Git push", async () => {
  const { git } = await start({ pullRequest: linked({ state: "draft" }) });
  expect(section().getByText("Draft")).toBeTruthy();
  expect(publish()).toBeNull();
  await act(async () => fireEvent.click(button("Push to update #12")));
  expect(calls(git, "push")).toHaveLength(1);
  expect(section().queryByText("Push to update #12")).toBeNull();
  expect(calls(git, "refreshPullRequest")).toHaveLength(1);
});

test("Push to update and the GitHub link need a matching ahead branch, an open link and a safe address", async () => {
  const { git, sessions } = await start({ pullRequest: linked() });
  const reread = async (change: (repo: MockRepository) => void) => {
    git.edit("s1", change);
    await act(async () => openedGit()!.store.refresh());
  };
  const relink = async (link: LinkedPullRequest) => {
    git.edit("s1", (repo) => {
      repo.pullRequest = link;
    });
    await act(async () => sessions.setPullRequest("s1", summaryOf(link)));
    await act(async () => focus());
  };
  const offered = (shown: boolean) =>
    expect(!!section().queryByText("Push to update #12")).toBe(shown);
  offered(true);
  expect(section().getByRole("link", { name: "Open on GitHub" })).toBeTruthy();
  expect(view().available()).toBe(true);
  for (const change of [
    (repo: MockRepository) => {
      repo.branch = "other";
    },
    (repo: MockRepository) => {
      repo.upstream = null;
    },
    (repo: MockRepository) => {
      repo.upstream = { name: "origin/main", ahead: 1, behind: 0, gone: true };
    },
  ]) {
    await reread(change);
    offered(false);
    await reread((repo) => {
      repo.branch = "main";
      repo.upstream = { name: "origin/main", ahead: 1, behind: 0, gone: false };
    });
    offered(true);
  }
  for (const url of [
    "http://example.com",
    "https://user:pw@example.com",
    "https://example.com/a\u202eb",
  ]) {
    await relink(linked({ url }));
    expect(section().getByText("Push to update #12")).toBeTruthy();
    expect(view().available()).toBe(false);
    expect(section().queryByRole("link")).toBeNull();
    await relink(linked());
    expect(view().available()).toBe(true);
  }
  await relink(linked({ state: "closed" }));
  expect(section().getByText("Closed")).toBeTruthy();
  expect(section().queryByText("Push to update #12")).toBeNull();
  expect(button("Publish").getAttribute("aria-disabled")).not.toBe("true");
  expect(create().available()).toBe(true);
  await relink(linked({ state: "merged" }));
  expect(section().queryByText("Push to update #12")).toBeNull();
  expect(button("Publish").getAttribute("aria-disabled")).toBe("true");
  expect(create().available()).toBe(false);
  await reread((repo) => {
    repo.branch = "new";
  });
  expect(section().getByText("Merged")).toBeTruthy();
  expect(button("Publish").getAttribute("aria-disabled")).not.toBe("true");
  expect(create().available()).toBe(true);
});

test("a disabled Publish explains why", async () => {
  const { git } = await start({ pullRequest: linked({ state: "merged" }) });
  expect(button("Publish").getAttribute("aria-disabled")).toBe("true");
  expect(create().available()).toBe(false);
  act(() => button("Publish").focus());
  const tooltip = (text: string) => screen.findByText(text, { selector: ".floating-layer" });
  expect(
    await tooltip("This branch's pull request is merged. Start the next change on a new branch."),
  ).toBeTruthy();
  const changes: [(repo: MockRepository) => void, string][] = [
    [
      (repo) => (repo.files = [{ path: "x", conflict: "both-modified" }]),
      "Resolve the conflicts first",
    ],
    [(repo) => (repo.operation = "rebase"), "A rebase is in progress"],
    [
      (repo) => {
        repo.operation = null;
        repo.branch = null;
      },
      "HEAD is detached",
    ],
  ];
  for (const [change, reason] of changes) {
    git.edit("s1", change);
    await act(async () => openedGit()!.store.refresh());
    expect(await tooltip(reason)).toBeTruthy();
    expect(button("Publish").getAttribute("aria-disabled")).toBe("true");
    expect(create().available()).toBe(false);
  }
});

test("a directory update reads locally, while focus, showing and reconnecting refresh without a timer", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { git, sessions } = await start();
  const reads = () => calls(git, "getPullRequest").length;
  const refreshes = () => calls(git, "refreshPullRequest").map((c) => c.params);
  expect(reads()).toBe(1);
  expect(refreshes()).toEqual([{}]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_600_000);
  });
  expect(reads()).toBe(1);
  expect(refreshes()).toEqual([{}]);
  const link = linked();
  git.edit("s1", (repo) => {
    repo.pullRequest = link;
  });
  await act(async () => sessions.setPullRequest("s1", summaryOf(link)));
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  act(() =>
    sessions.put({ sessions: [session("s1", { title: "Renamed", pullRequest: summaryOf(link) })] }),
  );
  expect(reads()).toBe(2);
  expect(calls(git, "account")).toHaveLength(1);
  expect(refreshes()).toEqual([{}]);
  await act(async () => focus());
  await act(async () => git.setConnected(false));
  expect(refresh().available()).toBe(false);
  await act(async () => git.setConnected(true));
  expect(refreshes()).toEqual([{}, {}, {}]);
  await act(async () => fireEvent.click(button("Refresh")));
  expect(refreshes()).toEqual([{}, {}, {}, { force: true }]);
});

test("a burst while refreshing coalesces and keeps the explicit force flag", async () => {
  const { git } = await start({ pullRequest: linked() }, { hold: ["refreshPullRequest"] });
  expect(git.pending()).toHaveLength(1);
  await act(async () => {
    for (let n = 0; n < 10; n++) focus();
    fireEvent.click(button("Refresh"));
    focus();
  });
  expect(git.pending()).toHaveLength(1);
  git.setHold([]);
  await act(async () => git.pending()[0]!.release());
  expect(calls(git, "refreshPullRequest").map((c) => c.params)).toEqual([{}, { force: true }]);
});

test("a failed automatic refresh leaves the active field alone", async () => {
  const { git } = await start();
  fireEvent.click(button("Publish"));
  const title = screen.getByRole("textbox", { name: "Title" });
  git.fail({ action: "refreshPullRequest", code: "x", message: "Refresh failed." });
  await act(async () => focus());
  expect(section().getByText("Refresh failed.")).toBeTruthy();
  expect(document.activeElement).toBe(title);
  expect(screen.getAllByText("Refresh failed.")).toHaveLength(1);
});

test("commands open the form from a hidden tab, refresh and open a verified URL", async () => {
  const { git } = await start();
  expect(create().available()).toBe(true);
  expect(refresh().available()).toBe(false);
  expect(view().available()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  await act(async () => create().run());
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Title" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const link = linked();
  git.edit("s1", (repo) => {
    repo.pullRequest = link;
  });
  await act(async () => focus());
  expect(create().available()).toBe(false);
  expect(refresh().available()).toBe(true);
  await act(async () => refresh().run());
  expect(calls(git, "refreshPullRequest").at(-1)?.params).toEqual({ force: true });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  expect(view().available()).toBe(true);
  view().run();
  expect(open).toHaveBeenCalledWith(link.url, "_blank", "noopener,noreferrer");
});

test("hidden Git commands follow replaced, removed and discovered directory links without calling the forge", async () => {
  const { git, sessions } = await start({ pullRequest: linked() });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  const replacement = sampleLink(13, head);
  git.edit("s1", (repo) => {
    repo.pullRequest = replacement;
  });
  git.setHold(["getPullRequest"]);
  act(() => sessions.setPullRequest("s1", summaryOf(replacement)));
  view().run();
  expect(open).not.toHaveBeenCalled();
  git.setHold([]);
  await act(async () => git.pending()[0]!.release());
  expect(view().available()).toBe(true);
  view().run();
  expect(open).toHaveBeenCalledWith(replacement.url, "_blank", "noopener,noreferrer");
  git.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  await act(async () => sessions.setPullRequest("s1", null));
  expect(view().available()).toBe(false);
  expect(refresh().available()).toBe(false);
  expect(create().available()).toBe(true);
  expect(calls(git, "refreshPullRequest")).toHaveLength(1);
  expect(calls(git, "account")).toHaveLength(1);
  git.edit("s1", (repo) => {
    repo.pullRequest = linked();
  });
  await act(async () => sessions.setPullRequest("s1", summaryOf(linked())));
  expect(create().available()).toBe(false);
  act(() => create().run());
  expect(screen.queryByRole("form", { name: "Publish pull request" })).toBeNull();
  expect(view().available()).toBe(true);
});

test("a directory change during Refresh queues a local read of the new link", async () => {
  const { git, sessions } = await start();
  const stale = await git.getPullRequest("s1");
  const waiting = deferred<typeof stale>();
  vi.spyOn(git, "refreshPullRequest").mockReturnValueOnce(waiting.promise);
  await act(async () => focus());
  const before = calls(git, "getPullRequest").length;
  git.edit("s1", (repo) => {
    repo.pullRequest = linked();
  });
  await act(async () => sessions.setPullRequest("s1", summaryOf(linked())));
  expect(calls(git, "getPullRequest")).toHaveLength(before);
  await act(async () => waiting.resolve(stale));
  expect(calls(git, "getPullRequest")).toHaveLength(before + 1);
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  expect(git.refreshPullRequest).toHaveBeenCalledOnce();
});

test.each([
  [101, "https://github.com/Example/P1/pull/101", true],
  [101, "https://github.com/example/p1/pull/100", false],
] as const)("Open in Forge verifies the link for #%s from %s", async (number, url, matched) => {
  await start({ pullRequest: linked({ number, url }) });
  await act(async () => {
    fireEvent.click(button("Open in Forge"));
  });
  const forge = screen.getByRole("region", { name: "Forge" });
  expect(forge.textContent).toContain(matched ? "Update the sidebar " + number : "Could not match");
  expect(forge.textContent?.includes("Work on this")).toBe(matched);
});

test("a link the Forge item shows drops the Git card and opens in Forge from More actions", async () => {
  await start({ pullRequest: linked({ number: 100, url: null }) });
  const item = await screen.findByRole("region", { name: forgeRegion(100) });
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  expect(within(item).getByRole("switch", { name: "Watch pull request #100" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(actionButton(item, "Open in Forge"));
  });
  const forge = screen.getByRole("region", { name: "Forge" });
  expect(forge.textContent).toContain("Update the sidebar 100");
  expect(forge.textContent).toContain("Work on this");
});

test("a stored link never follows a wrong-kind redirect", async () => {
  const { sessions } = await start({ pullRequest: linked() });
  const forge = sessions.forge("p1");
  sessions.forge = () => forge;
  vi.spyOn(forge, "pullRequest").mockResolvedValueOnce({
    ok: false,
    failure: { code: "not_found", message: "#12 is an issue." },
  });
  const issue = vi.spyOn(forge, "issue");
  await act(async () => {
    fireEvent.click(button("Open in Forge"));
  });
  expect(screen.getByRole("region", { name: "Forge" }).textContent).toContain("Could not match");
  expect(issue).not.toHaveBeenCalled();
});

test("a merged link the Forge item shows leaves out Publish, and the Git card comes back while the connection is down", async () => {
  const merged = linked({ number: 100, url: null, state: "merged" });
  const { sessions } = await start({ pullRequest: merged });
  await screen.findByRole("region", { name: forgeRegion(100) });
  expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  vi.spyOn(sessions, "getConnection").mockReturnValue({
    source: "server",
    state: { state: "not-running", connectedBefore: true, machine: "local", socket: "" },
    machine: "local",
    live: false,
    tooOld: false,
  } as ReturnType<typeof sessions.getConnection>);
  await act(async () =>
    sessions.put({
      sessions: [session("s1", { title: "Renamed", pullRequest: summaryOf(merged) })],
    }),
  );
  expect(screen.queryByRole("region", { name: forgeRegion(100) })).toBeNull();
  expect(screen.getByRole("region", { name: "Pull request" })).toBeTruthy();
});
