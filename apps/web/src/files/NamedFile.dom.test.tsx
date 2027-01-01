import { createAgentSource } from "../test/agents";
import { startupDesktop } from "../desktop";
import { linkedFileReadFeature, fileViewsFeature, mediaFeature } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import type { MachineState } from "../desktop";
import { readSavedSetting } from "../saved-settings";
import { failed, ok } from "../sessions";
import { createMockGitSource, createMockSource, renderApp } from "../test/app";
import {
  click,
  deferred,
  enter,
  field,
  item,
  page,
  setup,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";
import { openSession, repositoryOf, showTool } from "../test/git";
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

test("file links keep the spacing around opening punctuation", async () => {
  const body = await read("See (src/pay/retry.ts) and “[the guide](docs/guide.md)”.");
  expect(links(body)).toHaveLength(2);
  expect(body.textContent).toContain("See (src/pay/retry.ts) and “the guide”.");
});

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

test("a dropped link can still name a session file but cannot open an outside file", async () => {
  const path = "src/pay/retry.ts";
  const absolute = "/code/p1/" + path;
  const locate = vi.fn<FilesSource["locate"]>(async (_, names) =>
    ok(names.map((name) => (name === path || name === absolute ? path : null))),
  );
  const body = await read(
    [
      "[src/pay/retry.ts](vscode://file/code/p1/src/pay/retry.ts:2)",
      "[src/pay/retry.ts:2](#L2)",
      "[`src/pay/retry.ts`](sandbox:/src/pay/retry.ts)",
      "[src/pay/retry.ts]()",
      "[**/code/p1/src/pay/retry.ts** and /reports/a.md](#x)",
    ].join(" "),
    { locate },
  );
  expect(links(body)).toEqual([
    `${path}: Open ${path}`,
    `${path}:2: Open ${path}:2`,
    `${path}: Open ${path}`,
    `${path}: Open ${path}`,
    `${absolute}: Open ${path}`,
  ]);
  expect(locate.mock.calls.flatMap(([, names]) => names)).toEqual([path, absolute]);
  await click(within(body).getByRole("button", { name: path + ":2" }));
  expect(viewer(path).querySelector('[aria-current="location"]')?.textContent).toContain("two");
});

test("image text can open a session file when the image cannot be shown", async () => {
  const names = ["chart.png", "out/chart.png", "src/app.ts", "docs/plan.pdf"];
  const locate = vi.fn<FilesSource["locate"]>(async (_, wanted) =>
    ok(wanted.map((name) => (names.includes(name) ? name : null))),
  );
  const body = await read(
    [
      "![chart.png](sandbox:/mnt/data/chart.png)",
      "![chart.png](attachment:chart.png)",
      "![out/chart.png]()",
      "![src/app.ts](#x)",
      "![docs/plan.pdf](docs/plan.pdf)",
      "![/reports/chart.png](#x)",
    ].join(" "),
    { locate },
  );
  expect(links(body)).toEqual(["chart.png", ...names].map((name) => `${name}: Open ${name}`));
  expect(locate.mock.calls.flatMap(([, wanted]) => wanted)).toEqual(names);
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

const fileFeatures = [fileViewsFeature, mediaFeature];

async function onServer(data: Parameters<typeof setup>[0], text: string) {
  const { source, files, user } = setup(data);
  vi.spyOn(source, "openMedia").mockImplementation(async (_, name) =>
    ok({ url: "blob:" + name, save: async () => true, close() {} }),
  );
  const connection = vi.spyOn(source, "getConnection");
  source.subscribeConnection = source.subscribe;
  const become = async (state: MachineState, live: boolean, lastFeatures?: string[]) => {
    connection.mockReturnValue({
      source: "server",
      state,
      machine: "local",
      live,
      tooOld: false,
      lastFeatures,
    });
    await act(async () => source.put({ sessions: [session("s1")] }));
  };
  const connect = (number: number) => become(connectedState(number, undefined, fileFeatures), true);
  await connect(1);
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, text)));
  return {
    files,
    user,
    become,
    connect,
    wait: (number: number) => become(connectedState(number, undefined, fileFeatures), false),
    drop: () =>
      become(
        {
          state: "unavailable",
          message: "Gone",
          connectedBefore: true,
          socket: "",
          machine: "local",
        },
        false,
        fileFeatures,
      ),
  };
}

