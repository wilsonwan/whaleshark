import { act, fireEvent, screen, within, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, onTestFinished, expect, test, vi, describe } from "vite-plus/test";
import { commandById, runCommand } from "../commands/registry";
import { currentView, getHistory, goBack, showView } from "../history/history";
import { getMemory } from "../new-session/memory";
import { createMockSource } from "../sessions/mock";
import { agentItem } from "../test/timeline";
import { friendsSource, missionId } from "../test/missions";
import { openSession, repositoryOf } from "../test/git";
import { failed, ok, type Outcome, type ConnectionStatus } from "../sessions";
import { openPalette, closePalette } from "../shell/overlays";
import { deferred } from "../test/agents";
import { createMockGitSource, renderApp, newSessionView } from "../test/app";
import { project, session } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { readProjectPage } from "./all-reads";
import { filterFor } from "./Filters";
import { accumulate } from "./List";
import { appendComments } from "./Comments";
import type { Reply, ForgeSource } from "./source";
import { showEverythingInForge, workOnThis, actionButton, forgeColumn } from "../test/forge";
import { fakeSignIn, signInFrom } from "../test/sign-in";
import { draftFor, newSessionKey } from "../composer/drafts";
import { createMachinesStore } from "../machines/store";
import { mergedSource } from "../sessions/merged-source";
import { connectedState, fakeMachines, forgeId, localSummary, sshSummary } from "../test/machines";
import { eligible, openForge } from "./navigation";
import { folder } from "../sessions/mock-folders";
import { forgetAllProjectsAnswers } from "./AllList";
import { reviewCountEveryMs } from "./review-count";
import { defaultFields, rememberShow, showOf, showsFor, withShow } from "./show";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { restoreRealTimers } from "../test/timers";

test("Forge leaves out sessions without a folder, even alongside a folder of that name", () => {
  const real = project("p", "Without a folder");
  const source = createMockSource({
    projects: [real, { ...project("q", "Without a folder"), withoutFolder: true }],
    sessions: [],
  });
  expect(eligible(source.getState())).toEqual([real]);
});

