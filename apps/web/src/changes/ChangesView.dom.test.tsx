import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import type { FileChange } from "../diff/model";
import { createMockGitSource } from "../git/mock-source";
import { createMockSource } from "../sessions/mock";
import { showToolsTab } from "../shell/tools-tab";
import { renderApp } from "../test/app";
import { openSession, repositoryOf } from "../test/git";
import { project, session } from "../test/sessions";
import { toolItem, userItem } from "../test/timeline";

const change = (path: string, text: string): FileChange => ({
  change: "modified",
  path,
  binary: false,
  hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text }] }],
});

function start(extra: ReturnType<typeof toolItem>[] = []) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha" })],
    timelines: {
      s1: [
        userItem(1),
        toolItem(2, { kind: "edit", changes: [change("src/first.ts", "one")] }),
        userItem(3),
        toolItem(4, { kind: "edit", changes: [change("src/second.ts", "two")] }),
        ...extra,
      ],
    },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
  return { ...renderApp({ source, git }), git };
}

async function showChanges() {
  await openSession("s1");
  await act(async () => {
    showToolsTab("changes");
    await Promise.resolve();
  });
  return screen.getByRole("tabpanel");
}

const files = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole("region")
    .map((region) => region.getAttribute("aria-label"))
    .filter((name) => name?.startsWith("src/"));

test("This session shows both edited files and Last turn only the last edit", async () => {
  const { user } = start();
  const panel = await showChanges();
  await within(panel).findByRole("region", { name: "src/second.ts" });
  expect(files(panel)).toEqual(["src/first.ts", "src/second.ts"]);
  expect(within(panel).queryByText(/not listed here/)).toBeNull();
  await user.click(within(panel).getByRole("combobox", { name: "Changes to show" }));
  await user.click(await screen.findByRole("option", { name: "Last turn" }));
  await within(panel).findByRole("region", { name: "src/second.ts" });
  expect(files(panel)).toEqual(["src/second.ts"]);
});

test("a command in the range says its files are not listed and leads to Not committed", async () => {
  const { user } = start([
    toolItem(5, { kind: "command", command: "touch x", exitCode: 0, output: null }),
  ]);
  const panel = await showChanges();
  await within(panel).findByText("Files changed by commands are not listed here.");
  await user.click(within(panel).getByRole("button", { name: "See Not committed" }));
  await within(panel).findByRole("region", { name: "src/app.ts, Staged" });
  expect(within(panel).getByRole("combobox", { name: "Changes to show" }).textContent).toContain(
    "Not committed",
  );
});

test("files fold one by one or all at once, and lines can wrap", async () => {
  const { user } = start();
  const panel = await showChanges();
  const first = await within(panel).findByRole("button", { name: /first\.ts/, expanded: true });
  expect(first.getAttribute("aria-expanded")).toBe("true");
  await user.click(first);
  expect(first.getAttribute("aria-expanded")).toBe("false");
  await user.click(within(panel).getByRole("button", { name: "Expand all" }));
  expect(first.getAttribute("aria-expanded")).toBe("true");
  await user.click(within(panel).getByRole("button", { name: "Collapse all" }));
  expect(
    within(panel)
      .getAllByRole("button", { expanded: false })
      .map((button) => button.textContent),
  ).toHaveLength(2);
  await user.click(within(panel).getByRole("button", { name: "Expand all" }));
  await user.click(within(panel).getByRole("button", { name: "Wrap lines" }));
  expect(within(panel).getByRole("region", { name: "Diff of src/first.ts" }).innerHTML).toContain(
    "whitespace-pre-wrap",
  );
});

test("Not committed reads the diffs of many files in a few requests, a few at a time, from the top", async () => {
  const files = Array.from({ length: 200 }, (_, index) => ({
    path: `src/part${String(index).padStart(3, "0")}.ts`,
    head: "one\n",
    index: "one\n",
    worktree: "one\ntwo\n",
  }));
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { title: "Alpha" })],
    timelines: { s1: [userItem(1)] },
  });
  const git = createMockGitSource({ repositories: { s1: repositoryOf({ files }) } });
  const read = git.diff;
  const held: (() => void)[] = [];
  const asked: string[][] = [];
  git.diff = (id, request) => {
    asked.push([request.path, ...(request.more ?? []).map((file) => file.path)]);
    return new Promise((resolve) => held.push(() => resolve(read(id, request))));
  };
  const { user } = renderApp({ source, git });
  const panel = await showChanges();
  await user.click(within(panel).getByRole("combobox", { name: "Changes to show" }));
  await user.click(await screen.findByRole("option", { name: "Not committed" }));
  await within(panel).findByRole("region", { name: "src/part199.ts" });
  let most = 0;
  while (held.length > 0) {
    most = Math.max(most, held.length);
    await act(async () => {
      for (const release of held.splice(0)) release();
      await Promise.resolve();
    });
  }
  expect(most).toBe(8);
  expect(asked.map((paths) => paths.length)).toEqual([...Array.from({ length: 12 }, () => 16), 8]);
  expect(asked.flat()).toEqual(files.map((file) => file.path));
  expect(within(panel).queryByText("Reading the diff…")).toBeNull();
  expect(within(panel).getAllByRole("region", { name: /^Diff of / })).toHaveLength(200);
});

