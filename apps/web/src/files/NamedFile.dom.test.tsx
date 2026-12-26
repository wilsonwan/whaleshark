import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { failed, ok } from "../sessions";
import { createMockSource, renderApp } from "../test/app";
import { click, setup, viewer } from "../test/files";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { createMockFilesSource } from "./mock-source";
import type { FilesSource } from "./source";

const folder = {
  "src/pay/retry.ts": { text: "one\ntwo\nthree\n" },
  "docs/guide.md": { text: "Guide\n" },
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

test("a short name opens the file named in its own answer", async () => {
  const pay = "src/pay/index.ts";
  const orders = "src/orders/index.ts";
  const { source } = setup(
    { [pay]: { text: "pay" }, [orders]: { text: "orders" } },
    {
      async locate(_session, names) {
        const full = names.filter((name) => name === pay || name === orders);
        return ok(
          names.map((name) => (name === "index.ts" ? (full.length === 1 ? full[0]! : null) : name)),
        );
      },
    },
  );
  await openSession("s1");
  const conversation = within(screen.getByRole("region", { name: "Conversation" }));
  const short = () => conversation.getAllByRole("button", { name: "index.ts" });
  await act(async () => {
    source.write("s1", agentItem(1, `See ${pay} and index.ts.`));
  });
  expect((await conversation.findByRole("button", { name: "index.ts" })).title).toBe(`Open ${pay}`);
  await act(async () => {
    source.write("s1", userItem(2));
    source.write("s1", agentItem(3, `See ${orders} and index.ts.`));
  });
  await conversation.findByRole("button", { name: orders });
  expect(short().map((link) => link.title)).toEqual([`Open ${pay}`, `Open ${orders}`]);
  await click(short()[1]!);
  expect(viewer(orders)).toBeTruthy();
  await click(short()[0]!);
  expect(viewer(pay)).toBeTruthy();
});
