import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { errorCode } from "@whaleshark/protocol";
import { failed, ok, type Outcome } from "../sessions";
import { openSession, showGitTab } from "../test/git";
import { connectedState } from "../test/server";
import { project, session } from "../test/sessions";
import { agentItem } from "../test/timeline";
import {
  click,
  deferred,
  enter,
  focusWindow,
  item,
  page,
  setup,
  shortcut,
  start,
  type,
  viewer,
} from "../test/files";
import { openFile } from "./context";
import type { FilesReadResult } from "./source";

const mebibyte = 1024 * 1024;
const limit = 8 * mebibyte;
const size = 44 * mebibyte;
const encoder = new TextEncoder();

const bar = () => screen.getByRole("group", { name: "Large file" });
const words = () => within(bar()).getByRole("status").textContent;
const press = (name: string) => click(within(bar()).getByRole("button", { name }));
const buttons = () =>
  within(bar())
    .queryAllByRole("button")
    .map((button) => button.textContent);
const line = (number: number) => document.querySelector(`[data-line="${number}"]`);
const box = () => document.querySelector<HTMLElement>("[data-file-lines]")!;
const scroll = (top: number) =>
  act(async () => {
    fireEvent.scroll(box(), { target: { scrollTop: top } });
  });
const key = (name: string, held: object = { ctrlKey: true }, target: Element = box()) =>
  act(async () => {
    fireEvent.keyDown(target, { key: name, ...held });
  });
const numbered = (from: number, to: number) => {
  let text = "";
  for (let number = from; number <= to; number++) text += `row ${number}\n`;
  return text;
};

/** The beginning of a log that says it is 44 MB. */
const beginning = page(numbered(1, 100), { next: limit, size });
type Reply = Outcome<FilesReadResult>;

test("a line link pages to the same marked source line in the dialog and in Files", async () => {
  const first = numbered(1, 60);
  const rest = numbered(61, 240);
  const bytes = first.length + rest.length;
  const { source, user, files } = setup(
    { "notes.md": { text: "" } },
    {
      read: async (_session, _path, offset) =>
        ok(
          offset === 0
            ? page(first, { next: first.length, size: bytes })
            : page(rest, { start: offset, size: bytes }),
        ),
    },
  );
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See notes.md:135.")));
  await user.click(await screen.findByRole("button", { name: "notes.md:135" }));
  const expectPosition = () => {
    const current = viewer("notes.md").querySelector('[aria-current="location"]');
    expect(current).toBe(line(135));
    expect(current?.textContent).toBe("row 135");
    const top = (135 - 1) * 20;
    expect(box().scrollTop).toBeGreaterThan(top - 400);
    expect(box().scrollTop).toBeLessThanOrEqual(top);
  };
  const dialog = await screen.findByRole("dialog", { name: /notes\.md/ });
  expectPosition();
  await scroll(200);
  await user.click(within(dialog).getByRole("button", { name: "Open in Files" }));
  await waitFor(() => expect(document.activeElement).toBe(viewer("notes.md")));
  expectPosition();
  expect(files.read.mock.calls.map(([, , offset]) => offset)).toEqual([
    0,
    first.length,
    0,
    first.length,
  ]);
});

test("closing a waiting dialog lets the next file open before the old read ends", async () => {
  const { source, user, files } = setup({
    "old.txt": { text: "" },
    "new.txt": { text: "current" },
  });
  const late = deferred<Reply>();
  files.read.mockReturnValueOnce(late.promise);
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "Read old.txt and new.txt.")));
  await user.click(await screen.findByRole("button", { name: "old.txt" }));
  const dialog = await screen.findByRole("dialog", { name: /old\.txt/ });
  expect(within(dialog).getByLabelText("Loading")).toBeTruthy();
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "new.txt" }));
  expect(viewer("new.txt").textContent).toContain("current");
  await act(async () => late.resolve(ok(page("stale", { next: 5, size: 8 }))));
  expect(viewer("new.txt").textContent).toContain("current");
  expect(screen.queryByText("stale")).toBeNull();
  expect(files.read).toHaveBeenCalledTimes(2);
});

