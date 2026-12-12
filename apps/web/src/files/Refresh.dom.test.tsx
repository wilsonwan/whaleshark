import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import type { ConnectionStatus } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { ok, type Outcome } from "../sessions/project-actions";
import { renderApp } from "../test/app";
import { openSession, showGitTab } from "../test/git";
import { connectedState, onLocal } from "../test/server";
import { hour, needing, project, session } from "../test/sessions";
import { createMockFilesSource, type SampleFolder } from "./mock-source";
import type { FilesListResult, FilesReadResult, FilesSearchResult } from "./source";
import {
  click,
  deferred,
  enter,
  field,
  focusWindow,
  item,
  listing,
  page,
  shortcut,
  start,
  tree,
  type,
  viewer,
} from "../test/files";

afterEach(() => {
  vi.useRealTimers();
});

test("refreshes on visibility, focus and turn end, with no polling or intermediate refresh", async () => {
  const data: SampleFolder = { "a.txt": { text: "old\n".repeat(200) } };
  const { source, files } = await start(data);
  await click(item(/^a.txt/));
  const box = viewer("a.txt").querySelector("code")!.parentElement!;
  fireEvent.scroll(box, { target: { scrollTop: 1200 } });
  vi.useFakeTimers();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(hour);
  });
  expect(files.list).toHaveBeenCalledTimes(1);
  expect(files.read).toHaveBeenCalledTimes(1);
  await focusWindow();
  expect(files.list).toHaveBeenCalledTimes(2);
  expect(files.read.mock.calls[1]).toEqual(["s1", "a.txt", 0, "1"]);
  expect(box.scrollTop).toBe(1200);
  for (const state of [
    session("s1", { state: "working" }),
    needing("s1"),
    session("s1", { state: "working" }),
  ]) {
    await act(async () => source.put({ sessions: [state] }));
  }
  expect(files.read).toHaveBeenCalledTimes(2);
  data["a.txt"] = { text: "new\n".repeat(200) };
  await act(async () => source.put({ sessions: [session("s1", { state: "done" })] }));
  expect(files.read).toHaveBeenCalledTimes(3);
  expect(files.list).toHaveBeenCalledTimes(3);
  expect(within(viewer("a.txt")).getByRole("status").textContent).toContain(
    "This file changed on disk.",
  );
  expect(box.textContent).toContain("old");
  await click(screen.getByRole("button", { name: "Reload" }));
  const refreshed = viewer("a.txt").querySelector("code")!;
  expect(refreshed.textContent).toContain("new");
  expect(refreshed.parentElement!.scrollTop).toBe(1200);
  await showGitTab();
  await focusWindow();
  expect(files.list).toHaveBeenCalledTimes(3);
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(files.list).toHaveBeenCalledTimes(4);
  expect(files.read.mock.calls.at(-1)).toEqual(["s1", "a.txt", 0, "2"]);
});

test("folder requests run one at a time and overlapping triggers give just one follow-up", async () => {
  const data: SampleFolder = { "a/one": { text: "1" }, "b/two": { text: "2" } };
  const { files } = await start(data);
  await click(item("a, folder"));
  await click(item("b, folder"));
  const held = deferred<Outcome<FilesListResult>>();
  files.list.mockClear().mockReturnValueOnce(held.promise);
  await focusWindow();
  await focusWindow();
  await focusWindow();
  expect(files.list.mock.calls).toEqual([["s1", ""]]);
  await act(async () =>
    held.resolve(
      ok(
        listing([
          { kind: "folder", name: "a" },
          { kind: "folder", name: "b" },
        ]),
      ),
    ),
  );
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "a", "b", "", "a", "b"]);
  delete data["a/one"];
  await focusWindow();
  expect(screen.queryByRole("treeitem", { name: "a, folder" })).toBeNull();
  expect(files.list.mock.calls.slice(6).map((c) => c[1])).toEqual(["", "b"]);
});

function connectionApp() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s1")] });
  const files = createMockFilesSource({ "a.txt": { text: "local" } });
  const list = vi.spyOn(files, "list");
  const read = vi.spyOn(files, "read");
  const search = vi.spyOn(files, "search");
  let status: ConnectionStatus = { source: "sample" };
  const listeners = new Set<() => void>();
  source.getConnection = () => status;
  source.subscribeConnection = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const connect = (machine: string, id: number) =>
    act(async () => {
      status = {
        source: "server",
        machine,
        live: !!id,
        tooOld: false,
        state: id
          ? connectedState(id, "1", [], machine)
          : { ...onLocal, state: "connecting", machine },
      };
      for (const listener of listeners) listener();
    });
  renderApp({ source, files });
  return { connect, list, read, search };
}

test("a disconnect preserves the last content, discards late checks and refreshes on reconnect", async () => {
  const { connect, list, read } = connectionApp();
  await connect("local", 1);
  await openSession("s1");
  await shortcut("e");
  await click(item(/^a.txt/));
  const held = deferred<Outcome<FilesReadResult>>();
  read.mockReturnValueOnce(held.promise);
  await focusWindow();
  await connect("local", 0);
  await act(async () => held.resolve(ok(page("stale"))));
  expect(screen.getAllByText("Not connected").length).toBeGreaterThan(0);
  expect(item(/^a.txt/)).toBeTruthy();
  expect(viewer("a.txt").textContent).toContain("local");
  expect(screen.queryByText(/changed on disk/)).toBeNull();
  await focusWindow();
  expect(read).toHaveBeenCalledTimes(2);
  await connect("local", 2);
  expect(read.mock.calls[2]).toEqual(["s1", "a.txt", 0, "1"]);
  expect(list).toHaveBeenCalledTimes(3);
  expect(screen.queryByText("Not connected")).toBeNull();
});