test("an open file keeps its place and the focus while the connection drops and returns", async () => {
  const { files, user, drop, wait, connect } = await onServer(
    { "long.ts": { text: "line\n".repeat(400) }, "guide.md": { text: "# Guide" } },
    "Read long.ts and guide.md.",
  );
  for (const [name, find] of [
    ["long.ts", "[data-file-lines]"],
    ["guide.md", "[data-reading-area]"],
  ] as const) {
    const link = await linkTo(name);
    await user.click(link);
    const dialog = await screen.findByRole("dialog", { name });
    const area = dialog.querySelector<HTMLElement>(find)!;
    await waitFor(() => expect(document.activeElement).toBe(area));
    expect(within(dialog).getByRole("region", { name: `Contents of ${name}` })).toBe(area);
    fireEvent.scroll(area, { target: { scrollTop: 900 } });
    const asked = files.locate.mock.calls.length;
    const number = name === "long.ts" ? 2 : 3;
    for (const next of [drop, () => wait(number), () => connect(number)]) {
      await next();
      expect(screen.getByRole("dialog", { name })).toBe(dialog);
      expect(dialog.querySelector(find)).toBe(area);
      expect(area.scrollTop).toBe(900);
      expect(document.activeElement).toBe(area);
    }
    expect(files.locate.mock.calls.length).toBeGreaterThan(asked);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(link));
  }
});

