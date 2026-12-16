import { actionButton } from "../test/forge";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { createMockForgeSource } from "../forge/mock-source";
import { forgeActions, writeActions } from "../forge/navigation";
import { updateLayout, withTools } from "../layout/layout";
import { openSession, showPullRequestTab, startGit, startOpen } from "../test/git";
import { session } from "../test/sessions";

const region = () => screen.queryByRole("region", { name: "Pull request" });
const selected = () =>
  screen.getAllByRole("tab").find((tab) => tab.getAttribute("aria-selected") === "true")
    ?.textContent;

test("the pull request has a tab of its own, and Git keeps the commit and push actions", async () => {
  await startOpen();
  await screen.findByRole("button", { name: "Fetch" });
  expect(region()).toBeNull();
  await showPullRequestTab();
  expect(await screen.findByText("No pull request")).toBeTruthy();
  expect(region()).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Fetch" })).toBeNull();
});

test("Publish from the command palette opens the form in the Pull request tab", async () => {
  await startOpen();
  const publish = commandById("git.publish");
  await waitFor(() => expect(publish.available()).toBe(true));
  await act(async () => publish.run());
  expect(selected()).toBe("Pull request");
  expect(await screen.findByRole("form", { name: "Publish pull request" })).toBeTruthy();
});

test("a linked pull request shows its Forge view with the same actions, outside the Forge page", async () => {
  const { sessions } = startGit({
    sessions: [
      session("s1", {
        title: "Alpha",
        pullRequest: { number: 100, state: "open", checks: "passed", failed: 0, pending: 0 },
      }),
    ],
  });
  sessions.forge = () => createMockForgeSource("p1", "s1");
  act(() => updateLayout((state, window) => withTools(state, false, window)));
  await openSession("s1");
  await showPullRequestTab();
  const forge = await screen.findByRole("region", { name: "Pull request #100 on GitHub" });
  expect(await within(forge).findByRole("button", { name: /Work on this/ })).toBeTruthy();
  expect(actionButton(forge, "Convert to draft")).toBeTruthy();
  expect(within(forge).queryByRole("button", { name: "Show list" })).toBeNull();
  expect(forgeActions()).toBeUndefined();
  expect(writeActions()).toBeUndefined();
});

test("pending review comments in the Pull request tab survive a reconnect and warn before leaving", async () => {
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
  const item = () => screen.getByRole("region", { name: "Pull request #100 on GitHub" });
  await screen.findByRole("region", { name: "Pull request #100 on GitHub" });
  const press = async (name: string, role = "button") =>
    act(async () => {
      fireEvent.click(
        role === "button" ? actionButton(item(), name) : within(item()).getByRole(role, { name }),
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
  await screen.findByRole("region", { name: "Pull request #100 on GitHub" });
  await press("Files", "tab");
  expect(within(item()).getByLabelText<HTMLTextAreaElement>("Pending comment 1").value).toBe(
    "keep this line",
  );
  await openSession("s2");
  expect(screen.getByRole("dialog", { name: "Leave with pending review comments?" })).toBeTruthy();
});