describe("lists, search and items", () => {
  beforeEach(showEverythingInForge);

  const answerUrl = "https://www.github.com/EXAMPLE/P1/pull/101/?diff=1#files";
  function renderAnswer(source: ReturnType<typeof createMockSource>, id: string) {
    source.write(id, agentItem(1, "[Inspect](" + answerUrl + ")"));
    const forge = createMockForgeSource("p1", id);
    source.forge = () => forge;
    const git = createMockGitSource({
      repositories: {
        [id]: repositoryOf({ destination: { forge: "github", owner: "example", name: "p1" } }),
      },
    });
    const { user } = renderApp({ source, git });
    return { forge, user };
  }
  async function answer() {
    const source = createMockSource({ projects: [project("p1")], sessions: [session("s")] });
    const { forge, user } = renderAnswer(source, "s");
    await openSession("s");
    const link = await screen.findByRole("link", { name: "Inspect" });
    return { forge, user, link };
  }

  const page = { kind: "mission", machine: "local", id: missionId } as const;
  test.each([
    { from: "coordinator chat", id: "chat", place: page },
    { from: "open thread", id: "laptop", place: { ...page, thread: "laptop".padEnd(22, "_") } },
  ])("Back from a pull request restores the project's $from", async ({ id, place }) => {
    const { user } = renderAnswer(friendsSource(), id);
    act(() => showView(place));
    await user.click(await screen.findByRole("link", { name: "Inspect" }));
    await screen.findByRole("heading", { name: "Update the sidebar 101" });
    act(goBack);
    expect(currentView(getHistory())).toEqual(place);
    await screen.findByRole("link", { name: "Inspect" });
  });

  test("an unlinked answer pull returns to its conversation after signing in and retrying", async () => {
    const { forge, user, link } = await answer();
    const get = vi
      .spyOn(forge, "pullRequest")
      .mockResolvedValueOnce(failed("Sign in", "forge_signed_out"));
    await user.click(link);
    await screen.findByText(/GitHub is not signed in/);
    expect(currentView(getHistory())).toMatchObject({
      kind: "forge",
      project: "p1",
      machine: "local",
      tab: "pullRequests",
      item: "101",
      repository: "example/p1",
    });
    expect(screen.getByText("Pull request #101")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open on GitHub" }).getAttribute("href")).toBe(
      answerUrl,
    );
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "Update the sidebar 101" });
    expect(get).toHaveBeenCalledWith(expect.objectContaining({ number: 101 }));
    act(() => goBack());
    await screen.findByRole("link", { name: "Inspect" });
  });
  test.each(["Next pull", "Related issue"])(
    "opening %s leaves the answer link with its original pull request",
    async (title) => {
      const { forge, user, link } = await answer();
      const reply = await forge.pullRequest({ number: 101 });
      if (!reply.ok) throw new Error(reply.failure.message);
      reply.value.pullRequest.chain = [
        { number: 101, title: "Original pull", state: "open" },
        { number: 102, title: "Next pull", state: "open" },
      ];
      reply.value.pullRequest.closesIssues = [{ number: 7, title: "Related issue", state: "open" }];
      const failure = failed<never>("Cannot read the related item.", "forge_failed");
      vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(reply).mockResolvedValue(failure);
      vi.spyOn(forge, "issue").mockResolvedValue(failure);
      await user.click(link);
      await user.click(await screen.findByRole("button", { name: new RegExp(title) }));
      await screen.findByText("Cannot read the related item.");
      expect(screen.queryByRole("link", { name: "Open on GitHub" })).toBeNull();
      expect(screen.getByRole("heading", { name: "Item unavailable" })).toBeTruthy();
    },
  );
  test("a different repository cannot supply the answer's numbered pull", async () => {
    const { forge, user, link } = await answer();
    const reply = await forge.pullRequest({ number: 101 });
    if (!reply.ok) throw new Error(reply.failure.message);
    vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(
      ok({ ...reply.value, repository: { ...reply.value.repository, name: "other" } }),
    );
    await user.click(link);
    await screen.findByText(/Could not match this item/);
    expect(screen.queryByRole("heading", { name: "Update the sidebar 101" })).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  afterEach(() => {
    restoreRealTimers();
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
      fireEvent.change(screen.getByLabelText(name, { selector: "input" }), { target: { value } });
    });
  };
  const addLabel = async (name: string) => {
    await change("Labels", name);
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText("Labels", { selector: "input" }), { key: "Enter" });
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
  test("a folder drops an issue when its close finishes after returning to Mine", async () => {
    rememberShow("issues", "mine");
    const { forge } = setup();
    const pending = deferred<void>();
    const close = forge.setIssueState;
    vi.spyOn(forge, "setIssueState").mockImplementationOnce(async (params) => {
      await pending.promise;
      return close(params);
    });
    await command("issues");
    await click(row(2));
    await click(actionButton(forgeColumn(), "Close"));
    await click(actionButton(forgeColumn(), "Close issue"));
    await click(within(screen.getByRole("dialog")).getByText("Confirm"));
    await act(async () => {
      goBack();
    });
    expect(row(2)).toBeTruthy();
    await act(async () => pending.resolve());
    expect(row(2)).toBeNull();
  });

  test("the shell, scoped commands, overlays, summary, session link and history focus", async () => {
    const { forge, retain } = setup();
    const list = vi.spyOn(forge, "pullRequests");
    const detail = vi.spyOn(forge, "pullRequest");
    const outside = screen.getByRole("button", { name: "Forge" });
    expect(fireEvent.keyDown(outside, { key: "F5" })).toBe(true);
    expect(fireEvent.keyDown(outside, { key: "f", ctrlKey: true })).toBe(true);
    await click(outside);
    expect(document.activeElement).toBe(within(region()).getByRole("list", { name: /^PRs/ }));
    expect(within(region()).getByRole("group", { name: "Forge lists" })).toBeTruthy();
    expect(list.mock.calls.map(([params]) => params?.filter)).toEqual([
      { state: "open", sort: "updated" },
      { state: "all", sort: "updated" },
      { state: "open", sort: "updated", author: "@me" },
    ]);
    list.mockClear();
    expect(detail).not.toHaveBeenCalled();
    fireEvent.keyDown(row(100), { key: "f", ctrlKey: true });
    expect(document.activeElement).toBe(within(region()).getByLabelText("Search"));
    fireEvent.keyDown(row(100), { key: "F5", repeat: true });
    const behind = row(100);
    act(() => openPalette());
    fireEvent.keyDown(behind, { key: "F5" });
    act(() => closePalette());
    expect(list).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(row(100), { key: "F5" });
    });
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ refresh: true }));
    await click(row(100));
    expect(document.activeElement?.textContent).toContain("Update the sidebar 100");
    expect(detail).toHaveBeenCalledExactlyOnceWith({ number: 100, refresh: true });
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
    list.mockClear();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await change("Search", "is:");
    await change("Search", "is:private");
    await act(async () => {
      writeSavedSetting("keyboard.shortcuts", { "layout.sidebar": "Ctrl+Shift+Enter" });
      fireEvent.keyDown(within(region()).getByLabelText("Search"), {
        key: "Enter",
        ctrlKey: true,
        shiftKey: true,
      });
    });
    await act(() => vi.advanceTimersByTimeAsync(399));
    expect(list).not.toHaveBeenCalled();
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
    expect(list).toHaveBeenCalledTimes(3);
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
    await addLabel("bug");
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
  test("Escape in the search clears it at once, and leaves an empty one alone", async () => {
    const { forge } = setup();
    const list = vi.spyOn(forge, "issues");
    await command("issues");
    const search = within(region()).getByLabelText<HTMLInputElement>("Search");
    await change("Search", "sidebar");
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    expect(search.value).toBe("sidebar");
    list.mockClear();
    let passedOn = true;
    await act(async () => {
      passedOn = fireEvent.keyDown(search, { key: "Escape" });
    });
    expect(passedOn).toBe(false);
    expect(search.value).toBe("");
    expect(list).toHaveBeenCalledOnce();
    expect(list.mock.lastCall?.[0].filter?.query).toBeFalsy();
    expect(fireEvent.keyDown(search, { key: "Escape" })).toBe(true);
    expect(list).toHaveBeenCalledOnce();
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
      "GitHub's tool is missing on",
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
    expect(within(region()).queryByRole("group", { name: "Forge lists" })).toBeNull();
    expect(within(region()).getByLabelText("Folder")).toBeTruthy();
  });
  test("the sign-in opens where the server offers it, and the list loads afterwards", async () => {
    const { forge, source } = setup();
    const signIn = fakeSignIn();
    source.forgeSignIn = () => signIn;
    const list = vi
      .spyOn(forge, "issues")
      .mockResolvedValueOnce(failed("Sign in", "forge_signed_out"));
    await command("issues");
    expect(region().textContent).not.toContain("gh auth login");
    await signInFrom(region, signIn);
    await waitFor(() => expect(row(1)).toBeTruthy());
    expect(list.mock.calls.filter(([params]) => params?.filter?.state === "open")).toHaveLength(3);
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
    expect(region().textContent).not.toContain("966 unreadable");
    await click(button("Filters"));
    expect(document.body.textContent).toContain("966 unreadable");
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
    const related = within(forgeColumn("detail")).getAllByRole("button", { name: /^#\d+ / });
    expect(related).toHaveLength(50);
    expect(related[0]?.querySelector(mark)).toBeTruthy();
    expect(related[0]?.textContent).toContain("**hidden**");
    await click(within(region()).getByRole("tab", { name: "Activity" }));
    const article = forgeColumn("detail").querySelector("article")!;
    expect(article.querySelector("p")?.querySelector(mark)).toBeTruthy();
    expect(article.querySelector("p")?.textContent).toContain("**hidden**");
    expect(article.querySelector("strong")?.textContent).toBe("hidden");
    expect(article.querySelectorAll(mark)).toHaveLength(2);
  });
  test("Fix with an agent asks before it replaces a message, and starts nothing by itself", async () => {
    const { send } = setup();
    await command("pullRequests");
    await click(row(101));
    await workOnThis("Review this pull request");
    await command("pullRequests");
    await click(row(101));
    await click(button("Fix with an agent"));
    await click(within(screen.getByRole("dialog")).getByText("Cancel"));
    const message = () => newSessionView()?.querySelector("textarea")?.value;
    await click(button("Fix with an agent"));
    await click(within(screen.getByRole("dialog")).getByText("Replace"));
    expect(message()).toMatch(/^Fix the failing checks on this pull request\./);
    expect(send).not.toHaveBeenCalled();
  });
  test.each([
    { fromFork: false, remote: "team" },
    { fromFork: true, remote: "team" },
    { fromFork: undefined, remote: "team" },
    { fromFork: true, remote: "team$west" },
  ])("Work on this uses $remote with fromFork $fromFork", async ({ fromFork, remote }) => {
    const { forge } = setup();
    const reply = await forge.pullRequest({ number: 101 });
    if (!reply.ok) throw Error();
    const { repository, pullRequest } = reply.value;
    vi.spyOn(forge, "pullRequest").mockResolvedValue(
      ok({ repository, pullRequest: { ...pullRequest, fromFork } }),
    );
    const start = vi.spyOn(forge, "startText").mockResolvedValue(ok({ text: "Review", remote }));
    await command("pullRequests");
    await click(row(101));
    await workOnThis("Review this pull request");
    expect(start).toHaveBeenCalledWith({ kind: "pullRequest", number: 101, repository });
    expect(draftFor(newSessionKey, "local").read().from?.source).toMatchObject({
      owner: repository.owner,
      name: repository.name,
      remote,
      base: pullRequest.base,
    });
    expect(getMemory().choice?.base).toMatchObject({
      remote,
      branch: fromFork === false ? pullRequest.head : pullRequest.base,
    });
    const text = newSessionView()?.querySelector("textarea")?.value;
    if (fromFork === false) expect(text).not.toContain("git fetch");
    else if (remote === "team") expect(text).toContain("git fetch team pull/101/head");
    else expect(text).toContain('from remote "team$west" using ref refs/pull/101/head');
  });
  test("a missing pull remote leaves the draft and worktree choice alone", async () => {
    const { forge, send } = setup();
    const message = "No Git remote in this folder fetches from example/p1.";
    vi.spyOn(forge, "startText").mockResolvedValue(failed(message, "no_remote"));
    await command("pullRequests");
    await click(row(101));
    const before = getMemory().choice;
    const draft = draftFor(newSessionKey, "local");
    const revision = draft.revision;
    await workOnThis("Review this pull request");
    expect(screen.getByText(message)).toBeTruthy();
    expect(getMemory().choice).toBe(before);
    expect(draft.revision).toBe(revision);
    expect(send).not.toHaveBeenCalled();
  });
  test("Work on this skips fixing checks that only need approval", async () => {
    const { forge } = setup();
    const result = await forge.pullRequest({ number: 101 });
    if (!result.ok) throw Error();
    const { checks } = result.value.pullRequest;
    checks.held = checks.counts.failed;
    vi.spyOn(forge, "pullRequest").mockResolvedValue(result);
    await command("pullRequests");
    await click(row(101));
    await click(button(/Work on this/));
    expect(screen.queryByRole("menuitem", { name: "Fix the failing checks" })).toBeNull();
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
  test("the list stays beside the item, says what the item's page read and is not read again for another item", async () => {
    const { forge } = setup();
    await command("pullRequests");
    const list = vi.spyOn(forge, "pullRequests");
    const read = await forge.pullRequest({ number: 101 });
    if (!read.ok) throw Error();
    Object.assign(read.value.pullRequest, { state: "merged", title: "Merged meanwhile" });
    vi.spyOn(forge, "pullRequest").mockResolvedValueOnce(read);
    const before = row(101);
    await click(before);
    expect(row(101)).toBe(before);
    expect(before.getAttribute("aria-current")).toBe("true");
    expect(before.getAttribute("aria-label")).toMatch(/^#101 · Merged meanwhile · merged/);
    expect(before.closest("ul")!.textContent).toContain("Merged and closed");
    await click(row(102));
    expect(row(102).getAttribute("aria-current")).toBe("true");
    expect(before.hasAttribute("aria-current")).toBe(false);
    expect(list).not.toHaveBeenCalled();
    await act(async () => fireEvent.keyDown(row(102), { key: "Escape" }));
    expect(currentView(getHistory())).not.toHaveProperty("item");
    expect(document.activeElement).toBe(row(102));
    expect(region().textContent).toContain("Choose a pull request to see it here");
    expect(list).toHaveBeenCalledTimes(1);
  });
  test("with an item open, F5 and Ctrl+F go to the list where the focus is in it", async () => {
    const { forge } = setup();
    await command("pullRequests");
    await click(row(100));
    const list = vi.spyOn(forge, "pullRequests");
    const detail = vi.spyOn(forge, "pullRequest");
    const press = (key: string, ctrlKey = false) =>
      act(async () => {
        fireEvent.keyDown(document.activeElement!, { key, ctrlKey });
      });
    await press("F5");
    expect([list.mock.calls.length, detail.mock.calls.length]).toEqual([0, 1]);
    act(() => row(100).focus());
    await press("F5");
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true }));
    expect(detail).toHaveBeenCalledTimes(1);
    await press("f", true);
    expect(document.activeElement).toBe(within(region()).getByLabelText("Search"));
  });
  test("a pull filter looks past an empty branch page for matches", async () => {
    const { forge } = setup();
    const runs = await forge.runs({ limit: 1 });
    if (!runs.ok) throw Error();
    await command("runs");
    await click(button("Filters"));
    const list = vi
      .spyOn(forge, "runs")
      .mockResolvedValueOnce(ok({ ...runs.value, items: [], next: "more", total: 0 }))
      .mockResolvedValueOnce(ok({ ...runs.value, next: null, total: 1 }));
    await change("Pull request number", "100");
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.queryByText("No matching runs.")).toBeNull();
    expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: "more" }));
    expect(row(1001)).toBeTruthy();
  });

  test("run filters cannot be kept", async () => {
    setup();
    await command("issues");
    await click(button("Filters"));
    expect(screen.getByText("Keep these filters")).toBeTruthy();
    await command("runs");
    await click(button("Filters"));
    expect(screen.getByLabelText("Branch", { selector: "input" })).toBeTruthy();
    expect(screen.queryByText("Keep these filters")).toBeNull();
  });

  test("a name must be new and an oversized setting leaves earlier filters alone", async () => {
    const items = Array.from({ length: 16 }, (_, i) => ({
      name: "Work " + i,
      filter: { labels: Array<string>(5).fill("🌱".repeat(99)) },
    }));
    writeSavedSetting("forge.issueFilters", items);
    setup();
    await command("issues");
    await click(button("Filters"));
    await addLabel("🌱".repeat(100));
    await click(screen.getByText("Keep these filters"));
    const save = screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
    expect(save.disabled).toBe(true);
    await change("Name", "Work 0");
    expect(save.disabled).toBe(true);
    await change("Name", "Today");
    await click(save);
    expect(screen.getByText("No room for these filters.")).toBeTruthy();
    expect(readSavedSetting("forge.issueFilters")).toEqual(items);
  });

  test("keep, rename, change, remove and undo an issue filter", async () => {
    const { forge } = setup();
    const list = vi.spyOn(forge, "issues");
    const press = (name: string) => click(screen.getByRole("button", { name }));
    await command("issues");
    await click(button("Filters"));
    await addLabel("missing here");
    await press("Keep these filters");
    await change("Name", " First ");
    await press("Save");
    await press("More for First");
    await press("Rename");
    await change("Name", "Morning");
    await press("Save");
    await addLabel("also missing");
    await press("More for Morning");
    await press("Use current filters");
    await press("More for Morning");
    await press("Remove");
    expect(readSavedSetting("forge.issueFilters")).toEqual([]);
    await press("Undo");
    await change("Author", "Me");
    await press("Morning");
    expect(list.mock.lastCall?.[0].filter).toEqual({
      state: "open",
      sort: "updated",
      labels: ["missing here", "also missing"],
    });
    expect(await screen.findByText("No matching issues.")).toBeTruthy();
    expect(readSavedSetting("forge.pullRequestFilters")).toEqual([]);
  });

  test("twenty pull request filters from another device restore search, sort and draft", async () => {
    const filter = {
      state: "merged",
      query: "book",
      draft: false,
      sort: "comments",
      labels: ["missing"],
    } as const;
    writeSavedSetting(
      "forge.pullRequestFilters",
      Array.from({ length: 20 }, (_, index) => ({
        name: "Kept " + index,
        filter: { ...filter, labels: [...filter.labels] },
      })),
    );
    const { forge } = setup();
    const list = vi.spyOn(forge, "pullRequests");
    await click(screen.getByRole("button", { name: "Forge" }));
    await click(button("Filters"));
    expect(screen.queryByText("Keep these filters")).toBeNull();
    await click(screen.getByText("Kept 19"));
    expect(list.mock.lastCall?.[0].filter).toEqual(filter);
    expect(within(region()).getByLabelText<HTMLInputElement>("Search").value).toBe("book");
  });

  test("Me and None are the words for yourself and nobody, and five labels are the most", async () => {
    const { forge } = setup();
    await command("issues");
    const list = vi.spyOn(forge, "issues");
    await click(button("Filters"));
    await change("Author", "Me");
    await change("Assignee", "None");
    for (const name of ["a", "b", "c", "d", "e"]) await addLabel(name);
    expect(list.mock.lastCall?.[0].filter).toMatchObject({
      author: "@me",
      assignee: "none",
      labels: ["a", "b", "c", "d", "e"],
    });
    const labels = screen.getByLabelText<HTMLInputElement>("Labels", { selector: "input" });
    expect(labels.disabled).toBe(true);
    await click(screen.getByRole("button", { name: "Remove b" }));
    expect(labels.disabled).toBe(false);
    expect(list.mock.lastCall?.[0].filter).toMatchObject({ labels: ["a", "c", "d", "e"] });
  });
  test("a filter that is on stands below the search until it is cleared", async () => {
    const { forge } = setup();
    await command("issues");
    const list = vi.spyOn(forge, "issues");
    await click(button("Filters"));
    await change("Author", "outside");
    await addLabel("bug");
    await act(async () => fireEvent.keyDown(document.activeElement!, { key: "Escape" }));
    expect(button("Filters").getAttribute("aria-description")).toBe("2 on");
    await click(button("Clear filter: Author: outside"));
    expect(list.mock.lastCall?.[0].filter).toEqual({
      state: "open",
      sort: "updated",
      labels: ["bug"],
    });
    await click(button("Clear filter: Label: bug"));
    expect(within(region()).queryByRole("group", { name: "Filters on" })).toBeNull();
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
});

