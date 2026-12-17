import { act, fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, expect, test, vi } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack } from "../history/history";
import { getMemory } from "../new-session/memory";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { openPalette, closePalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp, newSessionView } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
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
function setup() {
  const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
  const forge = createMockForgeSource("p1", "s");
  source.forge = () => forge;
  const send = vi.spyOn(source, "startSession");
  const retain = vi.spyOn(source, "retain");
  renderApp({ source });
  return { source, forge, send, retain };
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
test("filters for issues are scoped to the tab", async () => {
  const { forge } = setup();
  const list = vi.spyOn(forge, "issues");
  const choices = vi.spyOn(forge, "choices");
  await command("issues");
  await click(button("Filters"));
  expect(choices).toHaveBeenCalledTimes(1);
  await change("Author", "outside");
  expect(list.mock.lastCall?.[0].filter).toMatchObject({ author: "outside" });
  await change("Label 5", "bug");
  expect(list.mock.lastCall?.[0].filter).toMatchObject({ labels: ["bug"] });
  await command("runs");
  await command("issues");
  expect(list.mock.lastCall?.[0].filter).toMatchObject({ author: "outside" });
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
test("a capped page shows the result limit", async () => {
  const { forge } = setup();
  const first = await forge.issues({ limit: 1 });
  if (!first.ok) throw Error();
  vi.spyOn(forge, "issues").mockResolvedValue(
    ok({ ...first.value, unreadable: 966, capped: true, next: null }),
  );
  await command("issues");
  expect(region().textContent).toContain("966 unreadable");
  expect(region().textContent).toContain("Only the first 1,000 results");
  expect(within(region()).queryByText("Load more")).toBeNull();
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
test("Work on this offers only fitting requests and fills the new session with the chosen one and a worktree on the branch", async () => {
  const { forge, send } = setup();
  const pull = forge.pullRequest.bind(forge);
  vi.spyOn(forge, "pullRequest").mockImplementation(async (params) => {
    const result = await pull(params);
    if (!result.ok || params.number !== 102) return result;
    return ok({ ...result.value, pullRequest: { ...result.value.pullRequest, threads: [] } });
  });
  const entries = () => screen.getAllByRole("menuitem").map((item) => item.textContent);
  await command("pullRequests");
  await click(row(102));
  await click(button(/Work on this/));
  expect(entries()).not.toContain("Fix the failing checks");
  expect(entries()).not.toContain("Answer the review comments");
  await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
  await command("pullRequests");
  await click(row(101));
  await click(button(/Work on this/));
  expect(entries()).toContain("Fix the failing checks");
  expect(entries()).toContain("Answer the review comments");
  await click(screen.getByRole("menuitem", { name: "Review this pull request" }));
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
