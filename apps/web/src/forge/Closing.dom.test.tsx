import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { goBack, showView } from "../history";
import { failed, ok, type ConnectionStatus, type Outcome } from "../sessions";
import { deferred } from "../test/agents";
import { createMockSource, renderApp } from "../test/app";
import { actionButton, forgeColumn, showEverythingInForge } from "../test/forge";
import { connectedState } from "../test/machines";
import { project } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";
import { forgetAllProjectsAnswers } from "./AllList";
import { forgetClosing } from "./closing";
import { closedNoticeMs } from "./ClosingFoot";
import { createMockForgeSource } from "./mock-source";
import type { Tab } from "./navigation";
import type { ForgeSource, Reply } from "./source";

type Closed = Outcome<Reply<"setPullRequestState">>;

beforeEach(showEverythingInForge);
afterEach(() => {
  forgetAllProjectsAnswers();
  forgetClosing();
  restoreRealTimers();
  vi.restoreAllMocks();
});

const list = () => forgeColumn("list");
const row = (id: number, folder?: string) =>
  list().querySelector<HTMLElement>(
    folder ? `[data-card="${folder}/${id}"]` : `[data-row="${id}"]`,
  )!;
const box = (id: number) => within(list()).getByRole("checkbox", { name: new RegExp(`^#${id} `) });
const ticked = () =>
  within(list())
    .queryAllByRole("checkbox", { checked: true })
    .map((element) => Number(/#(\d+)/.exec(element.getAttribute("aria-label")!)![1]));
const button = (name: string | RegExp) => within(list()).getByRole("button", { name });
const bar = () => within(list()).queryByRole("toolbar", { name: "Selected pull requests" });
const question = () => screen.queryByRole("dialog");
const asked = () =>
  within(screen.getByRole("list", { name: "Pull requests to close" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent);
const notice = () => within(list()).queryByRole("region", { name: "Closed pull requests" });
const settle = () => act(async () => {});
async function click(element: Element, keys: object = {}) {
  await act(async () => {
    fireEvent.click(element, keys);
  });
}
async function press(key: string, keys: object = {}, target = document.activeElement!) {
  await act(async () => {
    fireEvent.keyDown(target, { key, ...keys });
  });
}
const confirm = () => click(within(question()!).getByRole("button", { name: /^Close / }));

async function open(folder = "p1", tab: Tab = "pullRequests") {
  await act(async () =>
    showView({ kind: "forge", project: folder, machine: "local", tab } as const),
  );
  await settle();
}

async function setup(forge: ForgeSource = createMockForgeSource("p1")) {
  const source = createMockSource({ projects: [project("p1")], sessions: [] });
  source.forge = () => forge;
  renderApp({ source });
  await open();
  return { source, forge, close: vi.spyOn(forge, "setPullRequestState") };
}

const allView = {
  kind: "forge",
  project: "",
  machine: "",
  tab: "pullRequests",
  all: "chosen",
} as const;

async function twoComputers() {
  const source = createMockSource({
    projects: ["alpha", "beta"].map((id) => ({ ...project(id), machine: id })),
    sessions: [],
  });
  const forges = { alpha: createMockForgeSource("alpha"), beta: createMockForgeSource("beta") };
  source.forge = (id) => forges[id as "alpha" | "beta"];
  renderApp({ source });
  await act(async () => showView(allView));
  await settle();
  return forges;
}

const numbers = (close: { mock: { calls: [{ number: number }][] } }) =>
  close.mock.calls.map(([{ number }]) => number);

test("the box, Ctrl+click and Shift+click tick, a range replaces what was ticked, and Escape takes it away before anything else", async () => {
  await setup();
  await click(row(105));
  expect(forgeColumn("detail").textContent).toContain("Update the sidebar 105");
  const name = row(100).getAttribute("aria-label")!;
  await click(box(100));
  expect(document.activeElement).toBe(row(100));
  expect(row(100).getAttribute("aria-label")).toBe(name + " · selected");
  await click(row(106), { ctrlKey: true });
  expect(ticked()).toEqual([100, 106]);
  expect(bar()!.textContent).toContain("2 selected");
  await click(row(106), { metaKey: true });
  expect(ticked()).toEqual([100]);
  await click(box(105), { shiftKey: true });
  expect(ticked()).toEqual([100, 103, 105]);
  expect(row(105).getAttribute("aria-current")).toBe("true");
  expect(forgeColumn("detail").textContent).toContain("Update the sidebar 105");
  row(105).focus();
  await press("Escape");
  expect(ticked()).toEqual([]);
  expect(bar()).toBeNull();
  expect(forgeColumn("detail").textContent).toContain("Update the sidebar 105");
  await press("Escape");
  expect(document.querySelector('[data-column="detail"]')).toBeNull();
});

test("a range without a tick starts at the open row, goes over headings and leaves out what is merged", async () => {
  await setup();
  const rows = [...list().querySelectorAll<HTMLElement>("[data-row]")];
  const isOver = (each: HTMLElement) =>
    /· (merged|closed) ·/.test(each.getAttribute("aria-label")!);
  const first = rows.findIndex(isOver);
  expect(within(list()).queryByRole("checkbox", { name: /^#104 / })).toBeNull();
  await click(rows[first - 3]!);
  await click(rows[first + 1]!, { shiftKey: true });
  const last = rows.slice(first - 3, first).map((each) => Number(each.dataset.row));
  expect(ticked()).toEqual(last);
  await click(rows[first]!, { ctrlKey: true });
  expect(ticked()).toEqual(last);
  await click(rows[0]!);
  expect(ticked()).toEqual([]);

  const next = within(list()).getAllByRole("heading")[1]!.closest("li")!;
  await click(next.previousElementSibling!.querySelector("[data-row]")!, { ctrlKey: true });
  await click(next.nextElementSibling!.querySelector("[data-row]")!, { shiftKey: true });
  expect(ticked()).toHaveLength(2);
});

test("the keyboard alone ticks, makes the range longer and shorter, and closes", async () => {
  const { close } = await setup();
  row(100).focus();
  await press(" ", { ctrlKey: true });
  expect(fireEvent.keyUp(row(100), { key: " ", ctrlKey: true })).toBe(false);
  expect(ticked()).toEqual([100]);
  await press("Enter", { ctrlKey: true });
  expect(ticked()).toEqual([]);
  expect(fireEvent.keyUp(row(100), { key: " ", ctrlKey: true })).toBe(false);
  await press("ArrowDown", { shiftKey: true });
  await press("ArrowDown", { shiftKey: true });
  await press("ArrowDown", { shiftKey: true });
  expect(ticked()).toEqual([100, 103, 105, 106]);
  await press("ArrowUp", { shiftKey: true });
  expect(ticked()).toEqual([100, 103, 105]);
  expect(document.activeElement).toBe(row(105));
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  await settle();
  expect(numbers(close)).toEqual([100, 103, 105]);
  expect(notice()!.textContent).toContain("3 pull requests closed");
});

test("one question names all of them, Escape in it sends nothing and a held Enter does not confirm", async () => {
  const { alpha, beta } = await twoComputers();
  const close = vi.spyOn(alpha, "setPullRequestState");
  const other = vi.spyOn(beta, "setPullRequestState");
  const account = vi.spyOn(beta, "account");
  await click(row(100, "alpha"), { ctrlKey: true });
  await click(row(103, "beta"), { ctrlKey: true });
  account.mockResolvedValue(ok({ state: "signed-in", login: "lee" }));
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  expect(account).toHaveBeenCalledWith({ refresh: true });
  expect(within(question()!).getByRole("heading").textContent).toBe("Close 2 pull requests?");
  expect(asked()).toEqual([
    "#100 Update the sidebar 100example/alpha · @ada",
    "#103 Update the sidebar 103example/beta · @lee",
  ]);
  const yes = within(question()!).getByRole("button", { name: "Close 2 pull requests" });
  expect(fireEvent.keyDown(yes, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(yes, { key: "Enter", isComposing: true })).toBe(false);
  await press("Escape", {}, yes);
  expect(question()).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(other).not.toHaveBeenCalled();
  expect(ticked()).toEqual([100, 103]);
});

test("a computer without a sign-in is named in the question and gets nothing", async () => {
  const { alpha, beta } = await twoComputers();
  const close = vi.spyOn(alpha, "setPullRequestState");
  const other = vi.spyOn(beta, "setPullRequestState");
  await click(row(100, "alpha"), { ctrlKey: true });
  await click(row(100, "beta"), { ctrlKey: true });
  const pending = deferred<Outcome<Reply<"account">>>();
  vi.spyOn(beta, "account").mockReturnValue(pending.promise);
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  const yes = () => within(question()!).getByRole<HTMLButtonElement>("button", { name: /^Close / });
  expect(yes().disabled).toBe(true);
  await act(async () => pending.resolve(ok({ state: "signed-out", message: "Sign in" })));
  expect(asked()[1]).toContain("Cannot be closed: no GitHub sign-in was found on beta.");
  expect(yes().textContent).toBe("Close 1 pull request");
  await click(yes());
  await settle();
  expect(numbers(close)).toEqual([100]);
  expect(other).not.toHaveBeenCalled();
});

test("three with one refusal go one after the other, and Try again asks only about that one", async () => {
  const { forge, close } = await setup();
  const answers = [deferred<void>(), deferred<void>(), deferred<void>()];
  close.mockRestore();
  const send = forge.setPullRequestState;
  let turn = 0;
  const calls = vi.spyOn(forge, "setPullRequestState").mockImplementation(async (params) => {
    const mine = turn++;
    await answers[mine]?.promise;
    if (params.number === 103 && mine === 1)
      return failed(
        "This GitHub sign-in may not do that in this repository.",
        "forge_no_permission",
      );
    return send(params);
  });
  await click(row(100), { ctrlKey: true });
  await click(row(105), { shiftKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  expect(ticked()).toEqual([]);
  expect(numbers(calls)).toEqual([100]);
  expect(list().textContent).toContain("Closing 1 of 3…");
  const reads = vi.spyOn(forge, "pullRequests");
  await click(row(106), { ctrlKey: true });
  const wait = within(bar()!).getByRole("button", { name: "Close" });
  expect(wait.getAttribute("aria-disabled")).toBe("true");
  expect(wait.getAttribute("aria-description")).toBe("Wait until the others are closed");
  row(106).focus();
  await press("Escape");
  await act(async () => answers[0]!.resolve());
  expect(numbers(calls)).toEqual([100, 103]);
  expect(list().textContent).toContain("Closing 2 of 3…");
  expect(within(list()).queryByRole("checkbox", { name: /^#100 / })).toBeNull();
  await act(async () => answers[1]!.resolve());
  expect(reads).not.toHaveBeenCalled();
  await act(async () => answers[2]!.resolve());
  await settle();
  expect(numbers(calls)).toEqual([100, 103, 105]);
  const open = reads.mock.calls.filter(
    ([params]) =>
      JSON.stringify(params?.filter) === JSON.stringify({ state: "open", sort: "updated" }),
  );
  expect(open).toHaveLength(1);
  expect(open[0]![0]!.refresh).toBe(true);
  expect(notice()!.textContent).toContain("2 pull requests closed, 1 not closed");
  expect(
    within(notice()!)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual([
    "#103 Update the sidebar 103example/p1 · This GitHub sign-in may not do that in this repository.",
  ]);
  await click(button("Try again"));
  expect(asked()).toEqual(["#103 Update the sidebar 103"]);
  await confirm();
  await settle();
  expect(numbers(calls)).toEqual([100, 103, 105, 103]);
  expect(notice()!.textContent).toBe("1 pull request closed");
});

test("a lost answer may be closed and is not tried again, and a merged one is named with its state", async () => {
  const { forge, close } = await setup();
  const detail = await forge.pullRequest({ number: 103 });
  if (!detail.ok) throw Error();
  close
    .mockResolvedValueOnce(failed("The server did not answer in time", "uncertain"))
    .mockResolvedValueOnce(
      ok({ pullRequest: { ...detail.value.pullRequest, state: "merged" } }) as Closed,
    );
  await click(row(100), { ctrlKey: true });
  await click(row(105), { shiftKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  await settle();
  expect(numbers(close)).toEqual([100, 103, 105]);
  expect(notice()!.textContent).toContain("1 pull request closed, 1 not closed, 1 may be closed");
  expect(notice()!.textContent).toContain("May be closed. The server did not answer in time");
  expect(notice()!.textContent).toContain("It is already merged.");
  expect(within(notice()!).queryByRole("button", { name: "Try again" })).toBeNull();
  await click(within(notice()!).getByRole("button", { name: "Dismiss" }));
  expect(notice()).toBeNull();
});

test("a rate limit ends the rest for its computer only", async () => {
  const { alpha, beta } = await twoComputers();
  const close = vi
    .spyOn(alpha, "setPullRequestState")
    .mockResolvedValueOnce(failed("The rate limit is reached.", "forge_rate_limited"));
  const other = vi.spyOn(beta, "setPullRequestState");
  for (const id of [100, 103])
    for (const folder of ["alpha", "beta"]) await click(row(id, folder), { ctrlKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  await settle();
  expect(numbers(close)).toEqual([100]);
  expect(numbers(other)).toEqual([100, 103]);
  expect(notice()!.textContent).toContain("2 pull requests closed, 1 not closed, 1 not tried");
  expect(notice()!.textContent).toContain("Not tried. The rate limit is reached.");
  await click(button("Try again"));
  expect(asked()).toHaveLength(2);
});

const noNetwork =
  "The computer with the server cannot reach GitHub: network is unreachable. Check its internet connection, then try again.";
const noNames = "check your internet connection or https://githubstatus.com";
const down = "GitHub has a problem of its own (HTTP 502). Try again in a few minutes.";
const mayHave = "The change may have happened. Load the item again. ";
test.each([
  [noNetwork, "2 pull requests closed, 1 not closed, 1 not tried", noNetwork, 2],
  [noNames, "2 pull requests closed, 1 not closed, 1 not tried", noNames, 2],
  [mayHave + noNetwork, "1 may be closed, 1 not tried", "May be closed. " + noNetwork, 1],
  [mayHave + noNames, "1 may be closed, 1 not tried", "May be closed. " + noNames, 1],
  [mayHave + down, "1 may be closed, 1 not tried", "May be closed. " + down, 1],
])(
  "without GitHub the rest of its computer is not tried: %s",
  async (message, counts, first, again) => {
    const { alpha, beta } = await twoComputers();
    const close = vi
      .spyOn(alpha, "setPullRequestState")
      .mockResolvedValue(failed(message, "forge_failed"));
    const other = vi.spyOn(beta, "setPullRequestState");
    for (const id of [100, 103])
      for (const folder of ["alpha", "beta"]) await click(row(id, folder), { ctrlKey: true });
    await click(within(bar()!).getByRole("button", { name: "Close" }));
    await confirm();
    await settle();
    expect(numbers(close)).toEqual([100]);
    expect(numbers(other)).toEqual([100, 103]);
    expect(notice()!.textContent).toContain(counts);
    expect(notice()!.textContent).toContain(first);
    expect(notice()!.textContent).toContain("Not tried. " + message.replace(mayHave, ""));
    await click(button("Try again"));
    expect(asked()).toHaveLength(again);
  },
);

test("Stop lets the request under way end and sends no other", async () => {
  const { forge, close } = await setup();
  const first = deferred<Closed>();
  close.mockReturnValueOnce(first.promise);
  await click(row(100), { ctrlKey: true });
  await click(row(105), { shiftKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  await click(button("Stop"));
  expect(list().textContent).toContain("Stopping…");
  const answer = await createMockForgeSource("p1").setPullRequestState({
    repository: { forge: "github", owner: "example", name: "p1" },
    login: "ada",
    number: 100,
    state: "closed",
  });
  await act(async () => first.resolve(answer));
  await settle();
  expect(forge.setPullRequestState).toHaveBeenCalledOnce();
  expect(notice()!.textContent).toContain("1 pull request closed, 2 not tried");
});

test("a run does not go on over a new connection", async () => {
  const { source, close } = await setup();
  const connection = (live: number): ConnectionStatus => ({
    source: "server",
    state: connectedState(live, "1", [], "local"),
    machine: null,
    live: true,
    tooOld: false,
  });
  let now = connection(1);
  source.getConnection = () => now;
  const first = deferred<Closed>();
  close.mockReturnValueOnce(first.promise);
  await click(row(100), { ctrlKey: true });
  await click(row(103), { shiftKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  now = connection(2);
  await act(async () =>
    first.resolve(failed("The connection to the server was lost before it answered", "uncertain")),
  );
  await settle();
  expect(close).toHaveBeenCalledOnce();
  await open();
  expect(notice()!.textContent).toContain("No pull request closed, 1 may be closed, 1 not tried");
  expect(notice()!.textContent).toContain("Not tried. The connection to the computer was lost.");
});

test("the run goes on without the page, and its end stays until it is dismissed or was seen", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { forge, close } = await setup();
  const send = createMockForgeSource("p1").setPullRequestState;
  const first = deferred<void>();
  close.mockImplementationOnce(async (params) => {
    await first.promise;
    return send(params);
  });
  await click(row(100), { ctrlKey: true });
  await click(row(103), { shiftKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  await confirm();
  await act(async () => showView({ kind: "new-session" } as never));
  expect(screen.queryByRole("region", { name: "Forge" })).toBeNull();
  await act(async () => first.resolve());
  await act(() => vi.advanceTimersByTimeAsync(closedNoticeMs * 2));
  expect(close).toHaveBeenCalledTimes(2);
  expect(forge.setPullRequestState).toBe(close);
  await act(async () => goBack());
  await settle();
  expect(notice()!.textContent).toBe("2 pull requests closed");
  await act(() => vi.advanceTimersByTimeAsync(closedNoticeMs));
  expect(notice()).toBeNull();
});

test("the item beside the list is read again once it was closed, and keeps what was written there", async () => {
  await setup();
  await click(row(100));
  await click(actionButton(forgeColumn("detail"), "Comment"));
  const field = () => within(forgeColumn("detail")).getByLabelText<HTMLTextAreaElement>("Comment");
  fireEvent.change(field(), { target: { value: "not sent yet" } });
  await click(row(100), { ctrlKey: true });
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  expect(asked()).toHaveLength(1);
  await confirm();
  await settle();
  expect(actionButton(forgeColumn("detail"), "Reopen")).toBeTruthy();
  expect(field().value).toBe("not sent yet");
});

test("fifty are the most, for one more tick and for a range", async () => {
  const { forge } = await setup();
  const all = await forge.pullRequests({ limit: 50, filter: { state: "open" } });
  if (!all.ok) throw Error();
  const items = Array.from({ length: 60 }, (_, i) => ({
    ...all.value.items[0]!,
    number: 200 + i,
    updatedAt: 1000 - i,
  }));
  vi.spyOn(forge, "pullRequests").mockImplementation(async () =>
    ok({ ...all.value, items, next: null, total: 60 }),
  );
  await click(button("Refresh"));
  await settle();
  await click(row(200), { ctrlKey: true });
  await click(row(259), { shiftKey: true });
  expect(ticked()).toHaveLength(50);
  expect(ticked().at(-1)).toBe(249);
  expect(bar()!.textContent).toContain("50 is the most at once.");
  await click(row(249), { ctrlKey: true });
  expect(bar()!.textContent).not.toContain("the most");
  await click(row(255), { ctrlKey: true });
  await click(row(256), { ctrlKey: true });
  expect(ticked()).toHaveLength(50);
  expect(ticked().at(-1)).toBe(255);
  expect(bar()!.textContent).toContain("50 is the most at once.");
});

test("reading again keeps a tick, and a filter or a merge takes it away, also in the question", async () => {
  const { forge } = await setup();
  await click(row(100), { ctrlKey: true });
  await click(row(103), { shiftKey: true });
  await click(button("Load more"));
  await click(button("Refresh"));
  await settle();
  expect(ticked()).toEqual([100, 103]);
  const refresh = button("Refresh");
  await click(within(bar()!).getByRole("button", { name: "Close" }));
  expect(asked()).toHaveLength(2);
  const read = forge.pullRequests;
  vi.spyOn(forge, "pullRequests").mockImplementation(async (params) => {
    const page = await read(params);
    if (!page.ok) return page;
    const items = page.value.items.map((each) =>
      each.number === 100 ? { ...each, state: "merged" as const } : each,
    );
    return ok({ ...page.value, items });
  });
  await click(refresh);
  await settle();
  expect(asked()).toEqual(["#103 Update the sidebar 103"]);
  await press("Escape", {}, question()!);
  expect(ticked()).toEqual([103]);
  await act(async () => {
    fireEvent.change(within(list()).getByLabelText("Search"), { target: { value: "sidebar" } });
  });
  expect(ticked()).toEqual([]);
});

test("the list of all folders keeps ticks while it is read again, and cannot close them meanwhile", async () => {
  const { alpha } = await twoComputers();
  await click(row(100, "alpha"), { ctrlKey: true });
  await click(row(103, "beta"), { ctrlKey: true });
  const read = alpha.pullRequests;
  const held = deferred<void>();
  vi.spyOn(alpha, "pullRequests").mockImplementation(async (params) => {
    await held.promise;
    return read(params);
  });
  await click(button("Refresh"));
  const close = () => within(bar()!).getByRole("button", { name: "Close" });
  expect(bar()!.textContent).toContain("2 selected");
  expect(close().getAttribute("aria-disabled")).toBe("true");
  await act(async () => held.resolve());
  await settle();
  expect(ticked()).toEqual([100, 103]);
  expect(close().getAttribute("aria-disabled")).not.toBe("true");
});

test.each(["issues", "runs"] as const)("%s have no box, and Ctrl+click opens them", async (tab) => {
  await setup();
  await open("p1", tab);
  expect(within(list()).queryByRole("checkbox")).toBeNull();
  const id = tab === "issues" ? 2 : 1002;
  await click(row(id), { ctrlKey: true });
  expect(bar()).toBeNull();
  expect(row(id).getAttribute("aria-current")).toBe("true");
});
