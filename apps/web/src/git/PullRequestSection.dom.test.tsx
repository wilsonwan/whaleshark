import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { deferred } from "../test/agents";
import { head, repositoryOf, startPullRequest } from "../test/git";
import { session } from "../test/sessions";
import { sampleLink, summaryOf } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions, MockGitSource } from "./mock-source";
import type { LinkedPullRequest } from "./source";
import { forgeRegion } from "./PullRequestSection";
import { actionButton } from "../test/forge";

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

test.each(["signed-out", "unavailable"] as const)(
  "an account that is %s can be retried",
  async (state) => {
    const { git } = await start({}, { account: { state, message: "Run gh auth login" } });
    expect(section().getByText("Run gh auth login")).toBeTruthy();
    expect(publish()).toBeNull();
    expect(create().available()).toBe(false);
    git.setAccount({ state: "signed-in", login: "ada" });
    await act(async () => fireEvent.click(button("Try again")));
    expect(calls(git, "account").map((c) => c.params)).toEqual([{}, { refresh: true }]);
    expect(publish()).toBeTruthy();
  },
);

test("a repository with no GitHub remote, or none at all, needs no account or publish action", async () => {
  const { git } = await start({ destination: null });
  expect(
    section().getByText(
      "This repository has no remote on GitHub, so a pull request cannot be published from here.",
    ),
  ).toBeTruthy();
  expect(publish()).toBeNull();
  expect(calls(git, "account")).toEqual([]);
  expect(create().available()).toBe(false);
});

