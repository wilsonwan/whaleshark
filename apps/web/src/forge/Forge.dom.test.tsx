import * as history from "../history/history";
import { ForgeContext, useRead } from "./reads";
import * as status from "../connection/status";
import { forgeActions } from "./navigation";
import { render, renderHook, act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { draftFor, forgetMachineDrafts, newSessionKey } from "../composer/drafts";
import { currentView, getHistory, goBack, goForward } from "../history/history";
import { getMemory, remember } from "../new-session/memory";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openPalette, closePalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp, newSessionView } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockDictationSource } from "../dictation/mock-source";
import { createMockForgeSource } from "./mock-source";
import { filterFor } from "./Filters";
import { accumulate } from "./List";
import { appendComments } from "./Comments";
import type { Reply } from "./source";
import { showEverythingInForge, workOnThis, actionButton } from "../test/forge";

beforeEach(showEverythingInForge);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const region = () => screen.getByRole("region", { name: "Forge" });
const button = (name: string | RegExp) => actionButton(region(), name);
const row = (id: number) => region().querySelector<HTMLElement>('[data-row="' + id + '"]')!;
const command = async (id: string) => {
  await act(async () => {
    expect(runCommand(commandById("forge." + id))).toBe(true);
  });
};
const click = async (el: HTMLElement) => {
  await act(async () => {
    fireEvent.click(el);
  });
};
const change = async (name: string, value: string) => {
  await act(async () => {
    fireEvent.change(within(region()).getByLabelText(name), { target: { value } });
  });
};
const draft = () => draftFor(newSessionKey, "local");
function setup() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1", "s");
  source.forge = () => forge;
  const send = vi.spyOn(source, "startSession");
  const retain = vi.spyOn(source, "retain");
  renderApp({ source });
  return { source, forge, send, retain };
}
async function opened() {
  const app = setup();
  await command("issues");
  await click(row(1));
  return app;
}
test("the shell, scoped commands, overlays, summary, session link and history focus", async () => {
  const { forge, retain } = setup();
  const list = vi.spyOn(forge, "pullRequests");
  const detail = vi.spyOn(forge, "pullRequest");
  const outside = screen.getByRole("button", { name: "Forge" });
  expect(fireEvent.keyDown(outside, { key: "F5" })).toBe(true);
  expect(fireEvent.keyDown(outside, { key: "f", ctrlKey: true })).toBe(true);
  await click(outside);
  expect(document.activeElement).toBe(
    within(region()).getByRole("list", { name: "Pull requests (30)" }),
  );
  expect(within(region()).getByRole("tablist")).toBeTruthy();
  expect(list).toHaveBeenCalledExactlyOnceWith({
    limit: 30,
    filter: { state: "open", sort: "updated" },
  });
  expect(detail).not.toHaveBeenCalled();
  fireEvent.keyDown(row(100), { key: "f", ctrlKey: true });
  expect(document.activeElement).toBe(within(region()).getByLabelText("Search"));
  fireEvent.keyDown(row(100), { key: "F5", repeat: true });
  const behind = row(100);
  act(() => openPalette());
  fireEvent.keyDown(behind, { key: "F5" });
  act(() => closePalette());
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.keyDown(row(100), { key: "F5" });
  });
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
  await click(row(100));
  expect(document.activeElement?.textContent).toContain("Update the sidebar 100");
  expect(detail).toHaveBeenCalledExactlyOnceWith({ number: 100 });
  expect(commandById("forge.external").available()).toBe(true);
  expect(commandById("forge.start").available()).toBe(true);
  await click(button(/Session s/));
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "s" });
  expect(retain).toHaveBeenLastCalledWith(["s"]);
  await act(async () => {
    goBack();
  });
  await act(async () => {
    fireEvent.keyDown(region(), { key: "ArrowLeft", altKey: true });
  });
  expect(document.activeElement).toBe(row(100));
  await act(async () => {
    fireEvent.keyDown(region(), { key: "ArrowRight", altKey: true });
  });
  expect(document.activeElement?.tagName).toBe("H2");
  expect(retain).toHaveBeenLastCalledWith(["s"]);
});
test("a single delayed search, Enter, stale pages, refresh and no polling", async () => {
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  await command("issues");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await change("Search", "is:");
  await change("Search", "is:private");
  await act(() => vi.advanceTimersByTimeAsync(399));
  expect(list).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(list.mock.lastCall?.[0].filter?.query).toBe("is:private");
  const pending = deferred<Outcome<Reply<"issues">>>();
  list.mockReturnValueOnce(pending.promise);
  await change("Search", "😀".repeat(257));
  const enter = async () => {
    await act(async () => {
      fireEvent.keyDown(within(region()).getByLabelText("Search"), { key: "Enter" });
    });
  };
  await enter();
  expect(list.mock.lastCall?.[0].filter?.query).toBe("😀".repeat(256));
  await change("Search", "");
  await enter();
  await act(async () => pending.resolve(failed("stale")));
  expect(region().textContent).not.toContain("stale");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(list).toHaveBeenCalledTimes(4);
  list.mockResolvedValueOnce(failed("cursor", "invalid_params"));
  await click(button("Load more"));
  expect(list.mock.calls.slice(-2).map(([p]) => p.cursor)).toEqual(["30", undefined]);
  await click(button("Load more"));
  expect(row(60)).toBeTruthy();
  await click(row(60));
  await act(async () => {
    goBack();
  });
  expect(document.activeElement).toBe(row(60));
  await command("refresh");
  expect(row(60)).toBeNull();
});
test.each(["issues", "pullRequests", "runs"] as const)(
  "filters for %s are scoped to the tab",
  async (tab) => {
    const { forge } = setup();
    const list = vi.spyOn(forge, tab);
    const choices = vi.spyOn(forge, "choices");
    await command(tab);
    await click(button("Filters"));
    const runs = tab === "runs";
    expect(choices).toHaveBeenCalledTimes(runs ? 0 : 1);
    await change(runs ? "Actor" : "Author", "outside");
    expect(list.mock.lastCall?.[0].filter).toMatchObject(
      runs ? { actor: "outside" } : { author: "outside" },
    );
    if (runs) {
      expect(within(region()).queryByLabelText("Search")).toBeNull();
      await change("Branch", "main");
      await change("Pull request number", "1");
      expect(region().textContent).toContain("Choose a branch");
      await change("Branch", "");
      expect(list.mock.lastCall?.[0].filter).toEqual({ actor: "outside", pullRequest: 1 });
    } else {
      await change("Label 5", "bug");
      expect(list.mock.lastCall?.[0].filter).toMatchObject({ labels: ["bug"] });
    }
    await command(runs ? "issues" : "runs");
    await command(tab);
    expect(list.mock.lastCall?.[0].filter).toMatchObject(
      runs ? { actor: "outside" } : { author: "outside" },
    );
  },
);
test("protocol bounds apply before a filter is sent", () => {
  for (const [tab, key, max] of [
    ["issues", "query", 256],
    ["issues", "author", 39],
    ["pullRequests", "assignee", 39],
    ["issues", "label0", 100],
    ["issues", "milestone", 255],
    ["runs", "event", 50],
    ["runs", "actor", 39],
  ] as const) {
    expect(filterFor(tab, { [key]: "a".repeat(max) })).toBeTruthy();
    expect(filterFor(tab, { [key]: "a".repeat(max + 1) })).toBeUndefined();
  }
  expect(filterFor("runs", { branch: "😀".repeat(63) + "abc" })).toBeTruthy();
  expect(filterFor("runs", { branch: "😀".repeat(64) })).toBeUndefined();
  for (const pullRequest of ["0", "-1", "1.2", "1e2", "+1", " 1", "2147483648"])
    expect(filterFor("runs", { pullRequest })).toBeUndefined();
  for (const pullRequest of ["1", "2147483647"])
    expect(filterFor("runs", { pullRequest })?.value).toEqual({ pullRequest: Number(pullRequest) });
  expect(filterFor("runs", { event: "Push" })).toBeUndefined();
  expect(filterFor("issues", { author: "x\n" })).toBeUndefined();
  expect(filterFor("pullRequests", { milestone: "none" })).toBeUndefined();
  expect(
    filterFor("pullRequests", {
      review: "approved",
      checks: "passed",
      draft: "no",
      state: "merged",
    })?.value,
  ).toMatchObject({ draft: false, review: "approved", checks: "passed", state: "merged" });
});
test("untrusted issue text, related issues and bounded comment expansion", async () => {
  const { forge } = await opened();
  const comments = vi.spyOn(forge, "comments");
  const comment = vi.spyOn(forge, "comment");
  expect(region().querySelector("script,img")).toBeNull();
  expect(region().textContent).toContain("<script>");
  expect(region().querySelector('[href^="javascript:"]')).toBeNull();
  expect(within(region()).getByRole("link", { name: "Layout" }).getAttribute("href")).toBe(
    "https://example.org/layout.png",
  );
  for (const code of ["U+202E", "U+200B"])
    expect(region().querySelector('[data-hidden-character="' + code + '"]')).toBeTruthy();
  expect(region().textContent).toContain("Body cut short");
  await click(within(region()).getByRole("tab", { name: "Activity" }));
  expect(region().textContent).toContain("ghost");
  expect(within(region()).getAllByText(/Sent from Whaleshark/)).toHaveLength(1);
  const expand = () => within(region()).getAllByText("Show the whole comment")[0]!;
  await click(expand());
  expect(comment).toHaveBeenCalledWith({ id: "1" });
  expect(region().textContent).toContain("Reply 1 in full");
  await click(expand());
  expect(region().textContent).toContain("still cut");
  expect(region().textContent).not.toContain("Reply 1 in full");
  await click(button("Load more comments"));
  await click(button("Load more comments"));
  expect(comments.mock.calls.map(([p]) => p)).toEqual([
    { number: 1, cursor: "50" },
    { number: 1, cursor: "100" },
  ]);
  expect(region().querySelectorAll("article")).toHaveLength(120);
  await click(within(region()).getByRole("tab", { name: "Overview" }));
  await click(button(/^#7 /));
  expect(region().textContent).toContain("Completed");
  await click(button(/^#1 /));
  expect(within(region()).getByRole("tab", { name: "Activity" }).textContent).toContain("120");
});
test.each([true, false])("the 500 and 1,000 bounds with more=%s", async (more) => {
  const f = createMockForgeSource("p1");
  const notes = await f.comments({ number: 1 }),
    rows = await f.issues({ limit: 50 });
  if (!notes.ok || !rows.ok) throw Error();
  const items = Array(499).fill(notes.value.items[0]);
  const page = appendComments(items, {
    items: notes.value.items.slice(0, more ? 2 : 1),
    next: null,
  });
  expect(page.items).toHaveLength(500);
  expect(page.more).toBe(more);
  const first = accumulate({ ...rows.value, unreadable: 949 });
  const last = accumulate(
    { ...rows.value, items: rows.value.items.slice(0, 1), next: "another", capped: more },
    first,
  );
  expect(last.items).toHaveLength(51);
  expect(last.unreadable).toBe(949);
  expect(last.next).toBeNull();
  expect(last.capped).toBe(more);
  expect(accumulate({ ...rows.value, unreadable: 1 }, first).items).toHaveLength(50);
  expect(accumulate({ ...rows.value, unreadable: 52 }, first).items).toHaveLength(0);
});
test("proposal is held, confirmed, rechecked and editable with no send", async () => {
  const { forge, send } = await opened();
  const held = deferred<Outcome<Reply<"startText">>>();
  const text = "~~~forge-quote\n" + "😀".repeat(16365) + "\n~~~";
  expect(Array.from(text)).toHaveLength(16384);
  const start = vi
    .spyOn(forge, "startText")
    .mockReturnValueOnce(held.promise)
    .mockResolvedValue(ok({ text }));
  draft().update({ text: "mine" });
  await command("start");
  expect(button("Preparing…").hasAttribute("disabled")).toBe(true);
  expect(commandById("forge.start").available()).toBe(false);
  expect(start).toHaveBeenCalledExactlyOnceWith({ kind: "issue", number: 1 });
  await act(async () => held.resolve(ok({ text })));
  await click(screen.getByText("Cancel"));
  expect(draft().read().text).toBe("mine");
  await command("start");
  draft().update({ text: "edited" });
  await click(screen.getByText("Replace"));
  expect(draft().read().text).toBe("edited");
  await command("start");
  await click(screen.getByText("Replace"));
  expect(newSessionView()).toBeTruthy();
  expect(getMemory()).toMatchObject({ project: "p1", machine: "local" });
  expect(newSessionView()?.querySelector("textarea")?.value).toBe(text);
  expect(send).not.toHaveBeenCalled();
});
test("attachments, outstanding starts, a new edit and late replies never overwrite the destination", async () => {
  const { forge } = await opened();
  const held = deferred<Outcome<Reply<"startText">>>();
  const start = vi.spyOn(forge, "startText").mockReturnValue(held.promise);
  const file = { name: "photo", size: 1, kind: "image" as const };
  draft().update({ chips: [{ state: "uploading", file, controller: new AbortController() }] });
  await command("start");
  expect(region().textContent).toContain("remove attachments");
  draft().update({ chips: [] });
  remember({ starting: true });
  await command("start");
  expect(start).not.toHaveBeenCalled();
  remember({ starting: false });
  await command("start");
  draft().update({ text: "new edit" });
  await act(async () => held.resolve(ok({ text: "proposal" })));
  expect(draft().read().text).toBe("new edit");
  expect(region().textContent).toContain("has changed");
  const late = deferred<Outcome<Reply<"startText">>>();
  start.mockReturnValueOnce(late.promise);
  await command("start");
  await act(async () => {
    goBack();
    goForward();
  });
  await act(async () => late.resolve(ok({ text: "late" })));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(draft().read().text).toBe("new edit");
});

test("account retry, rate limiting, server messages and a non-forge remote", async () => {
  const { forge } = setup();
  const list = vi
    .spyOn(forge, "issues")
    .mockResolvedValueOnce(failed("Sign in", "forge_signed_out"));
  const account = vi
    .spyOn(forge, "account")
    .mockResolvedValueOnce(ok({ state: "unavailable", message: "Missing" }))
    .mockResolvedValueOnce(ok({ state: "signed-out", message: "Not yet" }));
  await command("issues");
  for (const message of [
    "GitHub is not signed in on",
    "The GitHub tool (gh) is not installed on",
    "GitHub is not signed in on",
  ]) {
    expect(region().textContent).toContain(message);
    expect(button("Copy command")).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);
    await click(button("Check again"));
  }
  expect(account.mock.calls).toEqual([
    [{ refresh: true }],
    [{ refresh: true }],
    [{ refresh: true }],
    [{}],
  ]);
  expect(row(1)).toBeTruthy();
  list.mockResolvedValueOnce(failed("**Wait**\u202e", "forge_rate_limited"));
  await command("refresh");
  expect(row(1)).toBeTruthy();
  expect(region().textContent).toContain("**Wait**");
  list.mockResolvedValueOnce(failed("No remote", "not_on_forge"));
  await click(button("Try again"));
  expect(region().textContent).toContain("Only GitHub is supported for now.");
  expect(within(region()).queryByRole("tablist")).toBeNull();
  expect(within(region()).getByLabelText("Project")).toBeTruthy();
});
test("only the exact wrong-kind message redirects, and the requested pull is read once", async () => {
  const { forge } = setup();
  const issue = vi
    .spyOn(forge, "issue")
    .mockResolvedValueOnce(failed("#13 is a pull request.", "not_found"))
    .mockResolvedValueOnce(failed("#12 is a pull request.", "not_found"));
  const pull = vi.spyOn(forge, "pullRequest");
  await command("issues");
  await click(row(12));
  expect(region().textContent).toContain("#13 is a pull request.");
  await click(button("Try again"));
  expect(issue).toHaveBeenCalledTimes(2);
  expect(pull).toHaveBeenCalledExactlyOnceWith({ number: 12 });
  expect(region().textContent).toContain("could not be found");
  await act(async () => goBack());
  expect(row(12)).toBeTruthy();
  expect(issue).toHaveBeenCalledTimes(2);
});
test("run details use the run id, reject unsafe links and bypass the cache on refresh", async () => {
  const { forge } = setup();
  const runs = await forge.runs({ limit: 1 });
  if (!runs.ok) throw Error();
  runs.value.items[0]!.url = "javascript:alert(1)";
  vi.spyOn(forge, "runs").mockResolvedValueOnce(runs);
  const opened = await forge.run({ run: "1001" });
  if (!opened.ok) throw Error();
  opened.value.run.url = "javascript:alert(1)";
  const run = vi.spyOn(forge, "run").mockResolvedValueOnce(opened);
  await command("runs");
  await click(row(1001));
  expect(run).toHaveBeenCalledExactlyOnceWith({ run: "1001" });
  expect(commandById("forge.external").available()).toBe(false);
  expect(within(region()).queryByRole("link")).toBeNull();
  await command("refresh");
  expect(run).toHaveBeenLastCalledWith({ run: "1001", refresh: true });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  await command("external");
  expect(open).toHaveBeenCalledWith(
    "https://github.com/example/p1/actions/runs/1001",
    "_blank",
    "noopener,noreferrer",
  );
});
test.each([true, false])(
  "invalid comment cursor restarts and the 500-comment notice follows the cursor (more=%s)",
  async (hasMore) => {
    const { forge } = await opened();
    await click(within(region()).getByRole("tab", { name: "Activity" }));
    const detail = vi.spyOn(forge, "issue");
    const page = await forge.comments({ number: 1 });
    if (!page.ok) throw Error();
    let n = 50;
    const comments = vi
      .spyOn(forge, "comments")
      .mockResolvedValueOnce(failed("Expired", "invalid_params"))
      .mockImplementation(async () =>
        ok({
          items: page.value.items.map((item) => ({ ...item, id: String(++n) })),
          next: n === 500 && !hasMore ? null : String(n),
        }),
      );
    const more = () => click(within(region()).getByText("Load more comments"));
    await more();
    expect(detail.mock.calls).toEqual([
      [{ number: 1 }],
      [{ number: 1 }],
      [{ number: 1, refresh: true }],
    ]);
    for (let i = 0; i < 9; i++) await more();
    expect(comments).toHaveBeenCalledTimes(10);
    expect(region().querySelectorAll("article")).toHaveLength(500);
    expect(region().textContent?.includes("Showing the first 500 comments.")).toBe(hasMore);
    expect(within(region()).queryByText("Load more comments")).toBeNull();
  },
);
test.each([true, false])("only capped pages show the result limit (capped=%s)", async (capped) => {
  const { forge } = setup();
  const first = await forge.issues({ limit: 1 });
  if (!first.ok) throw Error();
  let n = 0;
  vi.spyOn(forge, "issues").mockImplementation(async () =>
    ok({
      ...first.value,
      items: [{ ...first.value.items[0]!, number: ++n }],
      unreadable: Math.min(29, 1000 - (n - 1) * 30 - 1),
      capped: n === 34 && capped,
      next: String(n),
    }),
  );
  await command("issues");
  for (let i = 1; i < 34; i++) await click(within(region()).getByText("Load more"));
  expect(region().textContent).toContain("966 unreadable");
  expect(region().textContent?.includes("Only the first 1,000 results")).toBe(capped);
  expect(within(region()).queryByText("Load more")).toBeNull();
});

test("a mismatched repository restarts the list and a repeated refusal does not loop", async () => {
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  await command("issues");
  const other = await createMockForgeSource("different").issues({ cursor: "30" });
  list.mockResolvedValueOnce(other);
  await click(button("Load more"));
  expect(row(60)).toBeNull();
  expect(list).toHaveBeenCalledTimes(3);
  list.mockResolvedValue(failed("Invalid", "invalid_params"));
  await click(button("Load more"));
  expect(list).toHaveBeenCalledTimes(5);
  expect(region().textContent).toContain("Invalid");
});
test("the account failure, choices and proposal have independent retries", async () => {
  const { forge } = setup();
  const lists = vi
    .spyOn(forge, "issues")
    .mockResolvedValueOnce(failed("Update the server.", "unknown_method"));
  await command("issues");
  expect(region().textContent).toContain("Update the server.");
  await click(button("Try again"));
  const choices = await forge.choices({});
  if (!choices.ok) throw Error();
  for (const part of Object.values(choices.value)) part.more = true;
  vi.spyOn(forge, "choices")
    .mockResolvedValueOnce(failed("No account", "forge_unavailable"))
    .mockResolvedValueOnce(choices);
  const account = vi.spyOn(forge, "account");
  await click(button("Filters"));
  expect(row(1)).toBeTruthy();
  await click(button("Check again"));
  expect(account).toHaveBeenCalledExactlyOnceWith({ refresh: true });
  expect(lists).toHaveBeenCalledTimes(2);
  for (const kind of ["labels", "milestones", "people"])
    expect(region().textContent).toContain("More " + kind);
  await click(row(1));
  vi.spyOn(forge, "startText").mockResolvedValueOnce(failed("Not prepared"));
  await command("start");
  expect(region().textContent).toContain("Not prepared");
  expect(draft().read().text).toBe("");
  await click(button("Try again"));
  expect(draft().read().text).toContain("~~~forge-quote");
});
test("an empty directory makes no requests", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const bind = vi.spyOn(source, "forge");
  renderApp({ source });
  await command("open");
  expect(within(region()).getByRole("button", { name: "Add project" })).toBeTruthy();
  expect(bind).not.toHaveBeenCalled();
});
test("refreshing the pull request keeps its conversation and offers an editable proposal", async () => {
  const { forge } = setup();
  const detail = vi.spyOn(forge, "pullRequest");
  await command("pullRequests");
  await click(row(100));
  await command("refresh");
  expect(detail).toHaveBeenLastCalledWith({ number: 100, refresh: true });
  expect(region().textContent).toContain("Send this now");
  expect(region().textContent).toContain("Work on this");
  expect(commandById("forge.start").available()).toBe(true);
});
test("a draft with uploaded files or a changed worktree target stays on its project", async () => {
  const { source } = await opened();
  const file = {
    id: "a",
    kind: "image" as const,
    name: "image.png",
    mediaType: "image/png" as const,
    size: 1,
  };
  draft().update({ chips: [{ state: "ready", file }] });
  await command("start");
  expect(region().textContent).toContain("remove attachments");
  expect(draft().read().chips).toHaveLength(1);
  draft().update({ chips: [] });
  remember({
    project: "other",
    choice: {
      source,
      machine: "local",
      project: "other",
      checked: true,

      base: null,
    },
  });
  await command("start");
  expect(getMemory().project).toBe("p1");
  expect(getMemory().choice).toMatchObject({ project: "p1", checked: true, base: null });
});

test("a delayed pull redirect leaves an unfinished sidebar rename focused", async () => {
  const { source, forge } = setup();
  const held = deferred<Outcome<Reply<"issue">>>();
  vi.spyOn(forge, "issue").mockReturnValueOnce(held.promise);
  const rename = vi.spyOn(source, "rename");
  await command("issues");
  await click(row(1));
  fireEvent.keyDown(screen.getByRole("button", { name: /^Session s,/ }), { key: "F2" });
  const field = screen.getByRole("textbox", { name: "Session title" });
  fireEvent.change(field, { target: { value: "unfinished" } });
  expect(document.activeElement).toBe(field);
  await act(async () => held.resolve(failed("#1 is a pull request.", "not_found")));
  expect(currentView(getHistory())).toMatchObject({ tab: "pullRequests", item: "1" });
  expect(rename).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(field);
});
test("rate-limited searches retain rows without reusing a previous cursor or retrying", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  await command("issues");
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(list).toHaveBeenCalledTimes(1);
  list.mockResolvedValueOnce(failed("Limited", "forge_rate_limited"));
  await change("Search", "navigation 60");
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(row(1)).toBeTruthy();
  expect(region().textContent).toContain("Limited");
  expect(within(region()).queryByText("Load more")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(3600000));
  expect(list).toHaveBeenCalledTimes(2);
  await click(button("Try again"));
  expect(list.mock.lastCall?.[0]).toEqual({
    filter: { query: "navigation 60", state: "open", sort: "updated" },
    limit: 30,
  });
  expect(row(1)).toBeNull();
  expect(row(60)).toBeTruthy();
});
test("two start commands in one turn prepare once and a failed read releases the guard", async () => {
  const { forge } = await opened();
  const held = deferred<Outcome<Reply<"startText">>>();
  const prepare = vi.spyOn(forge, "startText").mockReturnValue(held.promise);
  const start = commandById("forge.start");
  const verify = vi.spyOn(forge, "issue");
  await act(async () => {
    runCommand(start);
    runCommand(start);
    expect(verify).toHaveBeenCalledTimes(1);
  });
  expect(prepare).toHaveBeenCalledTimes(1);
  await act(async () => held.resolve(failed("Failed")));
  await command("start");
  expect(prepare).toHaveBeenCalledTimes(2);
});
test("Forward shows the refreshed pull title", async () => {
  const { forge } = setup();
  const updated = await forge.pullRequest({ number: 100 });
  if (!updated.ok) throw Error();
  updated.value.pullRequest.title = "Changed title";
  vi.spyOn(forge, "pullRequest").mockResolvedValue(updated);
  await command("pullRequests");
  await click(row(100));
  await command("refresh");
  expect(region().querySelector("h2")?.textContent).toContain("Changed title");
  await act(async () => goBack());
  await act(async () => goForward());
  expect(region().querySelector("h2")?.textContent).toContain("Changed title");
});

test("row titles, summaries, linked sessions and workflows reveal hidden characters as plain text", async () => {
  const { source, forge } = setup();
  const odd = "**label**\u200b";
  act(() => source.put({ sessions: [session("s", { title: odd })] }));
  const pulls = await forge.pullRequests({}),
    runs = await forge.runs({});
  if (!pulls.ok || !runs.ok) throw Error();
  Object.assign(pulls.value.items[0]!, { title: odd });
  runs.value.items[0]!.workflow = odd;
  vi.spyOn(forge, "pullRequests").mockResolvedValueOnce(pulls);
  vi.spyOn(forge, "runs").mockResolvedValueOnce(runs);
  const marks = '[data-hidden-character="U+200B"]';
  await command("pullRequests");
  expect(row(100).querySelector(marks)).toBeTruthy();
  expect(button(/^Session: /).querySelector(marks)).toBeTruthy();
  expect(row(100).parentElement?.querySelectorAll(marks)).toHaveLength(2);
  expect(region().querySelector("strong")).toBeNull();
  await command("runs");
  expect(row(1001).parentElement?.querySelector(marks)).toBeTruthy();
  expect(region().textContent).toContain("**label**");
});
test("only comment bodies render Markdown and related issues stop at fifty", async () => {
  const { forge } = setup();
  const result = await forge.issue({ number: 1 });
  if (!result.ok) throw Error();
  const { issue } = result.value;
  const odd = "**hidden**\u200b";
  issue.subIssueItems = Array.from({ length: 51 }, (_, i) => ({
    ...issue.subIssueItems[0]!,
    number: i + 2,
    title: odd,
  }));
  Object.assign(issue.commentPage.items[0]!, { body: odd, author: { login: odd } });
  vi.spyOn(forge, "issue").mockResolvedValueOnce(result);
  await command("issues");
  await click(row(1));
  const mark = '[data-hidden-character="U+200B"]';
  const related = within(region()).getAllByRole("button", { name: /^#\d+ / });
  expect(related).toHaveLength(50);
  expect(related[0]?.querySelector(mark)).toBeTruthy();
  expect(related[0]?.textContent).toContain("**hidden**");
  await click(within(region()).getByRole("tab", { name: "Activity" }));
  const article = region().querySelector("article")!;
  expect(article.querySelector("p")?.querySelector(mark)).toBeTruthy();
  expect(article.querySelector("p")?.textContent).toContain("**hidden**");
  expect(article.querySelector("strong")?.textContent).toBe("hidden");
  expect(article.querySelectorAll(mark)).toHaveLength(2);
});
test.each(["forge_rate_limited", "not_on_forge"])(
  "%s reveals hidden text without interpreting Markdown",
  async (code) => {
    const { forge } = setup();
    vi.spyOn(forge, "issues").mockResolvedValueOnce(failed("**message**\u202e", code));
    await command("issues");
    const message = within(region()).getByRole("alert");
    expect(message.textContent).toContain("**message**");
    expect(message.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  },
);
test("editing and both dictation phases block preparation", async () => {
  const { forge } = await opened();
  const start = vi.spyOn(forge, "startText");
  draft().update({ taking: "edit" });
  await command("start");
  for (const kind of ["listening", "transcribing"] as const) {
    draft().update({
      taking: null,
      dictation: {
        kind,
        recording: { cancel: vi.fn(), finish: vi.fn() },
        model: "model",
        machine: "local",
        source: createMockDictationSource({ ticker: () => () => {} }),
        since: 0,
        prepend: () => undefined,
      },
    });
    await command("start");
  }
  expect(start).not.toHaveBeenCalled();
  expect(region().textContent).toContain("Finish editing");
});
test("a proposal never fills a discarded draft", async () => {
  const { forge } = await opened();
  const old = draft();
  const held = deferred<Outcome<Reply<"startText">>>();
  vi.spyOn(forge, "startText").mockReturnValueOnce(held.promise);
  await command("start");
  forgetMachineDrafts("local");
  await act(async () => held.resolve(ok({ text: "late" })));
  expect(old.read().text).toBe("");
  expect(draft()).not.toBe(old);
  expect(region().textContent).toContain("has changed");
});
test("remembered text requires confirmation and is rechecked on Replace", async () => {
  const { forge } = await opened();
  const prepare = vi.spyOn(forge, "startText");
  act(() => remember({ draft: "remembered" }));
  const startButton = button(/Work on this/);
  const start = forgeActions()!.start!;
  await command("start");
  expect(commandById("forge.start").available()).toBe(false);
  expect(startButton.hasAttribute("disabled")).toBe(true);
  act(() => start());
  expect(prepare).toHaveBeenCalledTimes(1);
  act(() => remember({ draft: "updated" }));
  await click(screen.getByText("Replace"));
  expect(getMemory().draft).toBe("updated");
  expect(draft().read().text).toBe("");
  expect(region().textContent).toContain("has changed");
});
test("Work on this fills the new session with the chosen request and a worktree on the branch", async () => {
  const { send } = setup();
  await command("pullRequests");
  await click(row(101));
  await workOnThis("Review this pull request");
  expect(newSessionView()?.querySelector("textarea")?.value).toMatch(
    /^Review this pull request and list what should change before it is merged\. Change nothing\.\n\n\S/,
  );
  expect(getMemory().choice).toMatchObject({
    project: "p1",
    checked: true,
    base: { kind: "remote", remote: "origin", branch: "topic-101" },
  });
  expect(send).not.toHaveBeenCalled();
  await command("issues");
  await click(row(1));
  await workOnThis("Investigate this issue");
  await click(screen.getByText("Replace"));
  expect(newSessionView()?.querySelector("textarea")?.value).toMatch(/^Investigate this issue: /);
  expect(getMemory().choice).toMatchObject({ checked: true, base: null });
});
test.each([
  [true, "This pull request comes from a fork"],
  [undefined, "The server did not say whether this pull request comes from a fork"],
])(
  "Work on this for a pull request whose branch may be in a fork (%s) starts from its base",
  async (fromFork, line) => {
    const { forge } = setup();
    const pull = forge.pullRequest.bind(forge);
    vi.spyOn(forge, "pullRequest").mockImplementation(async (params) => {
      const result = await pull(params);
      if (!result.ok) return result;
      return ok({ ...result.value, pullRequest: { ...result.value.pullRequest, fromFork } });
    });
    await command("pullRequests");
    await click(row(101));
    await workOnThis("Review this pull request");
    expect(getMemory().choice).toMatchObject({
      base: { kind: "remote", remote: "origin", branch: "main" },
    });
    expect(newSessionView()?.querySelector("textarea")?.value).toContain(
      line +
        ", so the worktree starts from main. Fetch its commit " +
        "a".repeat(40) +
        " with `git fetch origin pull/101/head` before you change anything.",
    );
  },
);
test("the composer draft itself stops at 16,384 code points", async () => {
  const { forge } = await opened();
  const text = "😀".repeat(16384);
  vi.spyOn(forge, "startText").mockResolvedValueOnce(ok({ text: text + "extra" }));
  await command("start");
  expect(draft().read().text).toBe(text);
});
test("a confirmation cannot apply to a later visit to the same issue", async () => {
  await opened();
  draft().update({ text: "mine" });
  await command("start");
  const replace = screen.getByText("Replace");
  await act(async () => {
    goBack();
    goForward();
    fireEvent.click(replace);
  });
  expect(draft().read().text).toBe("mine");
});
test("an unavailable connection summary reveals hidden text", async () => {
  const { source } = setup();
  const connection = {
    source: "server",
    state: { state: "no-machine", machine: null, socket: "" },
    machine: null,
    live: false,
    tooOld: false,
  } as const;
  source.getConnection = () => connection;
  vi.spyOn(status, "connectionSummary").mockReturnValue({ text: "**offline**\u200b", tone: "off" });
  await command("issues");
  expect(region().textContent).toContain("**offline**");
  expect(region().querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
});
test("leaving the list clears the pending search timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  await command("issues");
  const set = vi.spyOn(globalThis, "setTimeout"),
    clear = vi.spyOn(globalThis, "clearTimeout");
  await change("Search", "abc");
  const index = set.mock.calls.findIndex(([, ms]) => ms === 400);
  const timer = set.mock.results[index]!.value;
  await command("runs");
  expect(clear).toHaveBeenCalledWith(timer);
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(list).toHaveBeenCalledTimes(1);
  set.mockRestore();
  clear.mockRestore();
});
test("a filter change cancels a pending account retry and page restoration", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  await command("issues");
  await click(button("Load more"));
  expect(list.mock.lastCall?.[0]).toEqual({
    limit: 30,
    filter: { state: "open", sort: "updated" },
    cursor: "30",
  });
  await click(row(60));
  list.mockResolvedValueOnce(failed("sign in", "forge_signed_out"));
  await act(async () => goBack());
  const account = await forge.account({});
  const held = deferred<Outcome<Reply<"account">>>();
  vi.spyOn(forge, "account").mockReturnValueOnce(held.promise);
  await click(button("Check again"));
  list.mockClear();
  await change("Search", "navigation");
  await act(async () => held.resolve(account));
  expect(list).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(list).toHaveBeenCalledExactlyOnceWith({
    limit: 30,
    filter: { state: "open", sort: "updated", query: "navigation" },
  });
  await command("runs");
  await act(async () => goBack());
  expect(list).toHaveBeenCalledTimes(2);
});
test("refresh discards whole comments and cancels both outstanding comment reads", async () => {
  const { forge } = await opened();
  await click(within(region()).getByRole("tab", { name: "Activity" }));
  const expand = () => within(region()).getAllByText("Show the whole comment");
  await click(expand()[0]!);
  expect(region().textContent).toContain("Reply 1 in full");
  await click(button("Load more comments"));
  expect(region().querySelectorAll("article")).toHaveLength(100);
  await command("refresh");
  expect(region().querySelectorAll("article")).toHaveLength(50);
  expect(region().textContent).not.toContain("Reply 1 in full");
  await click(expand()[0]!);
  const held = deferred<Outcome<Reply<"comment">>>(),
    page = deferred<Outcome<Reply<"comments">>>();
  const full = await forge.comment({ id: "2" }),
    more = await forge.comments({ number: 1, cursor: "50" });
  vi.spyOn(forge, "comment").mockReturnValueOnce(held.promise);
  vi.spyOn(forge, "comments").mockReturnValueOnce(page.promise);
  await click(expand()[0]!);
  expect(region().textContent).toContain("Reply 1 in full");
  expect(expand()[0]?.closest("button")?.hasAttribute("disabled")).toBe(true);
  expect(expand()).toHaveLength(1);
  await click(button("Load more comments"));
  await command("refresh");
  await act(async () => {
    held.resolve(full);
    page.resolve(more);
  });
  expect(region().querySelectorAll("article")).toHaveLength(50);
  expect(region().textContent).not.toContain("in full");
  expect(expand()).toHaveLength(2);
});
test("a queued Start command rechecks directory membership, route and connection", async () => {
  const { source, forge } = await opened();
  const prepare = vi.spyOn(forge, "startText");
  const start = forgeActions()!.start!;
  const state = source.getState()!;
  vi.spyOn(source, "getState").mockReturnValueOnce({ ...state, projects: [] });
  start();
  vi.spyOn(source, "getConnection").mockReturnValueOnce({ source: "sample" });
  start();
  source.forMachine = () => createMockSource({ projects: [project("p1")], sessions: [] });
  start();
  delete source.forMachine;
  expect(prepare).not.toHaveBeenCalled();
});
test("an unmounted reader discards replies even when its project is still current", async () => {
  const forge = createMockForgeSource("p1");
  const unavailable = vi.fn();
  const { result, unmount } = renderHook(useRead, {
    wrapper: ({ children }) => (
      <ForgeContext.Provider
        value={{
          view: { kind: "forge", machine: "local", project: "p1", tab: "issues" },
          current: () => true,
          redirect: vi.fn(),
          forge,
          unavailable,
        }}
      >
        {children}
      </ForgeContext.Provider>
    ),
  });
  const held = deferred<Outcome<Reply<"issues">>>();
  act(() => result.current.read(() => held.promise, vi.fn()));
  unmount();
  await act(async () => held.resolve(failed("late", "not_on_forge")));
  expect(unavailable).not.toHaveBeenCalled();
});
test("two list refresh commands in the same turn start one read", async () => {
  const { forge } = setup();
  const list = vi.spyOn(forge, "pullRequests");
  await command("pullRequests");
  const refresh = forgeActions()!.refresh;
  await act(async () => {
    refresh();
    refresh();
  });
  expect(list).toHaveBeenCalledTimes(2);
});

test("list navigation carries only the item and repository and ignores shortcuts outside Forge", async () => {
  const { forge } = setup();
  const list = vi.spyOn(forge, "pullRequests");
  await command("pullRequests");
  const outside = screen.getByRole("button", { name: "Forge" });
  expect(fireEvent.keyDown(outside, { key: "F5" })).toBe(true);
  expect(fireEvent.keyDown(outside, { key: "f", ctrlKey: true })).toBe(true);
  expect(list).toHaveBeenCalledTimes(1);
  await click(row(100));
  expect(currentView(getHistory())).toEqual({
    kind: "forge",
    project: "p1",
    machine: "local",
    tab: "pullRequests",
    item: "100",
    repository: "example/p1",
  });
});
test("a queued command belongs to the exact history object even within one visit", async () => {
  const { forge } = await opened();
  const view = currentView(getHistory());
  const read = vi.spyOn(forge, "issue");
  vi.spyOn(history, "currentView").mockReturnValueOnce({ ...view });
  await act(async () => forgeActions()!.refresh());
  expect(read).not.toHaveBeenCalled();
});
test("an out-of-date start cannot even report a draft problem", async () => {
  const { source } = await opened();
  const start = forgeActions()!.start!;
  draft().update({ taking: "edit" });
  vi.spyOn(source, "getState").mockReturnValueOnce({ ...source.getState()!, projects: [] });
  act(() => start());
  expect(region().textContent).not.toContain("Finish editing");
});
test("readers check currency before, after and on retry, including stale retry controls", async () => {
  const forge = createMockForgeSource("p1");
  const current = vi.fn(() => false);
  const { result } = renderHook(useRead, {
    wrapper: ({ children }) => (
      <ForgeContext.Provider
        value={{
          forge,
          view: { kind: "forge", project: "p1", machine: "local", tab: "issues" },
          current,
          unavailable: vi.fn(),
          redirect: vi.fn(),
        }}
      >
        {children}
      </ForgeContext.Provider>
    ),
  });
  const held = deferred<Outcome<string>>();
  const request = vi.fn(() => held.promise);
  const accept = vi.fn();
  const read = () => result.current.read(request, accept);
  act(read);
  expect(request).not.toHaveBeenCalled();
  current.mockReturnValue(true);
  act(read);
  current.mockReturnValue(false);
  await act(async () => held.resolve(ok("late")));
  expect(accept).not.toHaveBeenCalled();
  current.mockReturnValue(true);
  request.mockResolvedValue(failed("failed"));
  await act(async () => read());
  const statusView = render(result.current.status);
  const retry = () => fireEvent.click(statusView.getByText("Try again"));
  await act(async () => {
    retry();
    retry();
  });
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => {
    retry();
  });
  expect(request).toHaveBeenCalledTimes(3);
});
test("Work on this offers fixing checks and answering reviews only when there are failures or open reviews", async () => {
  const { forge } = setup();
  const pull = forge.pullRequest.bind(forge);
  vi.spyOn(forge, "pullRequest").mockImplementation(async (params) => {
    const result = await pull(params);
    if (!result.ok || params.number !== 102) return result;
    return ok({ ...result.value, pullRequest: { ...result.value.pullRequest, threads: [] } });
  });
  await command("pullRequests");
  await click(row(102));
  await act(async () => fireEvent.click(button(/Work on this/)));
  const entries = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  expect(entries()).not.toContain("Fix the failing checks");
  expect(entries()).not.toContain("Answer the review comments");
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  await command("pullRequests");
  await click(row(101));
  await act(async () => fireEvent.click(button(/Work on this/)));
  expect(entries()).toContain("Fix the failing checks");
  expect(entries()).toContain("Answer the review comments");
});
test("rows are one Tab stop moved through with the arrow keys, and Escape on an item returns to the list", async () => {
  setup();
  await command("pullRequests");
  const rows = () => [...region().querySelectorAll<HTMLElement>("button[data-row]")];
  expect(rows().filter((r) => r.tabIndex === 0)).toHaveLength(1);
  act(() => rows()[0]!.focus());
  fireEvent.keyDown(rows()[0]!, { key: "ArrowDown" });
  expect(document.activeElement).toBe(rows()[1]);
  expect(rows()[1]!.tabIndex).toBe(0);
  fireEvent.keyDown(rows()[1]!, { key: "End" });
  expect(document.activeElement).toBe(rows().at(-1));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(document.activeElement).toBe(rows()[0]);
  const list = currentView(getHistory());
  await click(row(101));
  await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
  expect(currentView(getHistory())).toBe(list);
});
test("an unread pull request shows a dot until it is opened, and a server without markSeen is ignored", async () => {
  const { forge } = setup();
  const seen = vi.spyOn(forge, "markSeen");
  await click(screen.getByRole("button", { name: "Forge" }));
  const dot = (id: number) => row(id).querySelector("[data-unread]");
  expect(dot(112)).toBeTruthy();
  expect(dot(100)).toBeNull();
  expect(row(112).getAttribute("aria-label")).toContain("unread");
  seen.mockResolvedValueOnce(
    failed("This server cannot show the forge yet. Update the server.") as Outcome<
      Record<string, never>
    >,
  );
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await click(row(112));
  expect(seen).not.toHaveBeenCalled();
  focused.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(seen).toHaveBeenCalledExactlyOnceWith({ number: 112, updatedAt: expect.any(Number) });
  await act(async () => {
    goBack();
  });
  expect(dot(112)).toBeNull();
  expect(row(112).getAttribute("aria-label")).not.toContain("unread");
});

test("a failed mark as seen is tried again the next time the pull request is shown", async () => {
  const { forge } = setup();
  const seen = vi.spyOn(forge, "markSeen");
  seen.mockResolvedValueOnce(failed("Cannot reach the forge.") as Outcome<Record<string, never>>);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await click(screen.getByRole("button", { name: "Forge" }));
  await click(row(113));
  expect(seen).toHaveBeenCalledTimes(1);
  await act(async () => {
    goBack();
  });
  await click(row(113));
  expect(seen).toHaveBeenCalledTimes(2);
  await act(async () => {
    goBack();
  });
  await click(row(113));
  expect(seen).toHaveBeenCalledTimes(2);
});