test.each(["session", "computer", "worktree", "session folder"])(
  "changing the %s discards the dialog and its unfinished read",
  async (change) => {
    const { source, user, files } = setup({ "log.txt": { text: "new" } });
    const connection = vi.spyOn(source, "getConnection");
    source.subscribeConnection = source.subscribe;
    const late = deferred<Reply>();
    files.read.mockReturnValueOnce(late.promise);
    await openSession("s1");
    await act(async () => source.write("s1", agentItem(1, "See log.txt:2.")));
    await user.click(await screen.findByRole("button", { name: "log.txt:2" }));
    const dialog = screen.getByRole("dialog", { name: /log\.txt/ });
    expect(within(dialog).getByLabelText("Loading")).toBeTruthy();
    if (change === "session") {
      await openSession("s2");
    } else if (change === "session folder") {
      await act(async () => source.put({ projects: [project("p1", "p1", "/another/checkout")] }));
    } else {
      if (change === "computer") {
        connection.mockReturnValue({
          source: "server",
          state: connectedState(0, "0.0.0", [], "other"),
          machine: "other",
          live: true,
          tooOld: false,
        });
      }
      const worktree = change === "worktree" ? { branch: "topic", state: "ready" as const } : null;
      await act(async () => source.put({ sessions: [session("s1", { worktree }), session("s2")] }));
    }
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => late.resolve(ok(page("old\n", { next: 4, size: 8 }))));
    expect(files.read).toHaveBeenCalledTimes(1);
    expect(dialog.isConnected).toBe(false);
    if (change === "worktree" || change === "session folder") {
      await user.click(await screen.findByRole("button", { name: "log.txt:2" }));
      expect(screen.getByRole("dialog").textContent).toContain(
        change === "worktree" ? "/worktrees/s1" : "/another/checkout",
      );
      expect(viewer("log.txt").textContent).toContain("new");
      expect(files.locate).toHaveBeenCalledTimes(2);
    }
  },
);

test("the dialog explains a line beyond the end of the file without marking another line", async () => {
  const { source, user } = setup({ "short.txt": { text: "one\ntwo" } });
  await openSession("s1");
  await act(async () => source.write("s1", agentItem(1, "See short.txt:10.")));
  await user.click(await screen.findByRole("button", { name: "short.txt:10" }));
  const dialog = screen.getByRole("dialog", { name: /short\.txt/ });
  expect(dialog.textContent).toContain("This line is beyond what can be shown here.");
  expect(dialog.querySelector('[aria-current="location"]')).toBeNull();
});

test("loading the rest in the dialog leaves the pane's loaded lines and position intact", async () => {
  const { source, user } = await start(
    { "build.log": { text: "" } },
    {
      read: async (_session, _path, offset) =>
        ok(offset ? page("end", { start: limit, size }) : beginning),
    },
  );
  await click(item(/^build.log/));
  await press("Load all");
  await press("Last line");
  const pane = viewer("build.log");
  const position = box().scrollTop;
  expect(pane.querySelector('[data-line="101"]')?.textContent).toBe("end");
  await act(async () => source.write("s1", agentItem(1, "See build.log:101.")));
  await user.click(await screen.findByRole("button", { name: "build.log:101" }));
  const dialog = screen.getByRole("dialog");
  expect(dialog.textContent).toContain("Line 101 is not loaded yet.");
  await user.click(within(dialog).getByRole("button", { name: "Load all" }));
  expect(dialog.querySelector('[aria-current="location"]')?.textContent).toBe("end");
  await user.keyboard("{Escape}");
  expect(viewer("build.log")).toBe(pane);
  expect(words()).toBe("44 MB, 101 lines");
  expect(box().scrollTop).toBe(position);
  expect(line(101)?.textContent).toBe("end");
});

