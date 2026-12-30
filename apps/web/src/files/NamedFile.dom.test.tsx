import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { readSavedSetting } from "../saved-settings";
import { failed, ok } from "../sessions";
import { createMockSource, renderApp } from "../test/app";
import {
  click,
  deferred,
  enter,
  field,
  item,
  page,
  setup,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import { openSession, showTool } from "../test/git";
import { connectedState } from "../test/server";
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
  await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  await click(within(body).getByRole("button", { name: "retry.ts:2" }));
  expect(marked()?.textContent).toContain("two");
});

test("an answer that is still written has no such links", async () => {
  const body = await read(answer, {}, true);
  expect(links(body)).toEqual([]);
  expect(body.textContent).toContain("the guide");
});

test("a server that cannot find files leaves plain words", async () => {
  const body = await read(answer + " See [payments](src/pay/).", {
    locate: async () => failed("Too old", "unknown_method"),
  });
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
  await click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  await click(short()[0]!);
  expect(viewer(pay)).toBeTruthy();
});

const linkTo = (name: string | RegExp) =>
  within(screen.getByRole("region", { name: "Conversation" })).findByRole("button", { name });

test("a new connection without lookup support cannot reuse earlier file or folder links", async () => {
  const { source, files } = setup(folder);
  const connection = vi.spyOn(source, "getConnection");
  source.subscribeConnection = source.subscribe;
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See retry.ts and [payments](src/pay/).")));
  await linkTo("retry.ts");
  await linkTo("payments");
  files.locate.mockResolvedValue(failed("Too old", "unknown_method"));
  connection.mockReturnValue({
    source: "server",
    state: connectedState(1),
    machine: "local",
    live: true,
    tooOld: false,
  });
  await act(async () => source.put({ sessions: [session("s1")] }));
  const conversation = screen.getByRole("region", { name: "Conversation" });
  expect(conversation.textContent).toContain("See retry.ts and payments.");
  expect(within(conversation).queryByRole("button", { name: /^(retry\.ts|payments)$/ })).toBeNull();
  expect(files.list).toHaveBeenCalledTimes(1);
});

test("Enter opens a file over Changes, keeps focus inside and Escape returns to the link", async () => {
  const { source, files, user } = setup(folder);
  await openSession("s1");
  await showTool("changes");
  await act(async () => source.write("s1", agentItem(1, "Read retry.ts:2.")));
  const link = await linkTo("retry.ts:2");
  const panel = screen.getByRole("tabpanel");
  const conversation = screen.getByRole("region", { name: "Conversation" });
  link.focus();
  await user.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: /retry\.ts/ });
  expect(dialog.textContent).toContain("/code/p1");
  expect(dialog.textContent).toContain("src/pay/retry.ts");
  expect(within(dialog).queryByRole("tree")).toBeNull();
  expect(files.list).not.toHaveBeenCalled();
  expect(panel.isConnected).toBe(true);
  expect(conversation.isConnected).toBe(true);
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  for (const shift of [true, false]) {
    for (let i = 0; i < 6; i++) {
      await user.tab({ shift });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  }
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("tabpanel")).toBe(panel);
  expect(screen.getByRole("region", { name: "Conversation" })).toBe(conversation);
});

