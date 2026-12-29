import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test } from "vite-plus/test";
import type { SavedSettingValue } from "@whaleshark/protocol";
import { writeSavedSetting } from "../saved-settings";
import { openSession, repositoryOf, showTool, startGit } from "../test/git";
import { useFastClock } from "../test/fast-clock";
import { showInChanges } from "./reveal";

beforeEach(useFastClock);

type Start = SavedSettingValue<"changes.start">;

const file = (name: string) => ({
  path: `src/${name}.ts`,
  head: "one\n",
  index: "one\n",
  worktree: "one\ntwo\n",
});

async function open(start?: Start) {
  if (start) writeSavedSetting("changes.start", start);
  const app = startGit({ repositories: { s1: repositoryOf({ files: ["a", "b"].map(file) }) } });
  await openSession("s1");
  await showTool("changes");
  const page = within(screen.getByRole("tabpanel"));
  await app.user.click(page.getByRole("combobox", { name: "Changes to show" }));
  await app.user.click(await screen.findByRole("option", { name: "Not committed" }));
  const section = (name: string) => within(page.getByRole("region", { name: `src/${name}.ts` }));
  const header = (name: string) => section(name).getAllByRole("button")[0]!;
  await page.findByRole("region", { name: "src/b.ts" });
  await waitFor(() => expect(header("b").textContent).toContain("+1"));
  const opened = () => ["a", "b"].filter((name) => header(name).ariaExpanded === "true");
  const press = (name: string) => app.user.click(page.getByRole("button", { name }));
  return { ...app, page, section, header, opened, press };
}

const choose = (value: Start) => act(() => writeSavedSetting("changes.start", value));

test.each<[Start, string[]]>([
  ["auto", ["a", "b"]],
  ["open", ["a", "b"]],
  ["folded", []],
])("with %s, Changes starts with %j open, each with its counts", async (start, expected) => {
  const { opened, section } = await open(start);
  expect(opened()).toEqual(expected);
  section("a").getByRole("button", { name: "Seen" });
});

test("a seen file starts folded whatever is chosen, and one that is folded can be marked", async () => {
  const { opened, user, section } = await open("open");
  await user.click(section("a").getByRole("button", { name: "Seen" }));
  expect(opened()).toEqual(["b"]);
  choose("folded");
  const mark = section("b").getByRole("button", { name: "Seen" });
  await user.click(mark);
  expect(mark.getAttribute("aria-pressed")).toBe("true");
  choose("open");
  expect(opened()).toEqual([]);
});

test("a change of the setting moves the files nobody touched at once", async () => {
  const { opened, user, header, press } = await open();
  await user.click(header("a"));
  await user.click(header("a"));
  expect(opened()).toEqual(["a", "b"]);
  choose("folded");
  expect(opened()).toEqual(["a"]);
  await press("Expand all");
  expect(opened()).toEqual(["a", "b"]);
  await press("Collapse all");
  choose("open");
  expect(opened()).toEqual([]);
});

test("Show in Changes and a match in Find open their file among folded ones", async () => {
  const { user } = await open("folded");
  await showTool("git");
  act(() => showInChanges("src/b.ts", "uncommitted"));
  const page = within(screen.getByRole("tabpanel"));
  await page.findByRole("region", { name: "src/b.ts" });
  const expanded = () =>
    page.getAllByRole("button", { expanded: true }).filter((b) => b.closest("section[data-path]"));
  await waitFor(() => expect(expanded().map((b) => b.textContent)).toEqual(["b.tssrc+1"]));
  await user.keyboard("{Control>}f{/Control}");
  await user.type(page.getByRole("textbox", { name: "Find in changes" }), "two");
  await page.findByText("1 of 2");
  expect(expanded()).toHaveLength(2);
});