async function openLog(first: FilesReadResult = beginning) {
  const app = await start({ "build.log": { text: "" }, "other.txt": { text: "Other" } });
  app.files.read.mockResolvedValueOnce(ok(first));
  await click(item(/^build.log/));
  const offsets = () => app.files.read.mock.calls.slice(1).map((call) => call[2]);
  return { ...app, offsets };
}

/** Answers like a server that has these bytes, a page of whole lines at a time. */
function serve(bytes: Uint8Array) {
  return async (_session: string, _path: string, offset: number, known?: string) => {
    if (known) return ok(page("", { content: { kind: "unchanged" }, size: bytes.length }));
    let end = Math.min(bytes.length, offset + mebibyte);
    if (end < bytes.length) {
      const last = bytes.lastIndexOf(10, end - 1);
      if (last >= offset) end = last + 1;
      else while ((bytes[end]! & 0xc0) === 0x80) end--;
    }
    return ok(
      page(new TextDecoder("utf8", { ignoreBOM: true }).decode(bytes.subarray(offset, end)), {
        start: offset,
        next: end < bytes.length ? end : null,
        size: bytes.length,
      }),
    );
  };
}

test("a large file says its size at once, and nothing beyond its beginning is read before the press", async () => {
  const { offsets } = await openLog();
  expect(words()).toBe("Large file: 44 MB. Only the first 8 MB are shown.");
  expect(buttons()).toEqual(["Load all"]);
  await scroll(100 * 20);
  await key("End");
  expect(line(100)).toBeTruthy();
  await key("Home");
  expect(line(1)).toBeTruthy();
  expect(offsets()).toEqual([]);
  expect(screen.queryByText(/not shown/)).toBeNull();
  await click(item(/^other/));
  expect(screen.queryByRole("group", { name: "Large file" })).toBeNull();
});

test("loading shows how far it is, stops at once and goes on from there", async () => {
  const { files, offsets } = await openLog();
  const held = [deferred<Reply>(), deferred<Reply>(), deferred<Reply>()];
  for (const { promise } of held) files.read.mockReturnValueOnce(promise);
  const button = within(bar()).getByRole("button");
  button.focus();
  await click(button);
  expect(bar().textContent).toContain("Loading: 8 MB of 44 MB");
  const spoken = words();
  await act(async () =>
    held[0]!.resolve(ok(page(numbered(101, 200), { start: limit, next: 12 * mebibyte, size }))),
  );
  expect(bar().textContent).toContain("Loading: 12 MB of 44 MB");
  expect(words()).toBe(spoken);
  const progress = within(bar()).getByRole("progressbar", { name: "Loading the file" });
  expect(progress.getAttribute("aria-valuetext")).toBe("12 MB of 44 MB");
  expect(Math.round(Number(progress.getAttribute("aria-valuenow")))).toBe(27);
  expect(line(1)).toBeTruthy();
  await press("Stop");
  expect(words()).toBe("Stopped at 12 MB of 44 MB.");
  await act(async () =>
    held[1]!.resolve(ok(page("late", { start: 12 * mebibyte, next: 13 * mebibyte, size }))),
  );
  expect(words()).toBe("Stopped at 12 MB of 44 MB.");
  await press("Load the rest");
  await act(async () =>
    held[2]!.resolve(ok(page(numbered(201, 250), { start: 12 * mebibyte, size }))),
  );
  expect(offsets()).toEqual([limit, 12 * mebibyte, 12 * mebibyte]);
  expect(words()).toBe("44 MB, 250 lines");
  expect(document.activeElement).toBe(button);
  await press("Last line");
  expect(line(250)!.textContent).toBe("row 250");
  expect(buttons()).toEqual(["First line"]);
  await press("First line");
  expect(line(1)!.textContent).toBe("row 1");
  expect(buttons()).toEqual(["Last line"]);
  expect(files.read).toHaveBeenCalledTimes(4);
});

