import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { gitWhitespaceOnlyFeature } from "@whaleshark/protocol";
import { ok } from "../sessions";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { replaceRepository, showTool, startGit, openSession, repositoryOf } from "../test/git";
import { useFastClock } from "../test/fast-clock";
import type { MockFile } from "../git/mock-repository";
import * as ready from "../sessions/ready";
import { commentsOf } from "./comments";
import { showInChanges } from "./reveal";

beforeEach(useFastClock);

const real: MockFile = { path: "src/real.ts", head: "a\n", index: "a\n", worktree: "changed\n" };
const spaces: MockFile = {
  path: "src/spaces.ts",
  head: "if a\n",
  index: "if a\n",
  worktree: "  if a\n",
};
const both: MockFile = { path: "src/both.ts", head: "b c\n", index: "b  c\n", worktree: "b\tc\n" };
const oneHidden = "1 file is hidden because only its whitespace changed.";
const threeHidden = "3 files are hidden because only their whitespace changed.";
const notFound = "Files with only whitespace changes could not be found.";

type App = ReturnType<typeof startGit>;

async function open(files = [real, spaces, both], name = "Not committed") {
  const app = startGit({ repositories: { s1: repositoryOf({ files }) } });
  await openSession("s1");
  await showTool("changes");
  const panel = screen.getByRole("tabpanel");
  await choose(app, panel, name);
  const page = within(panel);
  const names = () =>
    page
      .queryAllByRole("region")
      .filter((region) => region.tagName === "SECTION" && region.dataset.path)
      .map((region) => region.getAttribute("aria-label"));
  await waitFor(() => expect(names().length + page.queryAllByText(/hidden/).length).not.toBe(0));
  const listed = () =>
    page.queryByRole("navigation")
      ? within(page.getByRole("navigation"))
          .getAllByRole("button")
          .map((button) => button.textContent)
      : [];
  const ignore = () => app.user.click(page.getByRole("button", { name: "Ignore whitespace" }));
  const asked = () =>
    app.git.calls.flatMap((call) => (call.action === "whitespaceOnly" ? [call.params] : []));
  const release = () =>
    act(async () => {
      app.git.setHold(false);
      for (const call of app.git.pending()) call.release();
      await Promise.resolve();
    });
  const press = (button: string) => app.user.click(page.getByRole("button", { name: button }));
  return { ...app, panel, page, names, listed, ignore, asked, release, press };
}

async function choose({ user }: Pick<App, "user">, panel: HTMLElement, name: string) {
  await user.click(within(panel).getByRole("combobox", { name: "Changes to show" }));
  await user.click(await screen.findByRole("option", { name }));
}

const everyRow = ["src/both.ts, Staged", "src/both.ts", "src/real.ts", "src/spaces.ts"];
const focusWindow = () => act(() => void window.dispatchEvent(new Event("focus")));