test("This session names a file inside the session's folder from that folder, with the full path on hover", async () => {
  start([
    toolItem(5, { kind: "edit", changes: [change("/code/p1/lib/util.ts", "three")] }),
    toolItem(6, { kind: "edit", changes: [change("/elsewhere/notes.md", "four")] }),
  ]);
  const panel = await showChanges();
  const inside = await within(panel).findByRole("region", { name: "lib/util.ts" });
  const header = within(inside).getByRole("button", { expanded: true });
  expect(header.textContent).toContain("util.ts");
  expect(header.textContent).not.toContain("/code/p1");
  expect(header.getAttribute("title")).toBe("/code/p1/lib/util.ts");
  expect(within(panel).getByRole("region", { name: "/elsewhere/notes.md" })).toBeTruthy();
});

test("Side by side shows each edit in two columns", async () => {
  const { user } = start();
  const panel = await showChanges();
  await within(panel).findByRole("region", { name: "src/second.ts" });
  expect(panel.querySelector("[data-pair]")).toBeNull();
  await user.click(within(panel).getByRole("button", { name: "Side by side" }));
  const pairs = panel.querySelectorAll("[data-pair]");
  expect(pairs.length).toBe(2);
  expect(pairs[0]!.children[0]!.getAttribute("data-line")).toBeNull();
  expect(pairs[0]!.children[1]!.textContent).toContain("one");
});

test("Show in Changes from an edit card opens This session at that file", async () => {
  const { user } = start();
  await openSession("s1");
  const show = await screen.findAllByRole("button", { name: "Show src/first.ts in Changes" });
  await user.click(show[0]!);
  const panel = screen.getByRole("tabpanel");
  const section = await within(panel).findByRole("region", { name: "src/first.ts" });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(section!).getAllByRole("button")[0]),
  );
  expect(within(panel).getByRole("combobox", { name: "Changes to show" }).textContent).toBe(
    "This session",
  );
});

test("Show in Changes from Git's list opens Not committed at that file", async () => {
  const { user } = start();
  await openSession("s1");
  await act(async () => {
    showToolsTab("git");
    await Promise.resolve();
  });
  const [show] = (await screen.findAllByRole("button", { name: /^Show .+ in Changes$/ })).filter(
    (button) => button.closest("[data-list]") && !button.ariaLabel?.startsWith("Show staged "),
  );
  const path = show!.getAttribute("aria-label")!.slice(5, -11);
  await user.click(show!);
  const panel = screen.getByRole("tabpanel");
  const [section] = await within(panel).findAllByRole("region", {
    name: new RegExp("^" + path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(?![\\w.])"),
  });
  await waitFor(() =>
    expect(document.activeElement).toBe(within(section!).getAllByRole("button")[0]),
  );
  expect(within(panel).getByRole("combobox", { name: "Changes to show" }).textContent).toBe(
    "Not committed",
  );
});

test("Against base branch lists the branch's files and asks again ignoring whitespace", async () => {
  const { user, git } = start();
  const panel = await showChanges();
  await user.click(within(panel).getByRole("combobox", { name: "Changes to show" }));
  await user.click(await screen.findByRole("option", { name: "Against base branch" }));
  await within(panel).findByText(/Compared with where this branch left/);
  const sections = () =>
    within(panel)
      .getAllByRole("region")
      .filter((region) => region.tagName === "SECTION");
  expect(sections().length).toBeGreaterThan(0);
  const diffs = () => git.calls.flatMap((call) => (call.action === "diff" ? [call.params] : []));
  await waitFor(() => expect(diffs().some((params) => params.side === "base")).toBe(true));
  expect(diffs().some((params) => params.ignoreWhitespace)).toBe(false);
  await user.click(within(panel).getByRole("button", { name: "Ignore whitespace" }));
  await waitFor(() =>
    expect(diffs().some((params) => params.side === "base" && params.ignoreWhitespace)).toBe(true),
  );
});