test.each([
  ["inside a character", "wh", "é", "ale"],
  ["between CR and LF", "whale\r", "\n", "shark"],
  ["inside a line", "wh", "a", "le"],
])("the text goes on exactly where it was cut %s", async (_place, before, across, after) => {
  const row = `${"x".repeat(63)}\n`;
  const lead = encoder.encode(before).length + (across === "é" ? 1 : 0);
  const rows = Math.floor((limit - lead) / 64);
  const text =
    row.repeat(rows - 1) +
    "y".repeat(limit - lead - (rows - 1) * 64 - 1) +
    "\n" +
    before +
    across +
    after +
    "\n" +
    row.repeat(20_000) +
    "the end";
  const bytes = encoder.encode(text);
  const { files } = await start({ "cut.txt": { text: "" } }, { read: serve(bytes) });
  await click(item(/^cut/));
  await key("End");
  await press("Load all");
  await waitFor(() => expect(words()).toContain("lines"));
  const cut = files.read.mock.calls.map((call) => call[2]).findLast((offset) => offset <= limit);
  expect(cut).toBe(limit - (across === "é" ? 1 : 0));
  const original = text.split("\n");
  expect(words()).toBe(
    `${Number((bytes.length / mebibyte).toFixed(1))} MB, ${original.length.toLocaleString("en-GB")} lines`,
  );
  await scroll((rows - 3) * 20);
  for (let number = rows - 3; number < rows + 8; number++)
    expect(line(number)!.textContent).toBe(original[number - 1]!.replace("\r", ""));
  await press("Last line");
  expect(line(original.length)!.textContent).toBe("the end");
});

test("Ctrl+End reads the missing pages of a small file first", async () => {
  const text = numbered(1, 250_000);
  const { files } = await start({ "small.txt": { text } });
  await click(item(/^small/));
  expect(files.read).toHaveBeenCalledTimes(1);
  await key("End", { ctrlKey: true }, viewer("small.txt"));
  await waitFor(() => expect(line(250_000)?.textContent).toBe("row 250000"));
  expect(files.read).toHaveBeenCalledTimes(3);
  expect(screen.queryByRole("group", { name: "Large file" })).toBeNull();
  await key("ArrowUp", { metaKey: true });
  expect(box().scrollTop).toBe(0);
  await key("ArrowDown", { metaKey: true });
  expect(line(250_000)).toBeTruthy();
  await key("Home");
  expect(line(1)).toBeTruthy();
  await key("End", { ctrlKey: true, shiftKey: true });
  await key("End", {});
  expect(line(1)).toBeTruthy();
});

test("Ctrl+End in a field for text stays in the field", async () => {
  await openLog();
  const field = document.createElement("textarea");
  viewer("build.log").append(field);
  await key("End", { ctrlKey: true }, field);
  expect(line(1)).toBeTruthy();
  field.remove();
});

test("each of 900,000 lines can be reached below the height that browsers allow", async () => {
  const { files } = await openLog(page(numbered(1, 500_000), { next: limit, size }));
  files.read.mockResolvedValueOnce(ok(page(numbered(500_001, 900_000), { start: limit, size })));
  await press("Load all");
  expect(words()).toBe("44 MB, 900,000 lines");
  const code = box().querySelector("code")!;
  expect(parseFloat(code.style.height)).toBe(8_000_000);
  const topLine = () => {
    const padding = parseFloat(code.style.paddingTop);
    const first = Number(code.firstElementChild!.getAttribute("data-line"));
    return first + (box().scrollTop - padding) / 20;
  };
  const view = 400;
  await scroll((8_000_000 - view) / 2);
  expect(Math.round(topLine())).toBe((900_000 * 20 - view) / 2 / 20 + 1);
  const middle = topLine();
  await scroll(box().scrollTop + 100);
  expect(topLine()).toBeCloseTo(middle + 5);
  await scroll(box().scrollTop - 360);
  expect(topLine()).toBeCloseTo(middle - 13);
  await scroll(2_000_000);
  expect(topLine() / 225_000).toBeCloseTo(1, 1);
  await scroll(8_000_000 - view);
  expect(line(900_000)!.textContent).toBe("row 900000");
  await scroll(0);
  expect(topLine()).toBe(1);
  await key("End");
  expect(line(900_000)).toBeTruthy();
  for (const from of [8_000_000 - view, 25_000]) {
    await scroll(from);
    const at = topLine();
    const steps = 60;
    for (let step = 0; step < steps; step++) await scroll(box().scrollTop - 380);
    expect(topLine()).toBeCloseTo(Math.max(1, at - (steps * 380) / 20));
  }
});

