import { act, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { updateLayout, withTools } from "../layout/layout";
import { openSession, startGit } from "../test/git";
import { session } from "../test/sessions";

test("the session header shows its pull request and opens the Pull request tab", async () => {
  const { user } = startGit({
    sessions: [
      session("s1", {
        title: "Alpha",
        pullRequest: { number: 12, state: "open", checks: "failed", failed: 2, pending: 0 },
      }),
      session("s2", { title: "Beta" }),
    ],
  });
  act(() => updateLayout((state, window) => withTools(state, false, window)));
  await openSession("s1");
  const chip = screen.getByRole("button", {
    name: "Show pull request 12, open, 2 checks failed",
  });
  expect(chip.textContent).toBe("#12");
  await user.click(chip);
  expect(screen.getByRole("tab", { name: "Pull request" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  await openSession("s2");
  expect(screen.queryByRole("button", { name: /^Show pull request/ })).toBeNull();
});