test("Space and Close leave the Files search, reading position and selection alone", async () => {
  const { source, user, files } = await start({
    ...folder,
    "other.txt": { text: "hello\n".repeat(200) },
  });
  await click(item(/^other\.txt/));
  type("hello");
  await enter();
  const results = await screen.findByRole("list", { name: "Search results" });
  const open = viewer("other.txt");
  const lines = open.querySelector<HTMLElement>("[data-file-lines]")!;
  fireEvent.scroll(lines, { target: { scrollTop: 600, scrollLeft: 8 } });
  await act(async () => source.write("s1", agentItem(1, "Read retry.ts:3.")));
  const link = await linkTo("retry.ts:3");
  link.focus();
  await user.keyboard(" ");
  const dialog = await screen.findByRole("dialog", { name: /retry\.ts/ });
  expect(open.isConnected).toBe(true);
  expect(dialog.querySelector('[aria-current="location"]')?.textContent).toContain("three");
  await user.click(within(dialog).getByRole("button", { name: "Copy contents" }));
  expect(await navigator.clipboard.readText()).toBe("one\ntwo\nthree\n");
  await user.click(within(dialog).getByRole("button", { name: "Copy path" }));
  expect(await navigator.clipboard.readText()).toBe("src/pay/retry.ts");
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect(field().value).toBe("hello");
  expect(screen.getByRole("list", { name: "Search results" })).toBe(results);
  expect(viewer("other.txt")).toBe(open);
  expect([lines.scrollTop, lines.scrollLeft]).toEqual([600, 8]);
  expect(files.read.mock.calls.map(([, path]) => path)).toEqual(["other.txt", "src/pay/retry.ts"]);
});

test("Open in Files reveals the file at the linked line and keeps the next link in a dialog", async () => {
  const { source, user } = setup(folder);
  await openSession("s1");
  await showTool("changes");
  await act(async () => source.write("s1", agentItem(1, "See retry.ts:2 and guide.md.")));
  const link = await linkTo("retry.ts:2");
  fireEvent.click(link, { ctrlKey: true, metaKey: true });
  const dialog = await screen.findByRole("dialog", { name: /retry\.ts/ });
  await user.click(within(dialog).getByRole("button", { name: "Open in Files" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(item(/^retry\.ts/).getAttribute("aria-selected")).toBe("true");
  const destination = viewer("src/pay/retry.ts");
  await waitFor(() => expect(document.activeElement).toBe(destination));
  expect(destination.querySelector('[aria-current="location"]')?.textContent).toContain("two");
  expect(readSavedSetting("reader.fileLinks")).toBe("dialog");
  await user.click(await linkTo("guide.md"));
  expect(await screen.findByRole("dialog", { name: /guide\.md/ })).toBeTruthy();
});

test("two links named alike show distinct parents and an ambiguous name stays plain", async () => {
  const { source, user } = setup({
    "src/pay/lib/index.ts": { text: "pay" },
    "src/orders/lib/index.ts": { text: "first\norders" },
  });
  await openSession("s1");
  await act(async () =>
    source.write(
      "s1",
      agentItem(
        1,
        "[index.ts](src/pay/lib/index.ts) and [index.ts](src/orders/lib/index.ts#L2), or index.ts.",
      ),
    ),
  );
  const pay = await linkTo(/index\.ts.*pay\/lib/);
  const orders = await linkTo(/index\.ts:2.*orders\/lib/);
  expect(pay.title).toBe("Open src/pay/lib/index.ts");
  expect(orders.title).toBe("Open src/orders/lib/index.ts:2");
  expect(screen.queryByRole("button", { name: "index.ts" })).toBeNull();
  await user.click(orders);
  expect(
    viewer("src/orders/lib/index.ts").querySelector('[aria-current="location"]')?.textContent,
  ).toBe("orders");
});

test("a missing file keeps its folder and path, and retry reads it again", async () => {
  const { source, files, user } = setup(folder);
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "Read retry.ts:2.")));
  const link = await linkTo("retry.ts:2");
  files.read.mockResolvedValueOnce(failed("Gone", "not_found"));
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name: /retry\.ts/ });
  expect(dialog.textContent).toContain("/code/p1");
  expect(dialog.textContent).toContain("src/pay/retry.ts");
  expect(dialog.textContent).toContain("This file no longer exists");
  expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
  files.read.mockResolvedValueOnce(ok(page("one\nback")));
  await user.click(within(dialog).getByRole("button", { name: "Try again" }));
  expect(dialog.querySelector('[aria-current="location"]')?.textContent).toBe("back");
});