test("the box moves back to where the file is once it rests", async () => {
  const { files } = await openLog(page(numbered(1, 500_000), { next: limit, size }));
  files.read.mockResolvedValueOnce(ok(page(numbered(500_001, 900_000), { start: limit, size })));
  await press("Load all");
  await scroll(4_000_000);
  const at = () => Number(document.querySelector("[data-line]")!.getAttribute("data-line"));
  for (let step = 0; step < 20; step++) await scroll(box().scrollTop + 400);
  const shown = at();
  expect(box().scrollTop).toBe(4_008_000);
  await waitFor(() => expect(box().scrollTop).toBeLessThan(4_008_000));
  expect(at()).toBe(shown);
});

test("a changed version ends the loading, and Reload shows the beginning again", async () => {
  const { files, offsets } = await openLog();
  files.read
    .mockResolvedValueOnce(ok(page("more\n", { start: limit, next: 12 * mebibyte, size })))
    .mockResolvedValueOnce(ok(page("new\n", { version: "two", start: 12 * mebibyte, size })));
  await press("Load all");
  expect(words()).toBe("Stopped at 12 MB of 44 MB.");
  expect(viewer("build.log").textContent).toContain("This file changed on disk.");
  expect(buttons()).toEqual([]);
  await key("End");
  expect(line(101)!.textContent).toBe("more");
  files.read.mockResolvedValueOnce(ok({ ...beginning, version: "two" }));
  await click(screen.getByRole("button", { name: "Reload" }));
  expect(offsets().slice(2)).toEqual([0]);
  expect(line(1)).toBeTruthy();
  expect(buttons()).toEqual(["Load all"]);
});

test("a failure keeps what is loaded, and Try again goes on", async () => {
  const { files, offsets } = await openLog();
  files.read
    .mockResolvedValueOnce(ok(page("more\n", { start: limit, next: 12 * mebibyte, size })))
    .mockResolvedValueOnce(failed("The disk is busy", "files_busy"))
    .mockResolvedValueOnce(ok(page("end", { start: 12 * mebibyte, size })));
  await press("Load all");
  expect(words()).toBe("The disk is busy. 12 MB of 44 MB are loaded.");
  expect(screen.getAllByRole("button", { name: "Try again" })).toHaveLength(1);
  await press("Try again");
  expect(offsets()).toEqual([limit, 12 * mebibyte, 12 * mebibyte]);
  expect(words()).toBe("44 MB, 102 lines");
});

test("a failed file check during the loading is not a failed loading", async () => {
  const { files } = await openLog();
  const held = deferred<Reply>();
  files.read
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(failed("Busy", errorCode.internal))
    .mockResolvedValueOnce(ok(page("end", { start: 12 * mebibyte, size })));
  await press("Load all");
  await focusWindow();
  await act(async () =>
    held.resolve(ok(page("more\n", { start: limit, next: 12 * mebibyte, size }))),
  );
  expect(files.read.mock.calls[2]!.slice(2)).toEqual([0, "one"]);
  expect(words()).toBe("44 MB, 102 lines");
});

