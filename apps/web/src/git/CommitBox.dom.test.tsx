import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import {
  hideTools,
  openSession,
  repositoryOf,
  showGitTab,
  showTool,
  startGit,
  startOpen,
} from "../test/git";
import { session } from "../test/sessions";
import { resetCommitDrafts } from "./drafts";
import { sampleLink } from "./mock-pull-requests";
import type { MockRepositoryInit } from "./mock-repository";
import type { MockGitOptions } from "./mock-source";

beforeEach(useFastClock);

afterEach(resetCommitDrafts);

const tools = () => screen.getByRole("complementary", { name: "Tools" });
const button = (name: string) => within(tools()).getByRole("button", { name });
const findButton = (name: string | RegExp) => within(tools()).findByRole("button", { name });
const field = () =>
  within(tools()).getByRole<HTMLTextAreaElement>("textbox", { name: "Commit message" });
const changed = [
  { path: "cart.ts", head: "1\n", index: "1\n", worktree: "2\n" },
  { path: "codes.ts", worktree: "new\n" },
];

async function start(change: MockRepositoryInit = {}, options: Partial<MockGitOptions> = {}) {
  const repository = repositoryOf({
    branch: "discount",
    suggestedBase: "main",
    upstream: { name: "origin/discount" },
    files: changed,
    ...change,
  });
  const app = await startOpen({
    repositories: { s1: repository, s2: repositoryOf({ branch: "beta" }) },
    options: { commitText: () => "Add the discount code", ...options },
  });
  await findButton("Fetch");
  const calls = (...actions: string[]) =>
    app.git.calls.filter((call) => actions.includes(call.action));
  const choose = async (name: RegExp) => {
    await app.user.click(button("Other ways to commit"));
    await app.user.click(await screen.findByRole("menuitem", { name }));
  };
  return { ...app, calls, choose };
}

test("the message is written once when the page opens, and one button then commits and pushes", async () => {
  const { calls, user } = await start();
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  fireEvent.keyDown(field(), { key: "Enter", ctrlKey: true, metaKey: true });
  expect(calls("commit")).toHaveLength(0);
  await user.click(await findButton("Commit and push"));
  await findButton("Open a PR");
  expect(calls("stage", "commit", "push").map((call) => call.action)).toEqual(["commit", "push"]);
  expect(calls("commit")).toMatchObject([
    { params: { message: "Add the discount code", all: true } },
  ]);
  expect(calls("writeMessage")).toHaveLength(1);
  expect(within(tools()).queryByRole("textbox", { name: "Commit message" })).toBeNull();
});