test("a binary without a preview still has its name, path and a way back", async () => {
  const { source, user } = setup({ "bin/data.dat": { hidden: "binary", size: 21 } });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See data.dat.")));
  await user.click(await linkTo("data.dat"));
  const dialog = await screen.findByRole("dialog", { name: /data\.dat/ });
  expect(dialog.textContent).toMatch(/binary.*preview/i);
  expect(dialog.textContent).toContain("bin/data.dat");
  expect(within(dialog).getByRole("button", { name: "Copy path" })).toBeTruthy();
  await user.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each([
  ["chart.png", "png"],
  ["photo.jpeg", "jpeg"],
  ["map.svg", "svg+xml"],
])("an uncached %s is visible to the dialog's picture reader", async (name, format) => {
  const { source, user } = setup({
    [name]: format === "svg+xml" ? { text: "<svg/>" } : { hidden: "binary", size: 12 },
  });
  const url = "data:image/" + format + ";base64," + btoa("image");
  vi.spyOn(source, "readPicture").mockResolvedValue(ok(url));
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, `See [picture](${name}).`)));
  const link = await linkTo("picture");
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly observe;
      constructor(
        notify: (entries: { isIntersecting: boolean }[]) => void,
        { root }: IntersectionObserverInit = {},
      ) {
        this.observe = (target: Element) =>
          notify([{ isIntersecting: (root ?? document).contains(target) }]);
      }
      disconnect() {}
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name });
  const open = await within(dialog).findByRole("button", { name: "Open picture, " + name });
  expect(open.querySelector("img")?.src).toBe(url);
});

test("Tab reaches a long HTML preview for keyboard scrolling and Escape returns to the link", async () => {
  const { source, user } = setup({ "report.html": { text: "<p>Sales</p>".repeat(200) } });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "Read report.html.")));
  const link = await linkTo("report.html");
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name: "report.html" });
  const page = await within(dialog).findByRole("region", { name: "Page report.html" });
  const copy = within(dialog).getByRole("button", { name: "Copy contents" });
  act(() => copy.focus());
  await user.tab();
  expect(document.activeElement).toBe(page);
  expect(page.classList.contains("overflow-auto")).toBe(true);
  const frame = page.querySelector("iframe")!;
  const measure = page.querySelector<HTMLIFrameElement>("iframe[inert]")!;
  expect(measure.tabIndex).toBe(-1);
  expect(measure.getAttribute("aria-hidden")).toBe("true");
  expect(measure.getAttribute("sandbox")).toBe("allow-same-origin");
  const inner = new DOMParser().parseFromString(frame.srcdoc, "text/html").querySelector("iframe")!;
  expect(measure.srcdoc).toBe(inner.srcdoc);
  const root = measure.contentDocument!.documentElement;
  let resize!: () => void;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly observe;
      constructor(notify: () => void) {
        this.observe = (target: Element) => {
          if (target === root) resize = notify;
        };
      }
      disconnect() {}
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  let height = 4800;
  Object.defineProperties(root, {
    scrollHeight: { get: () => Math.max(height, 600) },
    clientHeight: { value: 600 },
    offsetHeight: { get: () => height },
  });
  fireEvent.load(measure);
  expect(frame.style.minHeight).toBe("4800px");
  for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp", " "]) {
    expect(fireEvent.keyDown(page, { key })).toBe(true);
  }
  height = 400;
  act(() => resize());
  expect(frame.style.minHeight).toBe("400px");
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(copy);
  await user.tab();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(link));
});

