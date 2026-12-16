import { act, screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { showPullRequestTab, startOpen } from "../test/git";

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