describe("Ignore whitespace", () => {
  test("files with only whitespace changes leave the diffs and the list, and one press shows them and hides them again", async () => {
    const { page, names, listed, ignore, asked, press } = await open();
    expect(names()).toEqual(everyRow);
    expect(asked()).toEqual([]);
    await ignore();
    const line = await page.findByText(threeHidden);
    expect(line.getAttribute("role")).toBe("status");
    expect(names()).toEqual(["src/real.ts"]);
    expect(listed()).toEqual(["real.ts"]);
    expect(asked()).toEqual([{ side: "staged" }, { side: "unstaged" }]);

    await press("Show them");
    expect(names()).toEqual(everyRow);
    expect(listed()).toHaveLength(4);
    const shown = within(page.getByRole("region", { name: "src/spaces.ts" }));
    await shown.findByText("Only the whitespace of this file changed.");
    expect(page.queryByText("No changes here now.")).toBeNull();
    page.getByText("3 files have only whitespace changes.");

    await press("Hide them");
    expect(names()).toEqual(["src/real.ts"]);
    expect(asked()).toHaveLength(2);
    await ignore();
    expect(names()).toEqual(everyRow);
    expect(page.queryByText(/whitespace/)).toBeNull();
  });

  test("one hidden file is told as one, and none is told by nothing", async () => {
    const { page, ignore, git, asked } = await open([real, spaces]);
    await ignore();
    await page.findByText(oneHidden);
    page.getByRole("button", { name: "Show it" });
    replaceRepository(git, "s1", { files: [real] });
    focusWindow();
    await waitFor(() => expect(asked()).toHaveLength(4));
    await waitFor(() => expect(page.queryByText(/hidden/)).toBeNull());
    expect(page.queryByRole("button", { name: /^(Show|Hide) (it|them)$/ })).toBeNull();
  });

  test("when every file is hidden the line stands alone", async () => {
    const { page, names, ignore, press } = await open([spaces, both]);
    await ignore();
    await page.findByText(threeHidden);
    expect(names()).toEqual([]);
    expect(page.queryByRole("navigation")).toBeNull();
    expect(page.queryByText(/No changes/)).toBeNull();
    await press("Show them");
    expect(names()).toHaveLength(3);
  });

  test("the branch and a commit ask for their own side", async () => {
    const base = await open([real, spaces, both], "Against base branch");
    await base.ignore();
    await base.page.findByText("2 files are hidden because only their whitespace changed.");
    expect(base.names()).toEqual(["src/real.ts"]);
    expect(base.asked()).toEqual([{ side: "base" }]);
    base.page.getByText(/Compared with where this branch left/);

    const commit = "a".repeat(40);
    const read = vi
      .spyOn(base.git, "whitespaceOnly")
      .mockResolvedValue(ok({ paths: ["welcome.md"], more: false }));
    await choose(base, base.panel, "Commits");
    await base.user.click(await base.page.findByText("Add a welcome note"));
    await base.page.findByText(oneHidden);
    expect(read.mock.calls).toEqual([["s1", { side: "commit", commit }]]);
    expect(base.names()).toEqual([]);
  });

  test("the button starts off, is remembered, and stays out of This session", async () => {
    expect(readSavedSetting("changes.ignoreWhitespace")).toBe(false);
    const first = await open();
    await first.ignore();
    await first.page.findByText(threeHidden);
    await choose(first, first.panel, "This session");
    expect(first.page.queryByRole("button", { name: "Ignore whitespace" })).toBeNull();
    expect(first.page.queryByText(/hidden/)).toBeNull();
    first.unmount();
    const { page } = await open();
    await page.findByText(threeHidden);
    expect(
      page.getByRole("button", { name: "Ignore whitespace" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  test("shown files are hidden again after Ignore whitespace is pressed or another range is chosen", async () => {
    const app = await open();
    await app.ignore();
    await app.page.findByText(threeHidden);
    await app.press("Show them");
    await app.ignore();
    await app.ignore();
    await app.page.findByText(threeHidden);
    await app.press("Show them");
    await choose(app, app.panel, "Against base branch");
    await app.page.findByText("2 files are hidden because only their whitespace changed.");
    await choose(app, app.panel, "Not committed");
    await app.page.findByText(threeHidden);
  });

  test("Expand all, Find and Seen leave hidden files alone", async () => {
    const app = await open();
    const file = () => within(app.page.getByRole("region", { name: "src/spaces.ts" }));
    await app.user.click(await file().findByRole("button", { name: "Seen" }));
    await app.ignore();
    await app.page.findByText(threeHidden);
    await app.press("Collapse all");
    await app.press("Expand all");
    await app.user.click(app.page.getByRole("button", { name: /real\.ts/, expanded: true }));
    await app.user.keyboard("{Control>}f{/Control}");
    await app.user.type(app.page.getByRole("textbox", { name: "Find in changes" }), "a");
    await app.page.findByText("1 of 2");
    await app.user.click(app.page.getByRole("button", { name: "Close find" }));
    await app.ignore();
    const mark = await file().findByRole("button", { name: "Seen" });
    await waitFor(() => expect(mark.getAttribute("aria-pressed")).toBe("true"));
  });
});

describe("while the answer is not there", () => {
  test("every file stays and nothing is said until both sides have answered", async () => {
    const { git, page, names, ignore, release } = await open();
    git.setHold(["whitespaceOnly"]);
    await ignore();
    await waitFor(() => expect(git.pending()).toHaveLength(2));
    await act(async () => git.pending()[0]!.release());
    expect(names()).toEqual(everyRow);
    expect(page.queryByText(/hidden|could not/)).toBeNull();
    await release();
    expect(names()).toEqual(["src/real.ts"]);
  });

  test("the diffs stay as they were until they are read again", async () => {
    const { git, page, ignore, release } = await open([spaces]);
    const comment = () => page.queryAllByRole("button", { name: /^Comment on/ });
    await waitFor(() => expect(comment()).toHaveLength(2));
    git.setHold(["diff", "whitespaceOnly"]);
    await ignore();
    await waitFor(() => expect(git.pending()).toHaveLength(3));
    expect(comment()).toHaveLength(2);
    expect(page.queryByText("Reading the diff…")).toBeNull();
    await release();
    await page.findByText(oneHidden);
  });

  test("the last answer counts until the list that was read again has its own", async () => {
    const { git, page, names, ignore, release, asked } = await open([real, spaces]);
    await ignore();
    await page.findByText(oneHidden);
    const more = { ...spaces, path: "src/more.ts" };
    replaceRepository(git, "s1", { files: [real, spaces, more] });
    git.setHold(["whitespaceOnly"]);
    focusWindow();
    await page.findByRole("region", { name: "src/more.ts" });
    page.getByText(oneHidden);
    expect(names()).toEqual(["src/more.ts", "src/real.ts"]);
    await waitFor(() => expect(git.pending()).toHaveLength(2));

    const old = git.pending();
    replaceRepository(git, "s1", { files: [real, { ...spaces, worktree: "other\n" }] });
    focusWindow();
    await waitFor(() => expect(git.pending()).toHaveLength(4));
    const answers = vi.spyOn(git, "whitespaceOnly");
    await act(async () => {
      for (const call of old) call.release();
      await Promise.resolve();
    });
    page.getByText(oneHidden);
    await release();
    await waitFor(() => expect(names()).toEqual(["src/real.ts", "src/spaces.ts"]));
    expect(answers).not.toHaveBeenCalled();
    expect(asked()).toHaveLength(6);
  });

  test("a failure lists every file again and can be tried again", async () => {
    const { git, page, names, ignore, press, asked } = await open();
    await ignore();
    await page.findByText(threeHidden);
    git.fail({ action: "whitespaceOnly", code: "failed", message: "Git is busy.", once: true });
    focusWindow();
    await page.findByText(notFound);
    expect(names()).toEqual(everyRow);
    expect(page.queryByText(/hidden/)).toBeNull();
    expect(asked()).toHaveLength(4);
    git.setHold(["whitespaceOnly"]);
    await press("Try again");
    await waitFor(() => expect(asked()).toHaveLength(6));
    expect(names()).toEqual(everyRow);
    expect(page.getByRole("button", { name: "Try again" }).hasAttribute("disabled")).toBe(true);
    git.setHold(false);
    await act(async () => {
      for (const call of git.pending()) call.release();
      await Promise.resolve();
    });
    await page.findByText(threeHidden);
  });

  test("without a connection every file is listed, and the files are hidden once it is back", async () => {
    const { git, page, names, ignore } = await open();
    await ignore();
    await page.findByText(threeHidden);
    await act(async () => git.setConnected(false));
    page.getByText(notFound);
    expect(names()).toEqual(everyRow);
    await act(async () => git.setConnected(true));
    await page.findByText(threeHidden);
  });

  test("an answer after the range has changed is dropped", async () => {
    const app = await open();
    app.git.setHold(["whitespaceOnly"]);
    await app.ignore();
    await waitFor(() => expect(app.git.pending()).toHaveLength(2));
    await choose(app, app.panel, "This session");
    await app.release();
    expect(app.page.queryByText(/hidden/)).toBeNull();
  });

  test("files beyond a cut answer stay and say what changed", async () => {
    const { git, page, names, ignore } = await open([real, spaces, both]);
    vi.spyOn(git, "whitespaceOnly").mockImplementation(async (_, { side }) =>
      ok({ paths: side === "unstaged" ? ["src/both.ts"] : [], more: true }),
    );
    await ignore();
    await page.findByText(oneHidden);
    expect(names()).toEqual(["src/both.ts, Staged", "src/real.ts", "src/spaces.ts"]);
    const file = within(page.getByRole("region", { name: "src/spaces.ts" }));
    await file.findByText("Only the whitespace of this file changed.");
  });

  test("an older server is not asked, and its files say what changed", async () => {
    const has = ready.hasFeature;
    const older = vi
      .spyOn(ready, "hasFeature")
      .mockImplementation(
        (status, feature) => feature !== gitWhitespaceOnlyFeature && has(status, feature),
      );
    const { page, names, ignore, asked } = await open();
    await ignore();
    const file = within(page.getByRole("region", { name: "src/spaces.ts" }));
    await file.findByText("Only the whitespace of this file changed.");
    expect(names()).toEqual(everyRow);
    expect(asked()).toEqual([]);
    expect(page.queryByText(/hidden|could not|No changes/)).toBeNull();
    older.mockRestore();
  });
});

describe("a way to a hidden file", () => {
  const focused = (page: ReturnType<typeof within>, name: string) =>
    waitFor(() =>
      expect(document.activeElement).toBe(
        within(page.getByRole("region", { name })).getAllByRole("button")[0],
      ),
    );

  test("Show in Changes shows the hidden files and goes there, also before the answer", async () => {
    writeSavedSetting("changes.ignoreWhitespace", true);
    writeSavedSetting("changes.start", "folded");
    const { git, page, names, release, press } = await open([real, spaces]);
    await page.findByText(oneHidden);
    act(() => showInChanges("src/spaces.ts", "uncommitted"));
    await focused(page, "src/spaces.ts");
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
    page.getByText("1 file has only whitespace changes.");
    await press("Hide it");
    expect(names()).toEqual(["src/real.ts"]);

    await showTool("git");
    git.setHold(["whitespaceOnly"]);
    act(() => showInChanges("src/spaces.ts", "uncommitted"));
    const again = within(screen.getByRole("tabpanel"));
    await again.findByRole("region", { name: "src/spaces.ts" });
    await focused(again, "src/spaces.ts");
    await release();
    await again.findByText("1 file has only whitespace changes.");
    again.getByRole("region", { name: "src/spaces.ts" });
  });

  test("a waiting comment counts, leads to its hidden file and says when its file is not there", async () => {
    const app = await open([real, spaces]);
    const file = within(app.page.getByRole("region", { name: "src/spaces.ts" }));
    await app.user.click(await file.findByRole("button", { name: "Comment on line 1" }));
    await app.user.keyboard("Why this?{Enter}");
    await app.ignore();
    await app.page.findByText(oneHidden);
    app.page.getByRole("button", { name: "Send 1 comment" });
    expect(commentsOf("s1").waiting()).toHaveLength(1);
    const go = async () => {
      await app.user.click(app.page.getByRole("button", { name: "Show the comments" }));
      const list = within(await screen.findByRole("dialog", { name: "Comments" }));
      await app.user.click(list.getByRole("button", { name: "src/spaces.ts, line 1" }));
    };
    await go();
    app.page.getByText("1 file has only whitespace changes.");
    await focused(app.page, "src/spaces.ts");
    replaceRepository(app.git, "s1", { files: [real] });
    focusWindow();
    await waitFor(() => expect(app.names()).toEqual(["src/real.ts"]));
    await go();
    await app.page.findByText("This file is not in the changes shown now.");
  });
});