test("late listings, reads and searches cannot reach another machine with the same session id", async () => {
  const { connect, list, read, search } = connectionApp();
  await connect("local", 1);
  await openSession("s1");
  await shortcut("e");
  const reading = deferred<Outcome<FilesReadResult>>();
  const listingReply = deferred<Outcome<FilesListResult>>();
  const searching = deferred<Outcome<FilesSearchResult>>();
  read.mockReturnValueOnce(reading.promise);
  list.mockReturnValueOnce(listingReply.promise);
  search.mockReturnValueOnce(searching.promise);
  await click(item(/^a.txt/));
  await focusWindow();
  type("local");
  await enter();
  await connect("away", 2);
  list.mockResolvedValueOnce(ok(listing([{ kind: "file", name: "remote", size: 2 }])));
  await shortcut("e");
  await act(async () => {
    reading.resolve(ok(page("wrong")));
    listingReply.resolve(ok(listing([{ kind: "folder", name: "wrong" }])));
    searching.resolve(
      ok({ files: [{ path: "wrong", lines: [], more: 1 }], complete: false, skipped: 0 }),
    );
  });
  expect(field().value).toBe("");
  expect(tree().textContent).toContain("remote");
  expect(screen.queryByRole("region", { name: "a.txt" })).toBeNull();
  expect(document.body.textContent).not.toContain("wrong");
});

test("a listing that finishes while disconnected leaves the cached tree intact", async () => {
  const { connect, list } = connectionApp();
  await connect("local", 1);
  await openSession("s1");
  await shortcut("e");
  const held = deferred<Outcome<FilesListResult>>();
  list.mockReturnValueOnce(held.promise);
  await focusWindow();
  await connect("local", 0);
  await act(async () => held.resolve(ok(listing([{ kind: "folder", name: "stale" }]))));
  expect(tree().textContent).not.toContain("stale");
  expect(item(/^a.txt/)).toBeTruthy();
});

test("a refresh that finishes on Git cannot replace the tree before the next listing", async () => {
  const { files } = await start({ original: { text: "a" } });
  const held = deferred<Outcome<FilesListResult>>();
  const latest = deferred<Outcome<FilesListResult>>();
  files.list.mockReturnValueOnce(held.promise).mockReturnValueOnce(latest.promise);
  await focusWindow();
  await showGitTab();
  await act(async () => held.resolve(ok(listing([{ kind: "folder", name: "stale" }]))));
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(tree().textContent).not.toContain("stale");
  expect(item(/^original,/)).toBeTruthy();
  await act(async () => latest.resolve(ok(listing([{ kind: "folder", name: "latest" }]))));
  expect(item("latest, folder")).toBeTruthy();
});

test("returning before a read finishes loads the new first page and its continuation", async () => {
  const { files } = await start({ notes: { text: "hello!" } });
  const held = deferred<Outcome<FilesReadResult>>();
  files.read
    .mockReturnValueOnce(held.promise)
    .mockResolvedValueOnce(ok(page("hello", { next: 5, size: 6 })))
    .mockResolvedValueOnce(ok(page("!", { start: 5, size: 6 })));
  await click(item(/^notes,/));
  await showGitTab();
  await click(screen.getByRole("tab", { name: "Files" }));
  expect(files.read).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve(ok(page("stale"))));
  expect(files.read.mock.calls.map((c) => c[2])).toEqual([0, 0, 5]);
  expect(viewer("notes").textContent).toContain("hello!");
  expect(viewer("notes").textContent).not.toContain("stale");
});

test("collapsing a folder cancels its waiting refresh and allows it to reopen", async () => {
  const { files } = await start({ "a/one": { text: "1" } });
  await click(item("a, folder"));
  const held = deferred<Outcome<FilesListResult>>();
  files.list.mockClear().mockReturnValueOnce(held.promise);
  await focusWindow();
  await click(item("a, folder"));
  await act(async () => held.resolve(ok(listing([{ kind: "folder", name: "a" }]))));
  expect(files.list.mock.calls).toEqual([["s1", ""]]);
  await click(item("a, folder"));
  expect(item(/^one,/)).toBeTruthy();
});

test("a new listing for the same folder supersedes its first reply before the refresh completes", async () => {
  const { files } = await start({
    "a/b/one": { text: "1" },
    link: { link: { to: "folder", target: "a/b" } },
  });
  const held = deferred<Outcome<FilesListResult>>();
  const latest = deferred<Outcome<FilesListResult>>();
  files.list.mockReturnValueOnce(held.promise).mockReturnValueOnce(latest.promise);
  await click(item("link, link to a folder"));
  await focusWindow();
  await act(async () =>
    held.resolve(ok(listing([{ kind: "folder", name: "stale" }], { path: "a" }))),
  );
  expect(files.list).toHaveBeenLastCalledWith("s1", "");
  expect(tree().textContent).not.toContain("stale");
  await act(async () => latest.resolve(ok(listing([{ kind: "folder", name: "a" }]))));
  expect(item(/^one,/)).toBeTruthy();
});

test("collapsing and reopening a folder during its first listing asks for fresh entries", async () => {
  const { files } = await start({ "a/one": { text: "1" } });
  const held = deferred<Outcome<FilesListResult>>();
  files.list.mockReturnValueOnce(held.promise);
  await click(item("a, folder"));
  await click(item("a, folder"));
  await click(item("a, folder"));
  expect(files.list).toHaveBeenCalledTimes(2);
  await act(async () =>
    held.resolve(ok(listing([{ kind: "folder", name: "stale" }], { path: "a" }))),
  );
  expect(files.list.mock.calls.map((c) => c[1])).toEqual(["", "a", "a"]);
  expect(tree().textContent).not.toContain("stale");
  expect(item(/^one,/)).toBeTruthy();
});