test("a branch that is pushed gets its PR by one button, which is then shown with its checks", async () => {
  const { git, user } = await start({ files: [] });
  git.edit("s1", (repo) => {
    repo.committed = ["cart.ts"];
  });
  await user.click(button("Refresh"));
  await user.click(await findButton("Open a PR"));
  await user.click(await findButton("Publish"));
  await waitFor(() => expect(git.calls.some((call) => call.action === "publish")).toBe(true));
  await showGitTab();
  await user.click(
    await within(tools()).findByRole("button", { name: /^#100 Update the project/ }),
  );
  expect(await within(tools()).findByText("Open on GitHub")).toBeTruthy();
});

test("no message is written after a turn while only the summary, the marks in Files, the changes or the PR show, and one is when Git opens", async () => {
  const app = startGit({
    repositories: { s1: repositoryOf({ files: changed }) },
    options: { commitText: () => "Add the discount code" },
  });
  const calls = (action: string) => app.git.calls.filter((call) => call.action === action);
  const turn = async () => {
    const reads = calls("status").length;
    await act(async () => app.sessions.put({ sessions: [session("s1", { state: "working" })] }));
    await act(async () => app.sessions.put({ sessions: [session("s1", { state: "idle" })] }));
    await act(async () => window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(calls("status").length).toBeGreaterThan(reads));
  };
  hideTools();
  await openSession("s1");
  await turn();
  for (const tab of ["files", "changes", "pull-request"] as const) {
    await showTool(tab);
    await turn();
  }
  expect(calls("writeMessage")).toEqual([]);

  await showGitTab();
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(calls("writeMessage")).toHaveLength(1);
});

test("typed text stays when a text arrives late or the page opens again, and the wand replaces it with a way back", async () => {
  const { git, user } = await start({}, { hold: ["writeMessage"] });
  await user.type(field(), "Mine");
  await act(async () => git.pending()[0]!.release());
  expect(field().value).toBe("Mine");
  git.setHold([]);
  await openSession("s2");
  await openSession("s1");
  await findButton("Fetch");
  expect(field().value).toBe("Mine");

  await user.click(button("Write the message again"));
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await user.click(button("Undo"));
  expect(field().value).toBe("Mine");
  expect(within(tools()).queryByRole("button", { name: "Undo" })).toBeNull();
});

const whole = "TEA: Add the discount code\n\n- Checks the code\n- Shows the new price";

test("a body stands below the message in one text, which is undone and committed whole", async () => {
  const { calls, choose, user } = await start({}, { commitText: () => whole });
  await waitFor(() => expect(field().value).toBe(whole));
  expect(field().className).toContain("field-sizing-content");
  await user.clear(field());
  await user.type(field(), "Mine{Enter}{Enter}With more");
  await user.click(button("Write the message again"));
  await waitFor(() => expect(field().value).toBe(whole));
  expect(within(tools()).getByText("Your text was replaced")).toBeTruthy();
  await user.click(button("Undo"));
  expect(field().value).toBe("Mine\n\nWith more");
  await user.click(button("Write the message again"));
  await waitFor(() => expect(field().value).toBe(whole));
  await choose(/^Commit only/);
  await waitFor(() => expect(calls("commit")).toMatchObject([{ params: { message: whole } }]));
});

test("a branch is named after the first line only", async () => {
  const main = { branch: "main", upstream: { name: "origin/main" } };
  const hint = "TEA: Add the discount code";
  const { calls, choose, user } = await start(main, { commitText: () => whole });
  await waitFor(() => expect(field().value).toBe(whole));
  await user.click(button("Start a branch"));
  await findButton("Commit and push");
  await choose(/^Commit on a new branch$/);
  await waitFor(() => expect(calls("commit")).toMatchObject([{ params: { message: whole } }]));
  expect(calls("startBranch")).toMatchObject([{ params: { hint } }, { params: { hint } }]);
});

test("changes can move to a new branch when main falls behind", async () => {
  const { calls, user } = await start({
    branch: "main",
    upstream: { name: "origin/main", behind: 1 },
    report: { pushBehind: 1 },
  });
  await findButton("Commit");
  await user.click(button("Start a branch"));
  expect(calls("startBranch")).toHaveLength(1);
  expect(calls("commit", "push")).toEqual([]);
});

test("on the main branch the button says where it pushes, and the changes can move to a branch first", async () => {
  const { calls, user } = await start({ branch: "main", upstream: { name: "origin/main" } });
  await findButton("Commit and push to main");
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await user.click(button("Start a branch"));
  await findButton("Commit and push");
  expect(calls("startBranch")).toMatchObject([{ params: { hint: "Add the discount code" } }]);
  expect(calls("commit", "push")).toEqual([]);
  expect(within(tools()).queryByRole("button", { name: "Start a branch" })).toBeNull();
});

test("the arrow has the other ways: only commit, all in one, and choose files", async () => {
  const { calls, choose, git, user } = await start();
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await choose(/^Choose files/);
  await waitFor(() => expect(document.activeElement?.closest("ul")).toBeTruthy());
  await user.click(button("Stage cart.ts"));
  await findButton("Commit 1 staged file and push");
  await choose(/^Commit only/);
  await waitFor(() => expect(calls("commit")).toHaveLength(1));
  expect(calls("push")).toEqual([]);

  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await choose(/^Commit, push and open a PR/);
  await waitFor(() => expect(calls("publish")).toHaveLength(1));
  expect(calls("publish")).toMatchObject([
    {
      params: {
        title: "Update the project",
        commit: { message: "Add the discount code", all: true },
      },
    },
  ]);
  await within(tools()).findByRole("button", { name: /^#100 Update the project/ });
  expect(git.pending()).toEqual([]);
});

test("the entries that commit say why they are off, and one that can be used says nothing", async () => {
  const { calls, user } = await start({}, { commitText: () => "" });
  const reasons = async () => {
    await user.click(button("Other ways to commit"));
    const items = await screen.findAllByRole("menuitem");
    const found = items.map((item) => ({
      name: item.textContent,
      off: item.getAttribute("aria-disabled") === "true",
    }));
    await user.click(items[0]!);
    await user.keyboard("{Escape}");
    return found;
  };
  const why = "Write a commit message";
  expect(await reasons()).toEqual([
    { name: `Commit only${why}Ctrl+Enter`, off: true },
    { name: `Commit on a new branch${why}`, off: true },
    { name: `Commit, push and open a PR${why}`, off: true },
    { name: "Choose files", off: false },
  ]);
  expect(calls("commit", "publish")).toEqual([]);
  await user.type(field(), "Mine");
  await user.click(button("Other ways to commit"));
  const only = await screen.findByRole("menuitem", { name: /^Commit only/ });
  expect(only.textContent).toBe("Commit onlyCtrl+Enter");
  expect(only.getAttribute("aria-disabled")).toBeNull();
});

test("one entry commits on a new branch, says how far it is and leaves the push to the next step", async () => {
  const { calls, choose, git, user } = await start(
    { branch: "main", upstream: { name: "origin/main" } },
    { hold: ["startBranch", "commit"] },
  );
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await choose(/^Commit on a new branch$/);
  await findButton("Starting a branch…");
  await user.click(button("Starting a branch…"));
  await act(async () => git.pending()[0]!.release());
  await findButton("Committing…");
  expect(await screen.findByRole("button", { name: /add-the-discount-code/ })).toBeTruthy();
  await act(async () => git.pending()[0]!.release());
  expect(
    await screen.findByText(/^Committed [0-9a-f]{7} on add-the-discount-code\.$/),
  ).toBeTruthy();
  expect(calls("startBranch")).toMatchObject([{ params: { hint: "Add the discount code" } }]);
  expect(calls("commit")).toHaveLength(1);
  expect(calls("push", "publish")).toEqual([]);
  await findButton(/^Push/);
});

test("a commit that fails on the new branch says both, keeps the message and goes on there", async () => {
  const { calls, choose, git, user } = await start({ branch: null, upstream: null });
  await user.clear(field());
  await user.type(field(), "Mine");
  git.fail({
    action: "commit",
    once: true,
    code: errorCode.gitFailed,
    message: "The hook refused it.",
  });
  await choose(/^Commit on a new branch$/);
  expect(
    await screen.findByText(
      "The changes are now on mine, but were not committed. The hook refused it.",
    ),
  ).toBeTruthy();
  expect(field().value).toBe("Mine");
  await choose(/^Commit only/);
  await waitFor(() => expect(calls("commit")).toHaveLength(2));
  expect(calls("startBranch")).toHaveLength(1);
});

test("a server that cannot start a branch says so at the entry until the next connection", async () => {
  const { calls, choose, git, user } = await start();
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  git.fail({
    action: "startBranch",
    once: true,
    code: errorCode.unknownMethod,
    message: "The server is too old to work with Git.",
  });
  await choose(/^Commit on a new branch$/);
  expect(await screen.findByText("The server is too old to work with Git.")).toBeTruthy();
  expect(calls("commit")).toEqual([]);
  await user.click(button("Other ways to commit"));
  const entry = await screen.findByRole("menuitem", { name: /^Commit on a new branch/ });
  expect(entry.textContent).toBe("Commit on a new branchUpdate the server to do this");
  expect(entry.getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    git.setConnected(false);
    git.setConnected(true);
  });
  await waitFor(() => expect(entry.getAttribute("aria-disabled")).toBeNull());
});

test("a pull request of another branch is not shown as the one of this branch", async () => {
  const link = { ...sampleLink(7, "1".repeat(40)), title: "Another change", head: "other" };
  await start({ pullRequest: link });
  await findButton("Commit and push");
  expect(within(tools()).queryByRole("button", { name: /^#7/ })).toBeNull();
});

test("a server that cannot write the text or start a branch gets neither button", async () => {
  await start(
    { branch: "main", upstream: { name: "origin/main" } },
    {
      failures: [
        { action: "writeMessage", code: errorCode.unknownMethod, message: "Unknown method" },
      ],
    },
  );
  await findButton("Commit and push to main");
  await waitFor(() =>
    expect(
      within(tools()).queryByRole("button", { name: /Write the message|Start a branch/ }),
    ).toBeNull(),
  );
  expect(within(tools()).queryByText("Unknown method")).toBeNull();
  expect(field().value).toBe("");
});

test("a push that fails after the commit says so and leaves Push as the step", async () => {
  const { user } = await start(
    {},
    {
      failures: [
        {
          action: "push",
          code: errorCode.gitFailed,
          message: "The remote refused it.",
          once: true,
        },
      ],
    },
  );
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await user.click(button("Commit and push"));
  expect(await screen.findByText("The remote refused it.")).toBeTruthy();
  await user.click(await findButton("Push 1 commit"));
  await findButton("Open a PR");
});

test("a file that likely holds a secret is left out until the person includes it", async () => {
  const { calls, git, user } = await start({
    files: [...changed, { path: ".env", worktree: "KEY=1\n", leftOut: true }],
  });
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  expect(button("Include").parentElement!.textContent).toContain("is left out");
  await user.click(button("Include"));
  await findButton("Commit and push");
  expect(calls("stage").map((call) => "params" in call && call.params)).toEqual([
    { all: true },
    { paths: [".env"] },
  ]);
  expect(screen.getByRole("list", { name: "Staged, 3" })).toBeTruthy();
  expect(within(tools()).queryByRole("button", { name: "Include" })).toBeNull();
  expect(git.pending()).toEqual([]);
});

test("with only left out files there is nothing to commit, and the branch can still get its PR", async () => {
  const { calls, user } = await start({
    files: [...changed, { path: "a.pem", worktree: "x\n", leftOut: true }],
  });
  await waitFor(() => expect(field().value).toBe("Add the discount code"));
  await user.click(button("Commit and push"));
  await findButton("Open a PR");
  expect(calls("commit")).toHaveLength(1);
  expect(within(tools()).queryByRole("textbox", { name: "Commit message" })).toBeNull();
  expect(button("Include")).toBeTruthy();
});

test("a branch whose only change is a left out file gets no PR", async () => {
  const { calls } = await start({ files: [{ path: ".env", worktree: "x\n", leftOut: true }] });
  await waitFor(() => expect(calls("baseFiles")).toHaveLength(1));
  expect(within(tools()).queryByRole("button", { name: "Open a PR" })).toBeNull();
  expect(button("Include")).toBeTruthy();
});