test("the check on focus neither ends the loading nor mixes pages", async () => {
  const { files, offsets } = await openLog();
  const held = deferred<Reply>();
  files.read
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(ok(page("", { content: { kind: "unchanged" }, size })))
    .mockResolvedValueOnce(ok(page("end", { start: 12 * mebibyte, size })));
  await press("Load all");
  await focusWindow();
  expect(files.read).toHaveBeenCalledTimes(2);
  await act(async () =>
    held.resolve(ok(page("more\n", { start: limit, next: 12 * mebibyte, size }))),
  );
  expect(offsets()).toEqual([limit, 0, 12 * mebibyte]);
  await press("Last line");
  expect(line(101)!.textContent).toBe("more");
  expect(line(102)!.textContent).toBe("end");
});

test("a page that is not text ends the loading and keeps the rest", async () => {
  const { files } = await openLog();
  files.read
    .mockResolvedValueOnce(ok(page("more\n", { start: limit, next: 30 * mebibyte, size })))
    .mockResolvedValueOnce(
      ok(
        page("", {
          content: { kind: "binary" },
          start: 30 * mebibyte,
          next: 31 * mebibyte,
          size,
        }),
      ),
    );
  await press("Load all");
  expect(words()).toBe("Stopped at 30 MB of 44 MB. What follows is not text.");
  await press("Last line");
  expect(line(101)!.textContent).toBe("more");
});

test("leaving Files stops the loading, and it does not go on by itself", async () => {
  const { files } = await openLog();
  const held = deferred<Reply>();
  files.read.mockReturnValueOnce(held.promise);
  await press("Load all");
  await showGitTab();
  await act(async () =>
    held.resolve(ok(page("more\n", { start: limit, next: 12 * mebibyte, size }))),
  );
  files.read.mockResolvedValueOnce(ok(page("", { content: { kind: "unchanged" }, size })));
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(words()).toBe("Stopped at 8 MB of 44 MB.");
  expect(files.read).toHaveBeenCalledTimes(3);
  expect(buttons()).toEqual(["Load the rest"]);
});

