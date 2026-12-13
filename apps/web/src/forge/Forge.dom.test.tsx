import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { draftFor, newSessionKey } from "../composer/drafts";
import { currentView, getHistory, goBack, goForward } from "../history/history";
import { getMemory, remember } from "../new-session/memory";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openPalette, closePalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp, newSessionView } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { filterFor } from "./Filters";
import { accumulate } from "./List";
import { appendComments } from "./Item";
import type { Reply } from "./source";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const region = () => screen.getByRole("region", { name: "Forge" });
const button = (name: string | RegExp) => within(region()).getByRole("button", { name });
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
  expect(document.activeElement?.textContent).toContain("checks pending");
  expect(detail).not.toHaveBeenCalled();
  expect(commandById("forge.external").available()).toBe(true);
  expect(commandById("forge.start").available()).toBe(false);
  await click(button(/Linked to a session.*Session s/));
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
  for (const pullRequest of ["0", "-1", "1.2", "2147483648"])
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
  await click(button(/^#7 /));
  expect(region().textContent).toContain("completed");
  await click(button(/^#1 /));
  expect(region().textContent).toContain("120 comments");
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
  for (const message of ["Sign in", "Missing", "Not yet"]) {
    expect(region().textContent).toContain(message);
    expect(list).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
  }
  expect(account).toHaveBeenLastCalledWith({ refresh: true });
  expect(row(1)).toBeTruthy();
  list.mockResolvedValueOnce(failed("**Wait**\u202e", "forge_rate_limited"));
  await command("refresh");
  expect(row(1)).toBeTruthy();
  expect(region().textContent).toContain("**Wait**");
  list.mockResolvedValueOnce(failed("No remote", "not_on_forge"));
  await click(button("Try again"));
  expect(region().textContent).toContain("No remote");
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
test("run summaries use the run id, reject unsafe links and fetch detail only on refresh", async () => {
  const { forge } = setup();
  const runs = await forge.runs({ limit: 1 });
  if (!runs.ok) throw Error();
  runs.value.items[0]!.url = "javascript:alert(1)";
  vi.spyOn(forge, "runs").mockResolvedValueOnce(runs);
  const run = vi.spyOn(forge, "run");
  await command("runs");
  await click(row(1001));
  expect(run).not.toHaveBeenCalled();
  expect(commandById("forge.external").available()).toBe(false);
  expect(within(region()).queryByRole("link")).toBeNull();
  await command("refresh");
  expect(run).toHaveBeenCalledExactlyOnceWith({ run: "1001", refresh: true });
  const open = vi.spyOn(window, "open").mockReturnValue(null);
  await command("external");
  expect(open).toHaveBeenCalledWith(
    "https://github.com/example/p1/actions/runs/1001",
    "_blank",
    "noopener,noreferrer",
  );
});
test("invalid comment cursor restarts at the issue and only the first 500 are held", async () => {
  const { forge } = await opened();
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
        next: String(n),
      }),
    );
  const more = () => click(within(region()).getByText("Load more comments"));
  await more();
  expect(detail).toHaveBeenCalledExactlyOnceWith({ number: 1, refresh: true });
  for (let i = 0; i < 9; i++) await more();
  expect(comments).toHaveBeenCalledTimes(10);
  expect(region().querySelectorAll("article")).toHaveLength(500);
  expect(region().textContent).toContain("Showing the first 500 comments.");
  expect(within(region()).queryByText("Load more comments")).toBeNull();
});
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
  await click(button("Try again"));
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
  expect(region().textContent).toContain("No projects");
  expect(bind).not.toHaveBeenCalled();
});
test("refreshing the pull summary does not expose its conversation or offer a proposal", async () => {
  const { forge } = setup();
  const detail = vi.spyOn(forge, "pullRequest");
  await command("pullRequests");
  await click(row(100));
  await command("refresh");
  expect(detail).toHaveBeenCalledExactlyOnceWith({ number: 100, refresh: true });
  expect(region().textContent).not.toContain("Send this now");
  expect(region().textContent).not.toContain("Start session");
  expect(commandById("forge.start").available()).toBe(false);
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
      branch: "topic",
      base: null,
    },
  });
  await command("start");
  expect(getMemory().project).toBe("p1");
  expect(getMemory().choice).toBeUndefined();
});