test("links and an inline player stay until a new connection answers without their file", async () => {
  const { files, drop, wait, connect } = await onServer(
    { ...folder, "lake.webm": { hidden: "binary", size: 5 } },
    "See retry.ts, [payments](src/pay/) and [the clip](lake.webm).",
  );
  const link = await linkTo("retry.ts");
  const payments = await linkTo("payments");
  const clip = await linkTo("the clip");
  const player = () => screen.queryByLabelText("lake.webm");
  await waitFor(() => expect(player()).not.toBeNull());
  await drop();
  for (const words of [link, payments, clip]) expect(words.isConnected).toBe(true);
  await connect(1);
  await waitFor(() => expect(player()).not.toBeNull());
  const playing = player();
  await wait(1);
  expect(player()).toBe(playing);
  for (const words of [link, payments, clip]) expect(words.isConnected).toBe(true);
  files.locate.mockImplementation(async (_session, names) =>
    ok(names.map((name) => (name === "lake.webm" ? name : null))),
  );
  files.list.mockResolvedValue(failed("Gone", "not_found"));
  await connect(2);
  await waitFor(() => expect(link.isConnected).toBe(false));
  await waitFor(() => expect(payments.isConnected).toBe(false));
  expect(clip.isConnected).toBe(true);
  await waitFor(() => expect(player()).not.toBeNull());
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
  fireEvent.contextMenu(open);
  await user.click(await screen.findByRole("menuitem", { name: "Open in Files" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const pane = viewer(name);
  pane.focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await user.click(await screen.findByRole("menuitem", { name: "Copy full path" }));
  expect(await navigator.clipboard.readText()).toBe("/code/p1/" + name);
});

test("an HTML preview takes the keyboard and has a way out on both sides", async () => {
  const { source, user } = setup({
    "report.html": { text: '<section style="height:100vh">Sales</section>'.repeat(2) },
  });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "Read report.html.")));
  const link = await linkTo("report.html");
  await user.click(link);
  const dialog = await screen.findByRole("dialog", { name: "report.html" });
  const page = await within(dialog).findByRole("region", { name: "Page report.html" });
  const frames = page.querySelectorAll("iframe");
  expect(frames).toHaveLength(1);
  const frame = frames[0]!;
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.tabIndex).toBe(0);
  expect(frame.style.minHeight).toBe("");
  const before = within(dialog).getByRole("button", { name: "Close" });
  const after = within(page).getByRole("button", { name: "Close file" });
  expect(before.compareDocumentPosition(frame)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(frame.compareDocumentPosition(after)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  act(() => frame.focus());
  await act(async () => new Promise(requestAnimationFrame));
  expect(document.activeElement).toBe(frame);
  act(() => after.focus());
  await user.keyboard("{Enter}");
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

test("a worktree that only changes its state leaves the open file alone", async () => {
  const { source, user } = setup(folder);
  const change = (state: "ready" | "missing") =>
    act(async () =>
      source.put({ sessions: [session("s1", { worktree: { branch: "blue", state } })] }),
    );
  await change("ready");
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See retry.ts.")));
  await user.click(await linkTo("retry.ts"));
  const dialog = screen.getByRole("dialog");
  const details = vi.spyOn(source, "worktreeDetails").mockResolvedValue(failed("Gone"));
  await change("missing");
  expect(details).toHaveBeenCalled();
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.textContent).not.toContain("Session folder unavailable");
});

test.each(["commit/aaaaaaa", "commit/1111111", "pull/15"])(
  "a Markdown file opened from an answer leaves %s to the browser",
  async (path) => {
    const href = "https://github.com/sample/whaleshark/" + path + "?view=1#details";
    const git = createMockGitSource({ repositories: { s1: repositoryOf() } });
    const { source, user } = setup({ "CHANGELOG.md": { text: `[Change](${href})` } }, {}, git);
    await openSession("s1");
    await act(async () => source.write("s1", agentItem(1, "See [changes](CHANGELOG.md).")));
    await user.click(await linkTo("changes"));
    const dialog = await screen.findByRole("dialog", { name: "CHANGELOG.md" });
    const link = await within(dialog).findByRole("link", { name: "Change" });
    const lookup = vi.spyOn(git, "getPullRequest");
    expect(fireEvent.click(link)).toBe(true);
    expect(link.getAttribute("href")).toBe(href);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(lookup).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBe(dialog);
  },
);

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

test("the file menu copies the resolved path without a line and uses the worktree folder", async () => {
  const { source, user } = setup(folder);
  const details = source.worktreeDetails;
  source.worktreeDetails = async (id) => {
    const result = await details(id);
    return result.ok ? ok({ ...result.value, sessionFolder: "/trees/red/app" }) : result;
  };
  await act(async () =>
    source.put({ sessions: [session("s1", { worktree: { branch: "red", state: "ready" } })] }),
  );
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See retry.ts:2.")));
  const link = await screen.findByTitle("Open src/pay/retry.ts:2");
  link.focus();
  await user.keyboard("{Shift>}{F10}{/Shift}");
  await screen.findByRole("menu");
  expect(screen.queryByText("Copy file")).toBeNull();
  expect(screen.queryByText("Open in editor")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(link));
  fireEvent.contextMenu(link, { clientX: 30, clientY: 50 });
  await user.click(await screen.findByRole("menuitem", { name: "Copy path" }));
  expect(await navigator.clipboard.readText()).toBe("src/pay/retry.ts");
  fireEvent.contextMenu(link);
  await user.click(await screen.findByRole("menuitem", { name: "Copy full path" }));
  expect(await navigator.clipboard.readText()).toBe("/trees/red/app/src/pay/retry.ts");
  await user.click(link);
  expect(
    viewer("src/pay/retry.ts").querySelector('[aria-current="location"]')?.textContent,
  ).toContain("two");
});

test("only a verified working file can be revealed or opened in an editor", async () => {
  const source = createAgentSource({
    features: ["media"],
    sessions: [session("s1")],
    timelines: { s1: [agentItem(1, "See retry.ts:2.")] },
  });
  const { user } = renderApp({ source, files: createMockFilesSource(folder) });
  const fileAction = vi.fn(async () => "done");
  const previous = startupDesktop.fileAction;
  startupDesktop.fileAction = fileAction;
  onTestFinished(() => {
    startupDesktop.fileAction = previous;
  });
  await openSession("s1");
  const link = await screen.findByTitle("Open src/pay/retry.ts:2");
  fireEvent.contextMenu(link);
  const editor = await screen.findByText("Open in editor");
  expect(screen.getByText("Show in folder")).toBeTruthy();
  await user.click(editor);
  expect(fileAction).toHaveBeenCalledWith(
    "editor",
    expect.any(String),
    { name: "retry.ts", source: { session: "s1", path: "src/pay/retry.ts" } },
    "local",
    1,
    expect.any(Function),
  );
  fileAction.mockResolvedValueOnce("missing");
  fireEvent.contextMenu(link);
  await screen.findByText("Save as…");
  expect(screen.queryByText("Open in editor")).toBeNull();
});

const outsideLabel = "Read only · Outside the session folder";

test("outside files have no working folder actions on the link or in either reader", async () => {
  const path = "/reports/summary.md";
  const body = await read(path, { read: async () => ok(page("Report")) });
  const link = within(body).getByRole("button", { name: path });
  expect(fireEvent.contextMenu(link)).toBe(true);
  await click(link);
  expect(within(viewer(path)).queryByRole("button", { name: "File actions" })).toBeNull();
  await click(screen.getByRole("button", { name: "Open in Files" }));
  expect(within(viewer(path)).queryByRole("button", { name: "File actions" })).toBeNull();
  expect(fireEvent.contextMenu(viewer(path))).toBe(true);
});

test("outside destinations are read on activation with their answer and line, also after transfer", async () => {
  const first = "/reports/a/summary.md";
  const second = "/reports/b/summary.md";
  const request = vi.fn<FilesSource["read"]>(async () => ok(page("one\ntwo\nthree")));
  const locate = vi.fn<FilesSource["locate"]>();
  const body = await read("[summary.md](" + first + "#L2) and [summary.md](" + second + ":3)", {
    read: request,
    locate,
  });
  expect(request).not.toHaveBeenCalled();
  expect(locate).not.toHaveBeenCalled();
  const link = within(body).getByRole("button", { name: /summary.md.*reports\/a/ });
  expect(within(body).getByRole("button", { name: /summary.md.*reports\/b/ })).toBeTruthy();
  await click(link);
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(outsideLabel)).toBeTruthy();
  expect(dialog.querySelector("strong")?.textContent).toBe(first);
  expect(request).toHaveBeenCalledWith("s1", first, 0, undefined, "i2");
  expect(viewer(first).querySelector('[aria-current="location"]')?.textContent).toContain("two");
  await click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(link));
  await click(link);
  await click(screen.getByRole("button", { name: "Open in Files" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(outsideLabel)).toBeTruthy();
  expect(document.querySelector("[data-files-tree], [data-files-search]")).toBeNull();
  expect(viewer(first).querySelector('[aria-current="location"]')?.textContent).toContain("two");
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith("s1", first, 0, undefined, "i2");
});

test("an unavailable linked report keeps its path and retries without loading neighbours", async () => {
  const path = "/reports/my page.html";
  const request = vi
    .fn<FilesSource["read"]>()
    .mockResolvedValueOnce(failed("Gone", "not_found"))
    .mockResolvedValue(ok(page('<img src="near.png"><script>run()</script><p>Review</p>')));
  const body = await read("[Review](/reports/my%20page.html)", { read: request });
  await click(within(body).getByRole("button", { name: /Review/ }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("strong")?.textContent).toBe(path);
  expect(within(dialog).getByText(outsideLabel)).toBeTruthy();
  await click(within(dialog).getByRole("button", { name: "Try again" }));
  const frame = dialog.querySelector("iframe")!;
  expect(frame.srcdoc).toContain("Review");
  expect(frame.srcdoc).toContain("img-src data:;");
  expect(frame.getAttribute("sandbox")).toBe("");
  expect(frame.srcdoc).not.toContain("run()");
  expect(request.mock.calls).toEqual(
    Array.from({ length: 2 }, () => ["s1", path, 0, undefined, "i2"]),
  );
});

test("outside plain and inline code names become links only on supporting connections", async () => {
  const text = "Read /reports/a.txt:2 and `/reports/b.txt#L3`";
  const { files, become, connect } = await onServer({}, text);
  const conversation = screen.getByRole("region", { name: "Conversation" });
  await waitFor(() => expect(conversation.textContent).toContain("/reports/a.txt:2"));
  expect(within(conversation).queryByRole("button", { name: /reports/ })).toBeNull();
  await become(connectedState(2, undefined, [linkedFileReadFeature]), true);
  expect(within(conversation).getAllByRole("button", { name: /reports/ })).toHaveLength(2);
  await connect(3);
  expect(within(conversation).queryByRole("button", { name: /reports/ })).toBeNull();
  expect(files.read).not.toHaveBeenCalled();
});

test("a linked PDF stays in the read-only reader with the binary explanation", async () => {
  const path = "/reports/notes.pdf";
  const body = await read(path, {
    read: async () => ok(page("", { content: { kind: "binary" }, size: 100 })),
  });
  await click(within(body).getByRole("button", { name: path }));
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByText(outsideLabel)).toBeTruthy();
  expect(within(dialog).getByText("This binary file has no preview.")).toBeTruthy();
  expect(dialog.querySelector("iframe, img, video, audio")).toBeNull();
});

test("linked pages never combine different versions and reload still carries the original item", async () => {
  const path = "/reports/run.txt";
  const request = vi
    .fn<FilesSource["read"]>()
    .mockResolvedValueOnce(ok(page("one\n", { next: 4, size: 8 })))
    .mockResolvedValueOnce(ok(page("two\n", { version: "next", start: 4, size: 8 })))
    .mockResolvedValueOnce(ok(page("new\n", { version: "next" })));
  const body = await read(path + ":2", { read: request });
  await click(within(body).getByRole("button", { name: path + ":2" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("This file changed on disk.");
  expect(dialog.textContent).not.toContain("two");
  await click(within(dialog).getByRole("button", { name: "Reload" }));
  expect(dialog.textContent).toContain("new");
  expect(request.mock.calls).toEqual(
    [0, 4, 0].map((offset) => ["s1", path, offset, undefined, "i2"]),
  );
});

test("closing tags in prose and inline code stay text beside a real outside path", async () => {
  const body = await read("Close the `</div>` tag. <details>x</details> See /reports/a.md");
  expect(links(body)).toEqual(["/reports/a.md: Open /reports/a.md"]);
});

test.each([false, true])(
  "search leaves the outside reader, switched tabs %s",
  async (switchTab) => {
    const path = "/reports/summary.txt";
    const body = await read(path, { read: async () => ok(page("Report")) });
    await click(within(body).getByRole("button", { name: path }));
    await click(screen.getByRole("button", { name: "Open in Files" }));
    expect(screen.getByText(outsideLabel)).toBeTruthy();
    if (switchTab) await showTool("git");
    else document.getSelection()!.selectAllChildren(viewer(path).querySelector("[data-line]")!);
    await shortcut("f");
    expect(screen.queryByText(outsideLabel)).toBeNull();
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe("");
  },
);