test("Escape still closes the dialog after a click inside the sandboxed HTML preview", async () => {
  const { source, user } = setup({ "report.html": { text: "<h1>Sales</h1>" } });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "Read report.html.")));
  const link = await linkTo("report.html");
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name: "report.html" });
  const page = within(dialog).getByRole("region", { name: "Page report.html" });
  const frame = page.querySelector("iframe")!;
  expect(frame.getAttribute("sandbox")).toBe("");
  act(() => {
    frame.focus();
    fireEvent.blur(window);
  });
  await waitFor(() => expect(document.activeElement).toBe(page));
  expect(frame.tabIndex).toBe(-1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(link));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a link to a folder goes straight to its tree without a file read", async () => {
  const { source, user, files } = setup(folder);
  await openSession("s1");
  await act(async () =>
    source.write("s1", agentItem(1, "See [payments](src/pay/) and [missing](absent/).")),
  );
  await user.click(await linkTo("payments"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(item("pay, folder").getAttribute("aria-expanded")).toBe("true");
  expect(item(/^retry\.ts/)).toBeTruthy();
  expect(files.read).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "missing" })).toBeNull();
});

test("a deep folder link waits for its row before moving focus from the tree", async () => {
  const data = { ...folder, "src/pay/archive/invoice.txt": { text: "Paid" } };
  const mock = createMockFilesSource(data);
  const parent = deferred<void>();
  const { source, user } = setup(data, {
    async list(session, path) {
      if (path === "src/pay") await parent.promise;
      return mock.list(session, path);
    },
  });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See [archive](src/pay/archive/).")));
  await user.click(await linkTo("archive"));
  expect(item("docs, folder")).toBeTruthy();
  expect(document.activeElement).toBe(tree());
  await act(async () => parent.resolve());
  expect(document.activeElement).toBe(item("archive, folder"));
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(item(/^invoice\.txt/));
});

test("an exact folder path works inside the session and never probes outside it", async () => {
  const { source, user, files } = setup(folder);
  await openSession("s1");
  await act(async () =>
    source.write(
      "s1",
      agentItem(
        1,
        "See src/pay, [payments](src/pay/) and [docs](/code/p1/docs/), [outside](/elsewhere/docs/), [parent](../docs/) or [metadata](.git/).",
      ),
    ),
  );
  await linkTo("docs");
  await linkTo("payments");
  const pay = await linkTo("src/pay");
  expect(files.list).toHaveBeenCalledTimes(2);
  expect(new Set(files.list.mock.calls.map(([, path]) => path))).toEqual(
    new Set(["docs", "src/pay"]),
  );
  await user.click(pay);
  expect(item("pay, folder").getAttribute("aria-expanded")).toBe("true");
  expect(files.read).not.toHaveBeenCalled();
});

test("the same session on a different worktree shows its new folder", async () => {
  const { source, user } = setup(folder);
  const details = source.worktreeDetails;
  source.worktreeDetails = async (id) => {
    const result = await details(id);
    return result.ok
      ? ok({ ...result.value, sessionFolder: "/work/" + result.value.branch })
      : result;
  };
  const changeBranch = (branch: string) =>
    act(async () =>
      source.put({
        sessions: [session("s1", { worktree: { branch, state: "ready" } })],
      }),
    );
  await changeBranch("blue");
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See retry.ts.")));
  await user.click(await linkTo("retry.ts"));
  expect(screen.getByRole("dialog").textContent).toContain("/work/blue");
  await changeBranch("green");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(await linkTo("retry.ts"));
  expect(screen.getByRole("dialog").textContent).toContain("/work/green");
});

test("the dialog's Raw choice does not change a Markdown preview in Files", async () => {
  const { source, user } = await start({ ...folder, "open.md": { text: "# Open" } });
  await click(item(/^open\.md/));
  const heading = within(viewer("open.md")).getByRole("heading");
  await act(async () => source.write("s1", agentItem(1, "Read guide.md.")));
  await user.click(await linkTo("guide.md"));
  const dialog = await screen.findByRole("dialog", { name: /guide\.md/ });
  await user.click(within(dialog).getByRole("button", { name: "Raw" }));
  expect(dialog.querySelector("[data-file-lines]")).toBeTruthy();
  expect(heading.isConnected).toBe(true);
  await user.keyboard("{Escape}");
  expect(within(viewer("open.md")).getByRole("heading")).toBe(heading);
  expect(readSavedSetting("files.markdown")).toBe(false);
});