describe("machines and routes", () => {
  beforeEach(showEverythingInForge);

  const raw = "same/project";
  const remote = sshSummary(forgeId, "Build", connectedState(1, "1", [], forgeId), {
    selection: 1,
  });
  const local = localSummary();
  const whole = forgeId + "/" + raw;
  const cleanup: Array<() => void> = [];
  afterEach(() => {
    for (const close of cleanup.splice(0)) close();
    restoreRealTimers();
  });
  function part(id: string) {
    const source = createMockSource({
      projects: [project(raw)],
      sessions: [session("same/id", { title: "Archived " + id, project: raw, archivedAt: 1 })],
    });
    const forge = createMockForgeSource(raw, "same/id");
    const bind = vi.fn(() => forge);
    source.forge = bind;
    const listeners = new Set<() => void>();
    const connected = (n: number, features: string[] = []): ConnectionStatus => ({
      source: "server",
      state: connectedState(n, "1", features, id),
      machine: id,
      live: true,
      tooOld: false,
    });
    let connection = connected(1);
    source.getConnection = () => connection;
    source.subscribeConnection = (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    function change(n: number, features: string[] = []) {
      connection = n
        ? connected(n, features)
        : {
            source: "server",
            state: {
              state: "unavailable",
              machine: id,
              socket: "",
              connectedBefore: true,
              message: "Offline",
            },
            machine: id,
            live: false,
            tooOld: false,
          };
      for (const fn of listeners) fn();
    }
    return { source, forge, bind, change };
  }
  async function start() {
    vi.useFakeTimers();
    const machines = fakeMachines([local, remote]);
    const store = createMachinesStore(machines.part);
    const here = part("local"),
      there = part(forgeId);
    const merged = mergedSource(store, (row) => (row.id === "local" ? here.source : there.source));
    cleanup.push(store.start(), merged.close);
    await vi.advanceTimersByTimeAsync(1);
    const app = renderApp({ source: merged.root });
    cleanup.unshift(app.unmount);
    await act(() => vi.advanceTimersByTimeAsync(1));
    here.bind.mockClear();
    there.bind.mockClear();
    return { here, there, machines, merged };
  }
  const tick = () => act(() => vi.advanceTimersByTimeAsync(101));
  const region = () => screen.getByRole("region", { name: "Forge" });
  const click = async (el: HTMLElement) => {
    await act(async () => {
      fireEvent.click(el);
    });
  };
  const issue = () => region().querySelector<HTMLElement>('[data-row="1"]')!;

  test("opening the same pull on two machines marks it seen once on each", async () => {
    const { here, there } = await start();
    const a = vi.spyOn(here.forge, "markSeen");
    const b = vi.spyOn(there.forge, "markSeen");
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    cleanup.push(() => focus.mockRestore());
    const view = {
      kind: "forge",
      project: whole,
      machine: forgeId,
      tab: "pullRequests",
      item: "123",
    } as const;
    await act(async () => showView(view));
    expect(b).toHaveBeenCalledTimes(1);
    await act(async () => showView({ ...view, project: "local/" + raw, machine: "local" }));
    expect(a.mock.calls).toEqual(b.mock.calls);
    await act(async () => showView(view));
    expect(b).toHaveBeenCalledTimes(1);
  });

  test("a server without kept filters still offers the usual filters", async () => {
    const { there } = await start();
    await act(async () =>
      showView({ kind: "forge", project: whole, machine: forgeId, tab: "issues" }),
    );
    await tick();
    await click(within(region()).getByRole("button", { name: "Filters" }));
    expect(screen.getByRole("combobox", { name: "Sort" })).toBeTruthy();
    expect(screen.queryByText("Keep these filters")).toBeNull();
    await click(within(region()).getByRole("button", { name: "Filters" }));
    act(() => there.change(2, ["kept-filters"]));
    await tick();
    await click(within(region()).getByRole("button", { name: "Filters" }));
    expect(screen.getByText("Keep these filters")).toBeTruthy();
  });

  test("All folders offers kept filters when only a listed remote supports them", async () => {
    const { there, machines } = await start();
    act(() => {
      there.change(2, ["kept-filters"]);
      machines.set([local, { ...remote, selection: undefined }]);
    });
    await tick();
    await act(async () =>
      showView({ kind: "forge", project: "", machine: "", tab: "issues", all: "chosen" }),
    );
    await tick();
    await click(within(region()).getByRole("button", { name: "Filters" }));
    expect(screen.getByText("Keep these filters")).toBeTruthy();
  });

  test("the fixed project survives machine filtering, archived links use their own route and the last chosen project wins", async () => {
    const { here, there, machines } = await start();
    await act(async () =>
      showView({ kind: "forge", project: whole, machine: forgeId, tab: "pullRequests" }),
    );
    expect(there.bind).toHaveBeenCalledWith(raw);
    expect(here.bind).not.toHaveBeenCalled();
    await tick();
    await click(region().querySelector<HTMLElement>('[data-row="100"]')!);
    await tick();
    const link = within(region()).getByRole("button", { name: /Archived/ });
    expect(link.textContent).toContain(forgeId);
    await act(async () =>
      machines.set([
        { ...local, selection: 1 },
        { ...remote, selection: undefined },
      ]),
    );
    expect(currentView(getHistory())).toMatchObject({ project: whole });
    await click(link);
    expect(currentView(getHistory())).toEqual({ kind: "session", id: forgeId + "/same/id" });
    await act(async () => openForge("issues"));
    expect(currentView(getHistory())).toMatchObject({ project: "local/" + raw });
    await act(async () => machines.set([local, { ...remote, selection: undefined }]));
    await act(async () => showView({ kind: "new" }));
    await act(async () => openForge("issues"));
    expect(currentView(getHistory())).toMatchObject({ project: "local/" + raw });
    await act(async () =>
      showView({ kind: "forge", project: whole, machine: forgeId, tab: "issues" }),
    );
    await click(issue());
    await workOnThis();
    expect(getMemory()).toMatchObject({ machine: forgeId, project: whole });
    expect(newSessionView()?.querySelector("textarea")?.value).toContain("~~~forge-quote");
    expect(draftFor(newSessionKey, "local").read().text).toBe("");
    expect(machines.mocks.connect).not.toHaveBeenCalled();
  });
  test("an outdated connected server asks for an update without reading", async () => {
    const { there } = await start();
    const status = there.source.getConnection();
    if (status.source !== "server") throw Error();
    there.source.getConnection = vi.fn().mockReturnValue({ ...status, tooOld: true, live: false });
    await act(async () => openForge("issues"));
    expect(region().textContent).toContain("The server needs an update");
    expect(there.bind).not.toHaveBeenCalled();
  });
  test("a connection change cannot replay a comment or attach it to the same raw id on another machine", async () => {
    const { here, there } = await start();
    const held = deferred<Outcome<Reply<"addComment">>>();
    const send = vi.spyOn(there.forge, "addComment").mockReturnValueOnce(held.promise);
    const localSend = vi.spyOn(here.forge, "addComment");
    const view = {
      kind: "forge",
      project: whole,
      machine: forgeId,
      tab: "issues",
      item: "2",
    } as const;
    await act(async () => showView(view));
    const comment = () => click(within(region()).getByText("Comment"));
    await comment();
    fireEvent.change(within(region()).getByLabelText("Comment"), {
      target: { value: "remote only" },
    });
    await click(within(region()).getByText("Post comment"));
    expect(send).toHaveBeenCalledTimes(1);
    await act(async () => there.change(0));
    await tick();
    await act(async () => showView({ ...view, project: "local/" + raw, machine: "local" }));
    await comment();
    expect(within(region()).getByLabelText<HTMLTextAreaElement>("Comment").value).toBe("");
    await act(async () => held.resolve(failed("old result")));
    expect(region().textContent).not.toContain("old result");
    act(() => there.change(2));
    await tick();
    await act(async () => showView({ ...view }));
    await comment();
    expect(within(region()).getByLabelText<HTMLTextAreaElement>("Comment").value).toBe(
      "remote only",
    );
    expect(send).toHaveBeenCalledTimes(1);
    expect(localSend).not.toHaveBeenCalled();
  });

  test("watch uses the raw id on the detail machine even when another machine is selected", async () => {
    const { here, there, machines } = await start();
    const id = "same/id";
    const pullRequest = {
      number: 100,
      state: "open",
      checks: "none",
      pending: 0,
      failed: 0,
      watch: null,
    } as const;
    for (const part of [here, there])
      part.source.put({ sessions: [session(id, { project: raw, title: "Shared", pullRequest })] });
    const localWatch = vi.spyOn(here.source, "watch");
    const watch = vi.spyOn(there.source, "watch");
    const view = {
      kind: "forge",
      project: whole,
      machine: forgeId,
      tab: "pullRequests",
      item: "100",
    } as const;
    await tick();
    await act(async () => showView(view));
    await act(async () =>
      machines.set([
        { ...local, selection: 1 },
        { ...remote, selection: undefined },
      ]),
    );
    await tick();
    const control = () =>
      within(region()).getByRole("switch", { name: "Watch pull request #100 for Shared" });
    await click(control());
    expect(watch).toHaveBeenCalledExactlyOnceWith({
      session: id,
      number: 100,
      repository: { forge: "github", owner: "example", name: "same-project" },
      on: true,
    });
    expect(localWatch).not.toHaveBeenCalled();
  });
});

describe("All folders", () => {
  afterEach(() => {
    forgetAllProjectsAnswers();
    restoreRealTimers();
    vi.restoreAllMocks();
  });
  const region = () => screen.getByRole("region", { name: "Forge" });
  const settle = () => act(async () => {});
  const click = async (element: Element) => {
    await act(async () => {
      fireEvent.click(element);
    });
  };
  const allView = {
    kind: "forge",
    project: "",
    machine: "",
    tab: "pullRequests",
    all: "chosen",
  } as const;

  function setup(ids: string[], forges: Record<string, Partial<ForgeSource>> = {}) {
    const source = createMockSource({
      projects: ids.map((id) => project(id)),
      sessions: [],
      folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ a: folder() }) }) }) },
    });
    const made = new Map<string, ForgeSource>();
    source.forge = (id) => {
      if (!made.has(id)) made.set(id, { ...createMockForgeSource(id), ...forges[id] });
      return made.get(id)!;
    };
    renderApp({ source });
    return { source, forge: (id: string) => source.forge(id) };
  }

  function twoComputers() {
    const source = createMockSource({
      projects: ["alpha", "beta"].map((id) => ({ ...project(id), machine: id })),
      sessions: [],
    });
    const alpha = createMockForgeSource("alpha");
    const beta = createMockForgeSource("beta");
    source.forge = (id) => (id === "alpha" ? alpha : beta);
    renderApp({ source });
    return { alpha, beta };
  }

  test("Runs reopens both cached pages while the accounts are checked", async () => {
    const { alpha, beta } = twoComputers();
    const runs = { ...allView, tab: "runs" } as const;
    await act(async () => showView(runs));
    await settle();
    const rows = () => region().querySelectorAll("[data-row]");
    expect(rows()).toHaveLength(60);
    await act(async () => showView({ kind: "usage" }));
    await settle();
    const account = deferred<Outcome<Reply<"account">>>();
    for (const forge of [alpha, beta]) vi.spyOn(forge, "account").mockReturnValue(account.promise);
    const read = vi
      .spyOn(alpha, "runs")
      .mockResolvedValue(failed("Signed out", "forge_signed_out"));
    await act(async () => showView(runs));
    await settle();
    expect(rows()).toHaveLength(60);
    expect(region().textContent).toContain("Showing previous data");
    await act(async () => account.resolve(ok({ state: "signed-in", login: "changed" })));
    expect(read).toHaveBeenCalledOnce();
    expect(rows()).toHaveLength(30);
    expect(region().textContent).not.toContain("Showing previous data");
  });

  test("Runs says that a shared repository shows previous data until every folder has answered", async () => {
    const { alpha, beta } = twoComputers();
    const page = await createMockForgeSource("alpha").runs({});
    vi.spyOn(alpha, "runs").mockResolvedValue(page);
    vi.spyOn(beta, "runs").mockResolvedValue(page);
    const runs = { ...allView, tab: "runs" } as const;
    await act(async () => showView(runs));
    await settle();
    await act(async () => showView({ kind: "usage" }));
    await settle();
    const account = deferred<Outcome<Reply<"account">>>();
    vi.spyOn(beta, "account").mockReturnValue(account.promise);
    await act(async () => showView(runs));
    await settle();
    expect(region().querySelectorAll("[data-row]")).toHaveLength(30);
    expect(region().textContent).toContain("Showing previous data");
    await act(async () => account.resolve(ok({ state: "signed-in", login: "changed" })));
    await settle();
    expect(region().textContent).not.toContain("Showing previous data");
  });

  test("Runs pages the fast computer and still accepts the late first page", async () => {
    const { alpha } = twoComputers();
    const slow = deferred<Outcome<Reply<"runs">>>();
    vi.spyOn(alpha, "runs").mockReturnValueOnce(slow.promise);
    await act(async () => showView({ ...allView, tab: "runs" }));
    await settle();
    const rows = () => region().querySelectorAll("[data-row]");
    expect(rows()).toHaveLength(30);
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Load more" })),
    );
    expect(rows()).toHaveLength(60);
    const page = await createMockForgeSource("alpha").runs({});
    await act(async () => slow.resolve(page));
    expect(rows()).toHaveLength(90);
  });

  test("Runs shows the first page before the account and holds it through a press", async () => {
    const account = deferred<Outcome<Reply<"account">>>();
    const slow = deferred<Outcome<Reply<"runs">>>();
    setup(["alpha", "beta"], {
      alpha: { account: () => account.promise, runs: () => slow.promise },
      beta: { account: () => account.promise },
    });
    await act(async () => showView({ ...allView, tab: "runs" }));
    await settle();
    const rows = () => region().querySelectorAll("[data-row]");
    const first = rows().length;
    expect(first).toBeGreaterThan(0);
    fireEvent.pointerDown(rows()[0]!);
    const page = await createMockForgeSource("alpha").runs({});
    await act(async () => slow.resolve(page));
    expect(rows()).toHaveLength(first);
    fireEvent.pointerUp(window);
    expect(rows()).toHaveLength(first * 2);
    await act(async () => account.resolve(ok({ state: "signed-in", login: "ada" })));
  });

  test("four slow reads leave room for runs on another computer", async () => {
    const slow = deferred<Outcome<Reply<"runs">>>();
    const runs = vi.fn(() => slow.promise);
    const ids = ["one", "two", "three", "four", "five"];
    const source = createMockSource({ projects: [], sessions: [] });
    const quick = createMockForgeSource("fast");
    const delayed = { ...createMockForgeSource("slow"), runs };
    source.forge = (id) => (id === "fast" ? quick : delayed);
    const filter = filterFor("runs", {})!;
    const pending = ids.map((id) => readProjectPage(source, project(id), filter));
    const fast = vi.spyOn(source.forge("fast"), "runs");
    const other = readProjectPage(source, { ...project("fast"), machine: "remote" }, filter);
    expect(runs).toHaveBeenCalledTimes(4);
    expect(fast).toHaveBeenCalledOnce();
    expect((await other).ok).toBe(true);
    slow.resolve(failed("Offline"));
    await Promise.all(pending);
    expect(runs).toHaveBeenCalledTimes(5);
  });

  test.each(["default", "chosen"])(
    "the %s all-folder list combines copies and overlapping pages",
    async (mode) => {
      rememberShow("pullRequests", "needs-review");
      const reply = await createMockForgeSource("alpha").pullRequests({ limit: 3 });
      if (!reply.ok) throw Error();
      const first = reply.value.items[0]!;
      const second = reply.value.items[1]!;
      const third = reply.value.items[2]!;
      setup(["alpha", "beta"], {
        alpha: { pullRequests: async () => ok({ ...reply.value, items: [first], next: null }) },
        beta: {
          pullRequests: async ({ cursor }) =>
            ok({
              ...reply.value,
              repository: { ...reply.value.repository, owner: "EXAMPLE", name: "ALPHA" },
              items: cursor ? [second, third] : [first, second],
              unreadable: cursor ? 2 : 5,
              next: cursor ? null : "more",
            }),
        },
      });
      if (mode === "default") await act(async () => openForge());
      else await act(async () => showView(allView));
      await settle();
      const rows = () => forgeColumn("list").querySelectorAll("[data-row]");
      expect(rows()).toHaveLength(2);
      expect(forgeColumn("list").textContent).toContain(first.author!.login);
      expect(forgeColumn("list").querySelector(".line-clamp-2")).toBeTruthy();
      await act(async () => fireEvent.click(within(region()).getByText("Load more")));
      await settle();
      expect(rows()).toHaveLength(3);
      expect(region().textContent).not.toContain("7 unreadable");
      await act(async () =>
        fireEvent.click(within(region()).getByRole("button", { name: "Filters" })),
      );
      expect(screen.getByText("7 unreadable")).toBeTruthy();
    },
  );

  test("All folders applies the kept label and order to both repositories", async () => {
    const filter = { sort: "created", state: "open", labels: ["missing"] } as const;
    writeSavedSetting("forge.pullRequestFilters", [
      { name: "Waiting", filter: { ...filter, labels: ["missing"] } },
    ]);
    const alpha = vi.fn(createMockForgeSource("alpha").pullRequests);
    const beta = vi.fn(createMockForgeSource("beta").pullRequests);
    setup(["alpha", "beta"], { alpha: { pullRequests: alpha }, beta: { pullRequests: beta } });
    await act(async () => showView(allView));
    await settle();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Filters" })),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Waiting" })));
    await settle();
    for (const reads of [alpha, beta]) expect(reads.mock.lastCall?.[0].filter).toEqual(filter);
    expect(screen.getByText("No matching pull requests.")).toBeTruthy();
  });

  test("All folders lists every project's pull requests waiting for my review, newest first", async () => {
    rememberShow("pullRequests", "needs-review");
    const reads = vi.fn(createMockForgeSource("alpha").pullRequests);
    setup(["alpha", "beta", "gamma"], {
      alpha: { pullRequests: reads },
      gamma: { pullRequests: async () => failed("No remote.", "no_remote") },
    });
    await act(async () => showView(allView));
    await settle();
    expect(reads).toHaveBeenCalledExactlyOnceWith({
      limit: 30,
      filter: { state: "open", sort: "updated", review: "requested-from-me" },
    });
    const list = within(region()).getByRole("list", { name: /^PRs/ });
    const names = within(list)
      .getAllByRole("button", { name: /^#/ })
      .map((b) => b.getAttribute("aria-label"));
    expect(names.some((n) => n?.endsWith("· alpha"))).toBe(true);
    expect(names.some((n) => n?.endsWith("· beta"))).toBe(true);
    expect(names[0]).toMatch(/your review is asked for/);
    expect(within(region()).getByText("Not on GitHub, so left out: gamma.")).toBeTruthy();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Filters" })),
    );
    expect(screen.getByRole("combobox", { name: "Show" }).textContent).toContain("Needs my review");
  });

  test("with nothing on GitHub it says what Forge is for, and adds a project from there", async () => {
    setup(["alpha", "beta"], {
      alpha: { pullRequests: async () => failed("No remote.", "no_remote") },
      beta: { pullRequests: async () => failed("No repository.", "not_a_repository") },
    });
    await act(async () => showView(allView));
    await settle();
    expect(
      within(region()).getByText(
        "Forge shows the PRs, issues and runs that your folders have on GitHub. None of them is there yet.",
      ),
    ).toBeTruthy();
    expect(within(region()).queryByText(/left out/)).toBeNull();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Add one from GitHub" })),
    );
    expect(await screen.findByRole("dialog", { name: "Add folder" })).toBeTruthy();
  });

  const headings = () =>
    [...forgeColumn("list").querySelectorAll("h3")].map((heading) => heading.textContent);

  test.each([
    ["mine", "issues", 2, "immediate return"],
    ["mine", "pullRequests", 100, "immediate return"],
    ["mine", "issues", 2, "Load more during reload"],
    ["needs-review", "pullRequests", 100, "sidebar refresh"],
    ["needs-review", "pullRequests", 100, "pending sidebar read"],
    ["mine", "issues", 2, "pending close"],
    ["mine", "issues", 2, "pending search"],
  ] as const)(
    "%s drops closed %s #%i on return to All folders with %s",
    async (show, tab, number, timing) => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(700);
      rememberShow(tab, show);
      const { forge } = setup(["changed", "untouched"]);
      const other = vi.spyOn(forge("untouched"), tab);
      await act(async () => showView({ ...allView, tab }));
      await settle();
      const rows = () => forgeColumn("list").querySelectorAll(`[data-row="${number}"]`);
      expect(rows()).toHaveLength(2);
      if (tab === "pullRequests") await click(actionButton(region(), "Load more"));
      await click(rows()[0]!);
      await click(actionButton(forgeColumn(), "Close"));
      if (tab === "issues") await click(actionButton(forgeColumn(), "Close issue"));
      const changed = forge("changed");
      const pending = deferred<void>();
      const refreshSidebar = async () => {
        const reads = vi.spyOn(changed, "pullRequests");
        vi.spyOn(Date, "now").mockReturnValue(Date.now() + reviewCountEveryMs);
        await act(async () => {
          document.dispatchEvent(new Event("visibilitychange"));
        });
        expect(reads).toHaveBeenCalledOnce();
      };
      const closing = timing === "pending close" || timing === "pending search";
      if (timing === "pending sidebar read") {
        const pulls = changed.pullRequests;
        vi.spyOn(changed, "pullRequests").mockImplementationOnce(async (params) => {
          const old = await pulls(params);
          await pending.promise;
          return old;
        });
        await refreshSidebar();
      } else if (closing) {
        const close = changed.setIssueState;
        vi.spyOn(changed, "setIssueState").mockImplementationOnce(async (params) => {
          await pending.promise;
          return close(params);
        });
      } else if (timing === "Load more during reload") {
        const issues = changed.issues;
        vi.spyOn(changed, "issues").mockImplementationOnce(async (params) => {
          await pending.promise;
          return issues(params);
        });
      }
      await click(within(screen.getByRole("dialog")).getByText("Confirm"));
      if (!closing) expect(actionButton(forgeColumn(), "Reopen")).toBeTruthy();
      if (timing === "sidebar refresh") await refreshSidebar();
      other.mockClear();
      await click(actionButton(region(), "Show list"));
      if (timing === "pending search")
        fireEvent.change(within(region()).getByLabelText("Search"), {
          target: { value: "navigation 2" },
        });
      if (timing === "Load more during reload")
        expect(within(region()).queryByRole("button", { name: "Load more" })).toBeNull();
      await act(async () => pending.resolve());
      await settle();
      if (timing === "Load more during reload")
        expect(actionButton(region(), "Load more")).toBeTruthy();
      expect(rows()).toHaveLength(1);
      expect(rows()[0]!.textContent).toContain("untouched");
      if (timing === "pending search")
        expect(forgeColumn("list").querySelector('[data-card="untouched/3"]')).toBeNull();
      else expect(other).not.toHaveBeenCalled();
    },
  );

  test("reopening Mine checks the login beyond the server account cache", async () => {
    rememberShow("pullRequests", "mine");
    let login = "ada";
    const mock = createMockForgeSource("alpha");
    setup(["alpha"], {
      alpha: {
        account: async ({ refresh }) => ok({ state: "signed-in", login: refresh ? login : "ada" }),
        pullRequests: async (params) => {
          const page = await mock.pullRequests(params);
          if (page.ok) page.value.items[0]!.title = login + " task";
          return page;
        },
      },
    });
    await act(async () => showView(allView));
    await settle();
    expect(forgeColumn("list").textContent).toContain("ada task");
    await act(async () => showView({ kind: "usage" }));
    login = "bob";
    await act(async () => showView(allView));
    await settle();
    expect(forgeColumn("list").textContent).toContain("bob task");
  });

  test("returning to two pages of Mine restarts at the new login", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(700);
    rememberShow("pullRequests", "mine");
    let login = "ada";
    const mock = createMockForgeSource("paged");
    setup(["paged"], {
      paged: {
        account: async () => ok({ state: "signed-in", login }),
        pullRequests: async (params) => {
          const page = await mock.pullRequests(params);
          if (page.ok) page.value.items[0]!.title = login + (params.cursor ? " second" : " first");
          return page;
        },
      },
    });
    await act(async () => showView(allView));
    await settle();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Load more" })),
    );
    await settle();
    expect(forgeColumn("list").textContent).toContain("ada second");
    await act(async () => fireEvent.click(within(region()).getByText("ada first")));
    await settle();
    login = "bob";
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Show list" })),
    );
    await settle();
    expect(forgeColumn("list").textContent).toContain("bob first");
    expect(forgeColumn("list").textContent).not.toContain("ada second");
  });

  test.each(["everything", "needs-review"] as const)(
    "refreshing %s after a login change drops the cached Mine page",
    async (show) => {
      rememberShow("pullRequests", show);
      let login = "ada";
      const mock = createMockForgeSource("alpha");
      const account = vi.fn<ForgeSource["account"]>(async () => ok({ state: "signed-in", login }));
      const { source } = setup(["alpha"], {
        alpha: {
          account,
          pullRequests: async (params) => {
            const page = await mock.pullRequests(params);
            if (page.ok) {
              page.value.next = null;
              page.value.items[0]!.title = login;
            }
            return page;
          },
        },
      });
      const mine = () =>
        readProjectPage(
          source,
          project("alpha"),
          filterFor("pullRequests", { state: "open", sort: "updated", author: "@me" })!,
        );
      expect(await mine()).toMatchObject({
        value: { items: expect.arrayContaining([expect.objectContaining({ title: "ada" })]) },
      });
      await act(async () => showView(allView));
      await settle();
      login = "bob";
      await act(async () => {
        expect(runCommand(commandById("forge.refresh"))).toBe(true);
      });
      await settle();
      expect(account).toHaveBeenCalledWith({ refresh: true });
      expect(await mine()).toMatchObject({
        value: { items: expect.arrayContaining([expect.objectContaining({ title: "bob" })]) },
      });
    },
  );

  test("reopening Everything reads review requests for the new login", async () => {
    let login = "ada";
    const mock = createMockForgeSource("alpha");
    setup(["alpha"], {
      alpha: {
        account: async () => ok({ state: "signed-in", login }),
        pullRequests: async (params) => {
          const page = await mock.pullRequests(params);
          if (page.ok && params.filter?.review && login === "bob")
            return ok({ ...page.value, items: [], total: 0, next: null });
          return page;
        },
      },
    });
    await act(async () => showView(allView));
    await settle();
    expect(headings()).toContain("Needs your review");
    await act(async () => showView({ kind: "usage" }));
    login = "bob";
    await act(async () => showView(allView));
    await settle();
    expect(headings()).not.toContain("Needs your review");
  });

  test("refresh groups pull requests by the current account", async () => {
    let login = "ada";
    const mock = createMockForgeSource("alpha");
    const account = vi.fn<ForgeSource["account"]>(async () => ok({ state: "signed-in", login }));
    setup(["alpha"], {
      alpha: {
        account,
        pullRequests: async (params) => {
          const page = await mock.pullRequests(params);
          if (page.ok) {
            for (const row of page.value.items) {
              if (row.number === 102) row.author = { login: "bob" };
            }
          }
          return page;
        },
      },
    });
    const firstMine = () =>
      within(forgeColumn("list")).getByText("Yours").closest("li")!.nextElementSibling!.textContent;
    await act(async () => showView(allView));
    await settle();
    expect(firstMine()).toContain("Update the sidebar 101");
    login = "bob";
    await act(async () => {
      expect(runCommand(commandById("forge.refresh"))).toBe(true);
    });
    await settle();
    expect(account).toHaveBeenLastCalledWith({ refresh: true });
    expect(firstMine()).toContain("Update the sidebar 102");
  });

  test("without a filter the open ones stand in groups above the last merged and closed", async () => {
    setup(["alpha", "beta"]);
    await act(async () => showView(allView));
    await settle();
    expect(headings()).toEqual(["Needs your review", "Yours", "Merged and closed"]);
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Show all merged and closed" })),
    );
    await settle();
    expect(within(region()).getByRole("button", { name: /State: All/ })).toBeTruthy();
    expect(headings().at(-1)).toBe("Merged and closed");
    expect(
      within(region()).queryByRole("button", { name: "Show all merged and closed" }),
    ).toBeNull();
    await act(async () => showView({ ...allView, tab: "issues" }));
    await settle();
    expect(headings()).toEqual(["Assigned to you", "Other open", "Closed"]);
  });

  describe("with room for both", () => {
    const beside = () => region().querySelector<HTMLElement>('[data-column="preview"]');
    const title = () => beside()?.querySelector("h2")?.textContent;
    const chosen = () =>
      region().querySelector<HTMLElement>("[data-row][aria-current]")?.dataset.row;

    test.each(["the hidden preview", "another row"])(
      "opening %s after refresh bypasses cached details once",
      async (target) => {
        const width = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
        const measures = new Map<Element, () => void>();
        if (target === "the hidden preview") {
          vi.stubGlobal(
            "ResizeObserver",
            class {
              private measure: () => void;
              constructor(measure: () => void) {
                this.measure = measure;
              }
              observe(element: Element) {
                measures.set(element, this.measure);
              }
              unobserve() {}
              disconnect() {}
            },
          );
          onTestFinished(() => {
            vi.unstubAllGlobals();
          });
        }
        showEverythingInForge();
        const { forge } = setup(["cached"]);
        const read = vi.spyOn(forge("cached"), "pullRequest");
        await act(async () => showView(allView));
        await settle();
        const first = chosen();
        expect(title()).toContain("Update the sidebar " + first);
        const number = target === "the hidden preview" ? Number(first) : 101;
        if (target === "the hidden preview") {
          width.mockReturnValue(700);
          act(() => measures.get(beside()!.parentElement!)!());
          expect(beside()).toBeNull();
        }
        await act(async () => fireEvent.click(actionButton(forgeColumn("list"), "Refresh")));
        await settle();
        read.mockClear();
        await act(async () => fireEvent.click(region().querySelector(`[data-row="${number}"]`)!));
        expect(read).toHaveBeenCalledExactlyOnceWith({ number, refresh: true });
      },
    );

    test.each([
      { scope: "one folder", pending: false, open: false },
      { scope: "all folders", pending: false, open: false },
      { scope: "one folder", pending: true, open: false },
      { scope: "one folder", pending: true, open: true },
      { scope: "all folders", pending: false, open: true },
    ])(
      "refresh updates the row and preview in $scope (pending: $pending, open: $open)",
      async ({ scope, pending, open }) => {
        vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
        showEverythingInForge();
        const { forge } = setup(["refresh"]);
        const source = forge("refresh");
        const initial = deferred<Outcome<Reply<"pullRequest">>>();
        const pull = source.pullRequest;
        const read = vi.spyOn(source, "pullRequest");
        if (pending) read.mockReturnValueOnce(initial.promise);
        const view =
          scope === "all folders"
            ? allView
            : { ...allView, project: "refresh", machine: "local", all: undefined };
        await act(async () => showView(view));
        await settle();
        const number = Number(chosen());
        expect(read).toHaveBeenCalledExactlyOnceWith({ number });
        if (!pending) expect(title()).toContain("Update the sidebar " + number);
        const detail = await pull({ number });
        const passed = await pull({ number: 102 });
        if (!detail.ok || !passed.ok) throw new Error();
        const change = { title: "Make the sidebar wider", checks: passed.value.pullRequest.checks };
        const list = source.pullRequests;
        vi.spyOn(source, "pullRequests").mockImplementation(async (params) => {
          const page = await list(params);
          if (page.ok)
            for (const row of page.value.items)
              if (row.number === number) Object.assign(row, change);
          return page;
        });
        const next = deferred<Outcome<Reply<"pullRequest">>>();
        read.mockReturnValue(next.promise);
        await act(async () => fireEvent.click(actionButton(forgeColumn("list"), "Refresh")));
        await settle();
        const row = () =>
          region().querySelector(`[data-row="${number}"]`)?.getAttribute("aria-label");
        expect(row()).toContain(change.title);
        expect(row()).toContain("checks passed");
        if (open) {
          await act(async () => fireEvent.click(region().querySelector(`[data-row="${number}"]`)!));
          await settle();
        }
        const shown = () => (open ? forgeColumn("detail") : beside()!);
        if (pending) {
          expect(read).toHaveBeenCalledTimes(1);
          await act(async () => initial.resolve(detail));
          expect(shown().querySelector("h2")?.textContent).toBe("Loading…");
          expect(row()).toContain("checks passed");
        }
        expect(read).toHaveBeenCalledWith({ number, refresh: true });
        Object.assign(detail.value.pullRequest, change);
        await act(async () => next.resolve(detail));
        expect(shown().querySelector("h2")?.textContent).toContain(change.title);
        expect(shown().textContent).toContain("1 check passed");
      },
    );

    test("a close keeps the other folder's pending third page", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
      rememberShow("issues", "mine");
      const { forge } = setup(["first", "second"]);
      const second = forge("second");
      const issues = second.issues;
      const pending = deferred<void>();
      second.issues = async (params) => {
        if (params.cursor === "4") await pending.promise;
        return issues({ ...params, limit: 2 });
      };
      await act(async () => showView({ ...allView, tab: "issues" }));
      const list = () => forgeColumn("list");
      await click(actionButton(list(), "Load more"));
      await click(list().querySelector('[data-card="first/2"]')!);
      await click(actionButton(forgeColumn(), "Close"));
      await click(actionButton(forgeColumn(), "Close issue"));
      const closing = deferred<void>();
      const first = forge("first");
      const close = first.setIssueState;
      first.setIssueState = async (params) => {
        await closing.promise;
        return close(params);
      };
      await click(within(screen.getByRole("dialog")).getByText("Confirm"));
      await click(actionButton(list(), "Load more"));
      await act(async () => closing.resolve());
      await act(async () => pending.resolve());
      expect(list().querySelectorAll('[data-card^="second/"]')).toHaveLength(6);
    });

    test("Everything refreshes review requests on both computers sharing a repository", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
      rememberShow("pullRequests", "everything");
      const { alpha, beta } = twoComputers();
      const old = createMockForgeSource("alpha");
      beta.pullRequests = (params) => (params.refresh ? alpha : old).pullRequests(params);
      await act(async () => showView(allView));
      await settle();
      await click(forgeColumn("list").querySelector('[data-row="100"]')!);
      await click(actionButton(forgeColumn(), "Close"));
      await click(within(screen.getByRole("dialog")).getByText("Confirm"));
      await click(forgeColumn("list").querySelector('[data-row="101"]')!);
      await settle();
      expect(
        forgeColumn("list").querySelector('[data-row="100"]')?.getAttribute("aria-label"),
      ).toContain("closed");
    });

    test("Load more pages the other repository after a close", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
      rememberShow("issues", "mine");
      const { forge } = setup(["short", "tall"]);
      const short = forge("short");
      const issues = short.issues;
      short.issues = (params) =>
        issues({ ...params, filter: { ...params.filter, query: "navigation 2" } });
      const tall = vi.spyOn(forge("tall"), "issues");
      await act(async () => showView({ ...allView, tab: "issues" }));
      await settle();
      await click(forgeColumn("list").querySelector('[data-card="short/2"]')!);
      await click(actionButton(forgeColumn(), "Close"));
      await click(actionButton(forgeColumn(), "Close issue"));
      await click(within(screen.getByRole("dialog")).getByText("Confirm"));
      expect(forgeColumn("list").querySelector('[data-card="short/2"]')).toBeNull();
      await click(actionButton(forgeColumn("list"), "Load more"));
      expect(tall.mock.lastCall?.[0].cursor).toBe("30");
    });

    test.each(["Load more", "Search"])(
      "%s keeps a closed pull request out of Needs your review when another opens",
      async (action) => {
        vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
        rememberShow("pullRequests", "everything");
        setup(["review"]);
        await act(async () => showView(allView));
        await settle();
        const firstIn = (group: string) =>
          within(forgeColumn("list")).getByText(group).closest("li")!.nextElementSibling!;
        expect(firstIn("Needs your review").textContent).toContain("Update the sidebar 100");
        await click(forgeColumn("list").querySelector('[data-row="100"]')!);
        await click(actionButton(forgeColumn(), "Close"));
        await click(within(screen.getByRole("dialog")).getByText("Confirm"));
        expect(actionButton(forgeColumn(), "Reopen")).toBeTruthy();
        if (action === "Load more") await click(actionButton(forgeColumn("list"), "Load more"));
        else {
          const search = within(forgeColumn("list")).getByLabelText("Search");
          fireEvent.change(search, { target: { value: "101" } });
          await act(async () => {
            fireEvent.keyDown(search, { key: "Enter" });
          });
          await act(async () => {
            fireEvent.keyDown(search, { key: "Escape" });
          });
        }
        await click(forgeColumn("list").querySelector('[data-row="101"]')!);
        await settle();
        expect(chosen()).toBe("101");
        expect(firstIn("Needs your review").textContent).not.toContain("Update the sidebar 100");
        expect(firstIn("Merged and closed").textContent).toContain("Update the sidebar 100");
      },
    );

    test("the first item stands beside the list, reads only its own page and is not seen until it is used", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
      vi.spyOn(document, "hasFocus").mockReturnValue(true);
      const mock = createMockForgeSource("alpha");
      const forge = {
        pullRequest: vi.fn(mock.pullRequest),
        markSeen: vi.fn(mock.markSeen),
        changedFiles: vi.fn(mock.changedFiles),
        comments: vi.fn(mock.comments),
        account: vi.fn(mock.account),
      };
      setup(["alpha"], { alpha: forge });
      await act(async () =>
        showView({ ...allView, project: "alpha", machine: "local", all: undefined }),
      );
      await settle();
      const first = region().querySelector<HTMLElement>("[data-row]")!.dataset.row!;
      expect(currentView(getHistory())).not.toHaveProperty("item");
      expect(chosen()).toBe(first);
      expect(title()).toContain(first);
      expect(document.activeElement?.closest('[data-column="list"]')).toBeTruthy();
      expect(forge.pullRequest).toHaveBeenCalledExactlyOnceWith({ number: Number(first) });
      expect(forge.changedFiles).not.toHaveBeenCalled();
      expect(forge.comments).not.toHaveBeenCalled();
      expect(forge.markSeen).not.toHaveBeenCalled();
      await act(async () => {
        fireEvent.pointerDown(beside()!.querySelector("h2")!);
      });
      expect(forge.markSeen).toHaveBeenCalledTimes(1);
    });

    test("opening the item beside the list reads nothing again, and the last one opened stands there afterwards", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
      const pullRequest = vi.fn(createMockForgeSource("alpha").pullRequest);
      setup(["alpha"], { alpha: { pullRequest } });
      const list = { ...allView, project: "alpha", machine: "local", all: undefined };
      await act(async () => showView(list));
      await settle();
      const rows = [...region().querySelectorAll<HTMLElement>("[data-row]")];
      await act(async () => fireEvent.click(rows[0]!));
      await settle();
      expect(currentView(getHistory())).toMatchObject({ item: rows[0]!.dataset.row });
      expect(pullRequest).toHaveBeenCalledTimes(1);
      await act(async () => fireEvent.click(rows[2]!));
      await settle();
      await act(async () => {
        fireEvent.keyDown(region(), { key: "Escape" });
      });
      await act(async () => showView({ kind: "usage" }));
      await act(async () => showView(list));
      await settle();
      expect(chosen()).toBe(rows[2]!.dataset.row);
      expect(title()).toContain(rows[2]!.dataset.row);
    });

    test("without room for both, nothing is read for the place beside the list", async () => {
      vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(700);
      const pullRequest = vi.fn(createMockForgeSource("alpha").pullRequest);
      setup(["alpha"], { alpha: { pullRequest } });
      await act(async () => showView(allView));
      await settle();
      expect(beside()).toBeNull();
      expect(chosen()).toBeUndefined();
      expect(pullRequest).not.toHaveBeenCalled();
    });
  });

  test("without room for both, a row opens the item in its place and its back arrow returns to All folders", async () => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(700);
    setup(["alpha", "beta"]);
    await act(async () => showView(allView));
    await settle();
    const row = within(region()).getAllByRole("button", { name: /· beta$/ })[0]!;
    await act(async () => fireEvent.click(row));
    expect(currentView(getHistory())).toMatchObject({ kind: "forge", project: "beta" });
    expect(currentView(getHistory())).toHaveProperty("item");
    expect(row.closest("[hidden]")).toBeTruthy();
    await settle();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Show list" })),
    );
    expect(currentView(getHistory())).toMatchObject({ kind: "forge", all: "chosen", project: "" });
    expect(document.activeElement).toBe(row);
  });

  test("an empty Needs my review offers Show everything", async () => {
    rememberShow("pullRequests", "needs-review");
    setup(["alpha", "beta"], {
      alpha: {
        pullRequests: async (p) =>
          createMockForgeSource("alpha").pullRequests({
            ...p,
            filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
          }),
      },
      beta: {
        pullRequests: async (p) =>
          createMockForgeSource("beta").pullRequests({
            ...p,
            filter: { ...p.filter, query: p.filter?.review ? "nothing matches" : undefined },
          }),
      },
    });
    await act(async () => showView(allView));
    await settle();
    expect(within(region()).getByText(/Nothing waiting for your review/)).toBeTruthy();
    await act(async () =>
      fireEvent.click(within(region()).getByRole("button", { name: "Show everything" })),
    );
    await settle();
    expect(within(region()).getAllByRole("button", { name: /· alpha$/ }).length).toBeGreaterThan(0);
  });

  test("Forge opens on All folders, or on the one project that is on GitHub", async () => {
    setup(["alpha", "beta"]);
    await act(async () => openForge());
    await settle();
    expect(currentView(getHistory())).toMatchObject({ all: "default", project: "" });
    expect(within(region()).getByRole("combobox", { name: "Folder" }).textContent).toContain(
      "All folders",
    );
  });

  test("Forge stays on All folders when one computer reaches its GitHub rate limit", async () => {
    const { beta } = twoComputers();
    const message = "GitHub's rate limit for this sign-in is used up until 14:30. Try again then.";
    vi.spyOn(beta, "pullRequests").mockResolvedValue(failed(message, "forge_rate_limited"));
    await act(async () => openForge());
    await settle();
    expect(within(region()).getByRole("combobox", { name: "Folder" }).textContent).toContain(
      "All folders",
    );
    expect(within(region()).getByRole("alert").textContent).toContain(message);
  });

  test("projects of the same name on two connections are told apart by connection", async () => {
    const machines = fakeMachines([localSummary(), sshSummary(forgeId, "Build box")]);
    const store = createMachinesStore(machines.part);
    const image = { path: "logo.png", url: "data:image/png;base64,AAAA" };
    const shop = { ...project("p1", "shop"), sharedKey: "folder:shop", icon: image.path };
    const merged = mergedSource(store, ({ id }) =>
      createMockSource(
        { projects: [shop], sessions: [session("s1")] },
        { iconChoices: { p1: id === forgeId ? [image] : [] } },
      ),
    );
    const stop = store.start();
    const { user, unmount } = renderApp({ source: merged.root });
    try {
      await waitFor(() => expect(merged.root.getState()?.projects).toHaveLength(2));
      await user.click(screen.getByRole("button", { name: "Forge" }));
      await user.click(await screen.findByRole("combobox", { name: "Folder" }));
      const names = (await screen.findAllByRole("option")).map((option) => option.textContent);
      expect(names).toEqual(["All folders", "shop · This computer", "shop · Build box"]);
      await user.click(screen.getByRole("option", { name: "shop · This computer" }));
      const folder = await screen.findByRole("combobox", { name: "Folder" });
      expect(folder.querySelector("[data-letter]")?.getAttribute("data-letter")).toBe("S");
      await user.click(folder);
      const other = await screen.findByRole("option", { name: "shop · Build box" });
      expect(other.querySelector("img")?.getAttribute("src")).toBe(image.url);
    } finally {
      unmount();
      stop();
    }
  });

  const forgeEntry = () => screen.getByRole("button", { name: "Forge" });

  function countSetup() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const source = createMockSource({
      projects: [project("p1"), project("p2")],
      sessions: [],
      folders: { home: "/home/u", root: folder({ home: folder({ u: folder({ p3: folder() }) }) }) },
    });
    const online = source.getConnection();
    let connection = online;
    const listeners = new Set<() => void>();
    source.getConnection = () => connection;
    source.subscribeConnection = (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const setOnline = (value: boolean) => {
      connection = value
        ? online
        : {
            source: "server",
            state: { state: "no-machine", machine: null, socket: "" },
            machine: null,
            live: false,
            tooOld: false,
          };
      for (const listener of listeners) listener();
    };
    const forges = new Map<string, ForgeSource>();
    const reads = vi.fn<(id: string) => void>();
    const failing = new Set<string>();
    source.forge = (id) => {
      if (!forges.has(id)) forges.set(id, createMockForgeSource(id));
      const forge = forges.get(id)!;
      return {
        ...forge,
        pullRequests: (p) => {
          reads(id);
          return failing.has(id)
            ? Promise.resolve(failed("GitHub did not answer.", "forge_failed"))
            : forge.pullRequests(p);
        },
      };
    };
    renderApp({ source });
    return { reads, source, setOnline, failing };
  }
  let hidden = false;
  function setHidden(value: boolean) {
    hidden = value;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    document.dispatchEvent(new Event("visibilitychange"));
  }

  test("the Forge entry counts pull requests waiting for my review and reads seldom", async () => {
    rememberShow("pullRequests", "needs-review");
    const { reads } = countSetup();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(forgeEntry().getAttribute("aria-description")).toBe(
      "72 pull requests wait for your review",
    );
    expect(reads.mock.calls).toEqual([["p1"], ["p2"]]);
    await act(async () =>
      showView({ kind: "forge", project: "", machine: "", tab: "pullRequests", all: "chosen" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads).toHaveBeenCalledTimes(2);
    act(() => setHidden(true));
    await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs * 3));
    expect(reads).toHaveBeenCalledTimes(2);
    act(() => setHidden(false));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads).toHaveBeenCalledTimes(4);
  });

  test("the count follows added projects and is not shown while offline", async () => {
    const { reads, source, setOnline } = countSetup();
    await act(() => vi.advanceTimersByTimeAsync(0));
    const before = forgeEntry().getAttribute("aria-description");
    const added = await act(() => source.addProject("~/p3"));
    expect(added.ok).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(reads.mock.calls.map(([id]) => id)).toContain(added.ok && added.value.id);
    expect(forgeEntry().getAttribute("aria-description")).not.toBe(before);
    act(() => setOnline(false));
    expect(forgeEntry().getAttribute("aria-description")).toBeNull();
  });

  test("pull requests and issues start with everything, and a choice made before stays", () => {
    expect(defaultFields("pullRequests")).toEqual({ state: "open", sort: "updated" });
    expect(defaultFields("issues")).toEqual({ state: "open", sort: "updated" });
    rememberShow("pullRequests", "needs-review");
    expect(defaultFields("pullRequests")).toMatchObject({ review: "requested-from-me" });
    expect(defaultFields("runs")).toEqual({});
    expect(showsFor("issues")).not.toContain("needs-review");
    expect(showsFor("runs")).toEqual([]);
  });

  test("the Show choice is kept per tab and replaces the people filters", () => {
    rememberShow("pullRequests", "mine");
    rememberShow("issues", "needs-review");
    expect(defaultFields("pullRequests")).toMatchObject({ author: "@me" });
    expect(defaultFields("issues")).not.toHaveProperty("review");
    const fields = withShow({ state: "open", author: "someone", review: "approved" }, "assigned");
    expect(fields).toEqual({ state: "open", assignee: "@me" });
    expect(showOf(fields)).toBe("assigned");
    expect(showOf({ state: "open" })).toBe("everything");
    expect(showOf({ author: "someone" })).toBeUndefined();
    expect(showOf({ author: "@me", assignee: "@me" })).toBeUndefined();
  });
});
