import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import { showView } from "../history";
import { writeSavedSetting } from "../saved-settings";
import { failed } from "../sessions";
import { createMockGitSource, createMockSource, renderApp } from "../test/app";
import { repositoryOf, startPullRequest } from "../test/git";
import { fakeSignIn, signInFrom, waitingForCode } from "../test/sign-in";

beforeEach(() => localStorage.clear());

const title = "Sign in to GitHub";
const dialog = () => within(screen.getByRole("dialog", { name: title }));
const noDialog = () => expect(screen.queryByRole("dialog", { name: title })).toBeNull();
const button = (name: string) => dialog().getByRole("button", { name });

async function firstRun() {
  writeSavedSetting("gettingStarted.step", "github");
  const signIn = fakeSignIn();
  const git = createMockGitSource({
    repositories: {},
    account: { state: "signed-out", message: "Run gh auth login" },
  });
  const source = createMockSource({ projects: [], sessions: [] }, { forgeSignIn: signIn });
  const { user } = renderApp({ source, git });
  await act(async () => showView({ kind: "start" }));
  await user.click(await screen.findByRole("button", { name: "Sign in" }));
  return { user, git, signIn };
}

test("the first run signs in with a code, and then shows the account", async () => {
  const { user, git, signIn } = await firstRun();
  expect(screen.queryByText("gh auth login")).toBeNull();
  const forGit = dialog().getByRole("switch", {
    name: /^This also lets Git use your GitHub account on /,
  });
  expect(forGit.getAttribute("aria-checked")).toBe("true");
  expect(signIn.start).not.toHaveBeenCalled();
  await user.click(button("Get a code"));
  expect(signIn.start).toHaveBeenCalledExactlyOnceWith({ forge: "github", git: true });
  await signIn.tell(waitingForCode);
  expect(dialog().getByText("1A2B-3C4D")).toBeTruthy();
  await user.click(button("Copy"));
  expect(await navigator.clipboard.readText()).toBe("1A2B-3C4D");
  const link = dialog().getByRole("link", { name: "Open GitHub" });
  expect(link.getAttribute("href")).toBe("https://github.com/login/device");
  expect(link.getAttribute("target")).toBe("_blank");
  git.setAccount({ state: "signed-in", login: "octocat" });
  await signIn.tell({ state: "signed-in", login: "octocat", git: "set-up" });
  expect(dialog().getByText("octocat")).toBeTruthy();
  await user.click(button("Done"));
  noDialog();
  expect(screen.getByRole("dialog", { name: "Getting started" })).toBeTruthy();
  expect(await screen.findByText("octocat")).toBeTruthy();
  expect(signIn.stop).not.toHaveBeenCalled();
});

test("the missing tool is downloaded in view, and the code follows by itself", async () => {
  const { user, signIn } = await firstRun();
  await user.click(button("Get a code"));
  await signIn.tell({ state: "getting-tool", percent: 0 });
  expect(dialog().getByText(/^Getting GitHub's tool\./)).toBeTruthy();
  await signIn.tell({ state: "getting-tool", percent: 40 });
  expect(dialog().getByRole("progressbar").getAttribute("aria-valuenow")).toBe("40");
  expect(dialog().queryByRole("button", { name: "Try again" })).toBeNull();
  await signIn.tell(waitingForCode);
  expect(dialog().getByText("1A2B-3C4D")).toBeTruthy();
  expect(dialog().queryByRole("progressbar")).toBeNull();
  expect(signIn.start).toHaveBeenCalledTimes(1);
});

test("Cancel stops the download at once", async () => {
  const { user, signIn } = await firstRun();
  await user.click(button("Get a code"));
  await signIn.tell({ state: "getting-tool", percent: 40 });
  await user.click(button("Cancel"));
  expect(signIn.stop).toHaveBeenCalledExactlyOnceWith({ run: "run-1" });
  noDialog();
});

test("Git can be left out, and a failure to set it up is said", async () => {
  const { user, signIn } = await firstRun();
  await user.click(dialog().getByRole("switch"));
  await user.click(button("Get a code"));
  expect(signIn.start).toHaveBeenCalledExactlyOnceWith({ forge: "github", git: false });
  await signIn.tell({ state: "signed-in", login: "octocat", git: "failed" });
  expect(dialog().getByText("gh auth setup-git")).toBeTruthy();
});

test("Escape asks before it stops a code that waits, with the keyboard alone", async () => {
  const { user, signIn } = await firstRun();
  button("Get a code").focus();
  await user.keyboard("{Enter}");
  await signIn.tell(waitingForCode);
  await user.keyboard("{Escape}");
  const confirm = () => within(screen.getByRole("dialog", { name: "Stop signing in?" }));
  await user.click(confirm().getByRole("button", { name: "Keep signing in" }));
  expect(signIn.stop).not.toHaveBeenCalled();
  expect(dialog().getByText("1A2B-3C4D")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(confirm().getByRole("button", { name: "Stop" }));
  expect(signIn.stop).toHaveBeenCalledExactlyOnceWith({ run: "run-1" });
  noDialog();
  expect(screen.getByRole("dialog", { name: "Getting started" })).toBeTruthy();
});

test("a refusal is shown, and another try starts over", async () => {
  const { user, signIn } = await firstRun();
  signIn.start.mockResolvedValueOnce(failed("Somebody is already signing in.", "setup_busy"));
  await user.click(button("Get a code"));
  expect((await dialog().findByRole("alert")).textContent).toBe("Somebody is already signing in.");
  expect(document.activeElement).toBe(button("Try again"));
  await user.click(button("Try again"));
  await signIn.tell({ state: "timed-out" });
  expect(dialog().getByRole("alert").textContent).toContain("not used in time");
  expect(signIn.start).toHaveBeenCalledTimes(2);
});

test("the pull request of a session offers it too", async () => {
  const signIn = fakeSignIn();
  const { git } = await startPullRequest({
    repositories: { s1: repositoryOf() },
    options: { account: { state: "signed-out", message: "Run gh auth login" } },
    signIn,
  });
  git.setAccount({ state: "signed-in", login: "octocat" });
  const region = () => screen.getByRole("region", { name: "Pull request" });
  expect(region().textContent).not.toContain("gh auth login");
  await signInFrom(region, signIn);
  await waitFor(() =>
    expect(within(region()).getByRole("button", { name: "Publish" })).toBeTruthy(),
  );
});