test("an account failure and a change of remote both leave the stored link visible", async () => {
  const { git } = await start(
    { pullRequest: linked() },
    { failures: [{ action: "account", code: "old", message: "Cannot read account.", once: true }] },
  );
  expect(section().getByText("Cannot read account.")).toBeTruthy();
  expect(section().getByText("#12 Update the project")).toBeTruthy();
  git.edit("s1", (repo) => {
    repo.destination = null;
  });
  await act(async () => fireEvent.click(button("Try again")));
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

test.each<[LinkedPullRequest["checks"]["summary"], number, number, number, number, string]>([
  ["none", 0, 0, 0, 0, "No checks"],
  ["pending", 3, 0, 2, 0, "Checks running: 2 of 5"],
  ["passed", 5, 0, 0, 0, "All 5 checks passed"],
  ["passed", 3, 0, 0, 2, "3 of 5 checks passed, 2 skipped"],
  ["failed", 4, 1, 0, 0, "1 of 5 checks failed"],
])(
  "summarises %s with the full totals",
  async (summary, passed, failed, pending, skipped, text) => {
    await start({
      pullRequest: linked({
        url: null,
        checks: {
          summary,
          counts: { passed, failed, pending, skipped },
          items: [],
          truncated: false,
        },
      }),
    });
    expect(section().getByText(text)).toBeTruthy();
    expect(section().queryByRole("link")).toBeNull();
    expect(view().available()).toBe(false);
  },
);

test.each(["open", "draft"] as const)(
  "a matching %s head ahead of its upstream uses Git push",
  async (state) => {
    const { git } = await start({ pullRequest: linked({ state }) });
    expect(section().getByText(state === "open" ? "Open" : "Draft")).toBeTruthy();
    expect(publish()).toBeNull();
    await act(async () => fireEvent.click(button("Push to update #12")));
    expect(calls(git, "push")).toHaveLength(1);
    expect(section().queryByText("Push to update #12")).toBeNull();
    expect(calls(git, "refreshPullRequest")).toHaveLength(1);
  },
);

test.each<MockRepositoryInit>([
  { branch: "other" },
  { upstream: null },
  { upstream: { name: "origin/main", gone: true, ahead: 1 } },
])("no update for %j", async (repo) => {
  await start({ ...repo, pullRequest: linked({ url: "http://example.com" }) });
  expect(section().queryByText("Push to update #12")).toBeNull();
  expect(section().queryByRole("link")).toBeNull();
  expect(view().available()).toBe(false);
});

test.each<[MockRepositoryInit, string]>([
  [
    { pullRequest: linked({ state: "merged" }) },
    "This branch's pull request is merged. Start the next change on a new branch.",
  ],
  [{ operation: "rebase" }, "A rebase is in progress"],
  [{ branch: null }, "HEAD is detached"],
  [{ files: [{ path: "x", conflict: "both-modified" }] }, "Resolve the conflicts first"],
])("disables Publish and explains why for %j", async (repo, reason) => {
  const { user } = await start(repo);
  expect(button("Publish").getAttribute("aria-disabled")).toBe("true");
  expect(create().available()).toBe(false);
  await user.hover(button("Publish"));
  expect(await screen.findByText(reason, { selector: ".floating-layer" })).toBeTruthy();
});

test.each(["closed", "merged"] as const)(
  "new work can be published after a %s pull request",
  async (state) => {
    await start({ branch: "new", pullRequest: linked({ state }) });
    expect(section().getByText(state === "merged" ? "Merged" : "Closed")).toBeTruthy();
    expect(create().available()).toBe(true);
    expect(button("Publish").getAttribute("aria-disabled")).not.toBe("true");
  },
);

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

test("hidden Git commands follow replaced and removed directory links without calling the forge", async () => {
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
});

test("an open link discovered while hidden disables Git: Publish immediately", async () => {
  const { git, sessions } = await start();
  fireEvent.click(screen.getByRole("button", { name: "Tools pane" }));
  expect(create().available()).toBe(true);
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

test.each(["merged", "closed"] as const)(
  "a %s pull request on this ahead branch never offers Push to update",
  async (state) => {
    await start({ pullRequest: linked({ state }) });
    expect(section().queryByText("Push to update #12")).toBeNull();
    expect(button("Publish").getAttribute("aria-disabled") === "true").toBe(state === "merged");
    expect(create().available()).toBe(state === "closed");
  },
);

test("focus discovers a supported destination and asks for its account", async () => {
  const { git } = await start({ destination: null, pullRequest: linked({ state: "merged" }) });
  expect(calls(git, "account")).toHaveLength(0);
  git.edit("s1", (repo) => {
    repo.destination = { forge: "github", owner: "sample", name: "work" };
    repo.branch = "next";
  });
  await act(async () => focus());
  expect(calls(git, "account")).toHaveLength(1);
  expect(publish()).toBeTruthy();
  expect(create().available()).toBe(true);
});

test("removing the link after Account fails keeps Try again available", async () => {
  const { git, sessions } = await start(
    { pullRequest: linked() },
    {
      failures: [
        { action: "account", code: "failed", message: "Cannot read account.", once: true },
      ],
    },
  );
  git.edit("s1", (repo) => {
    repo.pullRequest = null;
  });
  await act(async () => sessions.setPullRequest("s1", null));
  expect(section().queryByText("Cannot read account.")).toBeTruthy();
  expect(calls(git, "account")).toHaveLength(1);
  await act(async () => fireEvent.click(button("Try again")));
  expect(publish()).toBeTruthy();
});

test.each([
  "https://user:pw@example.com",
  "https://user@example.com",
  "https://example.com/a\u200bb",
  "https://example.com/a\u202eb",
])("omits unsafe links for %s", async (url) => {
  await start({ pullRequest: linked({ url }) });
  expect(view().available()).toBe(false);
  expect(section().queryByRole("link")).toBeNull();
});

test.each([
  [101, "https://github.com/Example/P1/pull/101", true],
  [101, "https://github.com/example/other/pull/101", false],
  [101, "https://github.com/example/p1/pull/100", false],
  [101, "https://elsewhere.example/example/p1/pull/101", false],
  [101, "http://github.com/example/p1/pull/101", false],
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
test("a merged link the Forge item shows leaves out the disabled Publish", async () => {
  await start({ pullRequest: linked({ number: 100, url: null, state: "merged" }) });
  await screen.findByRole("region", { name: forgeRegion(100) });
  expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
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
test("the Git card comes back while the connection is down and the Forge item cannot show", async () => {
  const { sessions } = await start({ pullRequest: linked({ number: 100, url: null }) });
  await screen.findByRole("region", { name: forgeRegion(100) });
  vi.spyOn(sessions, "getConnection").mockReturnValue({
    source: "server",
    state: { state: "not-running", connectedBefore: true, machine: "local", socket: "" },
    machine: "local",
    live: false,
    tooOld: false,
  } as ReturnType<typeof sessions.getConnection>);
  await act(async () =>
    sessions.put({
      sessions: [
        session("s1", {
          title: "Renamed",
          pullRequest: summaryOf(linked({ number: 100, url: null })),
        }),
      ],
    }),
  );
  expect(screen.queryByRole("region", { name: forgeRegion(100) })).toBeNull();
  expect(screen.getByRole("region", { name: "Pull request" })).toBeTruthy();
});
