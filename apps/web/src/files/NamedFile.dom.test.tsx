import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { failed } from "../sessions";
import { createMockSource, renderApp } from "../test/app";
import { click, viewer } from "../test/files";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { createMockFilesSource } from "./mock-source";
import type { FilesSource } from "./source";

const folder = {
  "src/pay/retry.ts": { text: "one\ntwo\nthree\n" },
  "docs/guide.md": { text: "Guide\n$x^2$\n" },
  Makefile: { text: "all:\n" },
};
const answer =
  "I changed src/pay/retry.ts:3 and `retry.ts:2`, not src/pay/none.ts. See [the guide](docs/guide.md), " +
  "`Makefile` and Makefile, and **https://example.com/a.ts**.";

async function read(text: string, change: Partial<FilesSource> = {}, streaming = false) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("s1", { state: streaming ? "working" : "done" })],
    timelines: { s1: [userItem(1), agentItem(2, text, { streaming })] },
  });
  renderApp({ source, files: { ...createMockFilesSource(folder), ...change } });
  await openSession("s1");
  const conversation = screen.getByRole("region", { name: "Conversation" });
  await act(async () => {});
  return conversation.querySelector<HTMLElement>("[data-item] [data-quote-body]")!;
}
const links = (body: HTMLElement) =>
  within(body)
    .queryAllByRole("button")
    .map((link) => `${link.textContent}: ${link.title}`);

test("the files that an answer names open at their line, and other names stay words", async () => {
  const body = await read(answer);
  expect(links(body)).toEqual([
    "src/pay/retry.ts:3: Open src/pay/retry.ts:3",
    "retry.ts:2: Open src/pay/retry.ts:2",
    "the guide: Open docs/guide.md",
    "Makefile: Open Makefile",
  ]);
  expect(body.querySelectorAll("button .lucide-file-code")).toHaveLength(2);
  expect(body.querySelectorAll("button .lucide-file-text")).toHaveLength(2);
  expect(body.querySelector("a .lucide-globe")).not.toBeNull();
  expect(within(body).getByRole("link").textContent).toBe("https://example.com/a.ts");
  await click(within(body).getByRole("button", { name: "src/pay/retry.ts:3" }));
  const marked = () => viewer("src/pay/retry.ts").querySelector('[aria-current="location"]');
  expect(marked()?.textContent).toContain("three");
  await click(within(body).getByRole("button", { name: "retry.ts:2" }));
  expect(marked()?.textContent).toContain("two");
});

test("an answer that is still written has no such links", async () => {
  const body = await read(answer, {}, true);
  expect(links(body)).toEqual([]);
  expect(body.textContent).toContain("the guide");
});

test("a server that cannot find files leaves plain words", async () => {
  const body = await read(answer, { locate: async () => failed("Too old", "unknown_method") });
  expect(links(body)).toEqual([]);
  expect(body.textContent).toContain("I changed src/pay/retry.ts:3 and retry.ts:2, not");
});

test("a link to a line in Markdown keeps its place and offers the formula preview", async () => {
  const body = await read("See docs/guide.md:2");
  await click(within(body).getByRole("button", { name: "docs/guide.md:2" }));
  const view = viewer("docs/guide.md");
  expect(view.querySelector('[aria-current="location"]')?.textContent).toBe("$x^2$");
  await click(within(view).getByRole("button", { name: "Preview" }));
  await waitFor(() => expect(view.querySelector(".katex")).toBeTruthy());
});