test("a lost connection stops the loading and says why the button is off", async () => {
  const { files, source } = await openLog();
  files.read.mockReturnValueOnce(deferred<Reply>().promise);
  await press("Load all");
  vi.spyOn(source, "getConnection").mockReturnValue({
    source: "server",
    state: { ...connectedState(1), state: "disconnected", reason: "closed" } as never,
    machine: "sample",
    live: false,
    tooOld: false,
  });
  await act(async () => source.put({ sessions: [session("s1"), session("s2")] }));
  expect(words()).toBe("Stopped at 8 MB of 44 MB.");
  expect(bar().textContent).toContain("Not connected");
  const button = within(bar()).getByRole("button", { name: "Load the rest" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await click(button);
  expect(files.read).toHaveBeenCalledTimes(2);
});

test("the app holds 3,000,000 lines and 128 MB", async () => {
  const { files } = await openLog(page("\n".repeat(1_500_000), { next: limit, size }));
  files.read.mockResolvedValueOnce(
    ok(page("\n".repeat(1_600_000), { start: limit, next: 30 * mebibyte, size })),
  );
  await press("Load all");
  expect(words()).toBe("The first 9.4 MB of 44 MB are shown. More does not fit here.");
  await press("Last line");
  expect(line(3_000_000)).toBeTruthy();
  expect(line(3_000_001)).toBeNull();
  expect(files.read).toHaveBeenCalledTimes(2);

  const huge = 300 * mebibyte;
  await click(item(/^other/));
  files.read
    .mockResolvedValueOnce(ok(page("a\n", { next: limit, size: huge })))
    .mockResolvedValueOnce(ok(page("b\n", { start: limit, next: 128 * mebibyte - 1, size: huge })))
    .mockResolvedValueOnce(
      ok(page("ending", { start: 128 * mebibyte - 1, next: 129 * mebibyte, size: huge })),
    );
  await click(item(/^build.log/));
  await press("Load 128 MB");
  expect(words()).toBe("The first 128 MB of 300 MB are shown. More does not fit here.");
  expect(line(3)!.textContent).toBe("e");
});

test("a line too long to draw is cut, also when it spans pages", async () => {
  const part = "x".repeat(mebibyte);
  const { files } = await openLog(page(part, { next: limit, size }));
  files.read
    .mockResolvedValueOnce(ok(page(part, { start: limit, next: 12 * mebibyte, size })))
    .mockResolvedValueOnce(ok(page("y\nend", { start: 12 * mebibyte, size })));
  await press("Load all");
  const more = (2 * mebibyte + 1 - 10_000).toLocaleString("en-GB");
  expect(line(1)!.textContent).toBe(`${"x".repeat(10_000)}… ${more} more characters`);
  expect(line(2)!.textContent).toBe("end");
});

async function openMatch(files: Awaited<ReturnType<typeof start>>["files"]) {
  files.search.mockResolvedValueOnce(
    ok({
      files: [
        {
          path: "build.log",
          lines: [{ line: 1300, text: "row 1300", column: 0, length: 3, cut: "none" }],
          more: 0,
        },
      ],
      complete: true,
      skipped: 0,
    }),
  );
  type("row");
  await enter();
  await click(within(screen.getByRole("list", { name: "Search results" })).getByRole("button"));
}

test.each([
  ["is shown", false],
  ["does not move a person who scrolled", true],
])("a match in the rest %s when the loading reaches it", async (_name, scrolls) => {
  const { files } = await openLog();
  await openMatch(files);
  const file = viewer("build.log");
  expect(file.textContent).toContain("Line 1,300 is not loaded yet.");
  const held = deferred<Reply>();
  files.read.mockReturnValueOnce(held.promise);
  await press("Load all");
  if (scrolls) await scroll(200);
  await act(async () => held.resolve(ok(page(numbered(101, 2000), { start: limit, size }))));
  expect(file.textContent).not.toContain("not loaded yet");
  expect(!!line(1300)).toBe(!scrolls);
  await scroll(1299 * 20);
  expect(line(1300)!.querySelector("mark")!.textContent).toBe("row");
  expect(line(1300)!.getAttribute("aria-current")).toBe("location");
  await scroll(0);
  await focusWindow();
  expect(line(1)).toBeTruthy();
});

test.each([
  ["is shown", false],
  ["does not move a person who scrolled", true],
])("a link opened before the beginning is here %s", async (_name, scrolls) => {
  const { files } = await openLog(page(numbered(1, 100), { next: mebibyte, size }));
  const held = [deferred<Reply>(), deferred<Reply>()];
  for (const { promise } of held) files.read.mockReturnValueOnce(promise);
  act(() => openFile("build.log", 1300));
  await press("Load all");
  if (scrolls) await scroll(200);
  await act(async () =>
    held[0]!.resolve(ok(page(numbered(101, 200), { start: mebibyte, next: limit, size }))),
  );
  expect(viewer("build.log").textContent).toContain("Line 1,300 is not loaded yet.");
  expect(!!line(200)).toBe(!scrolls);
  await act(async () => held[1]!.resolve(ok(page(numbered(201, 2000), { start: limit, size }))));
  expect(viewer("build.log").textContent).not.toContain("not loaded yet");
  expect(!!line(1300)).toBe(!scrolls);
  expect(!!line(11)).toBe(scrolls);
});

test.each([
  ["link", () => act(async () => openFile("build.log", 1300))],
  ["match", openMatch],
])("a %s opened after scrolling during the loading is shown", async (_name, open) => {
  const { files } = await openLog();
  const held = deferred<Reply>();
  files.read.mockReturnValueOnce(held.promise);
  await press("Load all");
  await scroll(200);
  await open(files);
  expect(viewer("build.log").textContent).toContain("Line 1,300 is not loaded yet.");
  await act(async () => held.resolve(ok(page(numbered(101, 2000), { start: limit, size }))));
  expect(line(1300)!.getAttribute("aria-current")).toBe("location");
});

test("a link is still shown when the bar becomes lower and the browser moves the lines", async () => {
  const { files } = await openLog();
  act(() => openFile("build.log", 1300));
  let top = box().scrollTop;
  let lowest = top;
  Object.defineProperties(box(), {
    clientHeight: { value: 400 },
    scrollTop: {
      get: () => Math.min(top, lowest),
      set: (value: number) => {
        top = value;
      },
    },
  });
  const held = deferred<Reply>();
  files.read.mockReturnValueOnce(held.promise);
  lowest -= 20;
  await press("Load all");
  await act(async () => {
    fireEvent.scroll(box());
  });
  lowest = Infinity;
  await act(async () => held.resolve(ok(page(numbered(101, 2000), { start: limit, size }))));
  expect(line(1300)!.getAttribute("aria-current")).toBe("location");
});

test("reading on leaves the browser's own scrolling alone", async () => {
  await openLog();
  let top = 0;
  const write = vi.fn((value: number) => {
    top = value;
  });
  Object.defineProperties(box(), {
    clientHeight: { value: 400 },
    scrollTop: { get: () => top, set: write },
    scrollLeft: { get: () => 0, set: write },
  });
  for (const next of [120, 260, 400]) {
    top = next;
    await act(async () => {
      fireEvent.scroll(box());
      top = next + 30;
    });
  }
  expect(write).not.toHaveBeenCalled();
  act(() => openFile("build.log", 90));
  expect(write).toHaveBeenCalled();
});

test("a jump to the line in sight goes back to its start", async () => {
  await openLog();
  act(() => openFile("build.log", 60));
  const { scrollTop } = box();
  fireEvent.scroll(box(), { target: { scrollLeft: 300 } });
  expect(box().scrollLeft).toBe(300);
  act(() => openFile("build.log", 60));
  expect([box().scrollTop, box().scrollLeft]).toEqual([scrollTop, 0]);
});

test("a link to a line beyond what the app holds says so", async () => {
  const { files } = await openLog();
  act(() => openFile("build.log", 5000));
  expect(viewer("build.log").textContent).toContain("Line 5,000 is not loaded yet.");
  files.read.mockResolvedValueOnce(
    ok(page("x\n", { start: limit, next: 9 * mebibyte, size, content: { kind: "binary" } })),
  );
  await press("Load all");
  expect(viewer("build.log").textContent).toContain("This line is beyond what can be shown here.");
});

test("only one file is held beyond its beginning, in whatever session", async () => {
  await start(
    { "build.log": { text: "" } },
    {
      read: async (_session, _path, offset, known) => {
        if (known) return ok(page("", { content: { kind: "unchanged" }, size }));
        return ok(offset ? page("end", { start: limit, size }) : beginning);
      },
    },
  );
  await click(item(/^build.log/));
  await press("Load all");
  await press("Last line");
  await openSession("s2");
  await shortcut("e");
  await click(item(/^build.log/));
  await openSession("s1");
  expect(words()).toBe("44 MB, 101 lines");
  await openSession("s2");
  await press("Load all");
  await openSession("s1");
  expect(words()).toBe("Large file: 44 MB. Only the first 8 MB are shown.");
  expect(line(1)!.textContent).toBe("row 1");
  expect(buttons()).toEqual(["Load all"]);
});

test("a table keeps its own notice and has no bar", async () => {
  const { files } = await start({ "data.csv": { text: "" } });
  files.read.mockResolvedValueOnce(ok(page("a,b\n1,2\n", { next: limit, size })));
  await click(item(/^data/));
  expect(screen.getByRole("table")).toBeTruthy();
  expect(screen.getByText("More rows or columns are not shown.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Large file" })).toBeNull();
  files.read.mockReturnValueOnce(deferred<Reply>().promise);
  await click(screen.getByText("Raw"));
  await press("Load all");
  await click(screen.getByText("Shown"));
  await click(screen.getByText("Raw"));
  expect(words()).toBe("Stopped at 8 MB of 44 MB.");
  await click(screen.getByText("Shown"));
});
