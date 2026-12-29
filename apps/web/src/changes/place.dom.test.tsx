import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { openSession, replaceRepository, repositoryOf, showTool, startGit } from "../test/git";
import { headerHeight, lineHeight, stackLayout } from "../test/stacked-layout";

beforeEach(useFastClock);
afterEach(() => {
  vi.restoreAllMocks();
});

const viewHeight = 200;

const added = (name: string, count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => `${name} ${from + index}\n`).join("");

const file = (name: string, lines: string) => ({
  path: `src/${name}.ts`,
  head: "same\n",
  index: "same\n",
  worktree: "same\n" + lines,
});

const repository = (a: string) => ({ files: [file("a", a), file("b", added("b", 40))] });

async function open(first: ReturnType<typeof repository>) {
  const app = startGit({ repositories: { s1: repositoryOf(first) } });
  await openSession("s1");
  await showTool("changes");
  const page = within(screen.getByRole("tabpanel"));
  await app.user.click(page.getByRole("combobox", { name: "Changes to show" }));
  await app.user.click(await screen.findByRole("option", { name: "Not committed" }));
  for (const name of ["src/a.ts", "src/b.ts"]) {
    const section = within(await page.findByRole("region", { name }));
    await app.user.click(await section.findByRole("button", { name: /^Show \d+ more lines$/ }));
  }
  const scroller = page.getByRole("region", { name: "src/a.ts" }).closest(".overflow-y-auto")!;
  stackLayout(scroller, viewHeight);
  const line = (code: string) =>
    [...scroller.querySelectorAll("[data-line]")].find(
      (element) => element.lastElementChild!.textContent === code,
    );
  const top = (code: string) => line(code)!.getBoundingClientRect().top;
  const change = async (next: ReturnType<typeof repository>, code: string, isThere: boolean) => {
    replaceRepository(app.git, "s1", next);
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(!!line(code)).toBe(isThere));
  };
  return { page, scroller, line, top, change };
}

const before = added("a", 60);

test.each([
  ["grows below", before + added("later", 20), "later 19", true],
  ["shrinks below", added("a", 40), "a 59", false],
  ["grows above", added("earlier", 20) + before, "earlier 0", true],
  ["shrinks above", added("a", 50, 10), "a 0", false],
])("the lines being read stay when their file %s", async (_, after, code, isThere) => {
  const { scroller, top, change } = await open(repository(before));
  scroller.scrollTop = 600;
  const place = top("a 30");
  expect(place).toBeGreaterThan(0);
  expect(place).toBeLessThan(viewHeight);
  await change(repository(after), code, isThere);
  expect(top("a 30")).toBe(place);
});

test("the next file stays when a file above the view changes", async () => {
  const { scroller, top, change } = await open(repository(before));
  scroller.scrollTop = 61 * lineHeight + 2 * headerHeight + 400;
  const place = top("b 20");
  await change(repository(before + added("later", 20)), "later 19", true);
  expect(top("b 20")).toBe(place);
});

test("when all that is on screen of a long file goes, the page stays at that file", async () => {
  const { page, scroller, line, top, change } = await open(repository(before));
  const startOf = (name: string) => page.getByRole("region", { name }).getBoundingClientRect().top;
  scroller.scrollTop = 900;
  await change(repository("only\n"), "only", true);
  expect(startOf("src/a.ts")).toBeCloseTo(0);

  await change(repository(before), "a 59", true);
  scroller.scrollTop = 61 * lineHeight + headerHeight - 100;
  expect(line("a 59")).toBeDefined();
  const place = top("b 0");
  expect(place).toBeLessThan(viewHeight);
  await change(repository("only\n"), "only", true);
  expect(top("b 0")).toBe(place);
});
