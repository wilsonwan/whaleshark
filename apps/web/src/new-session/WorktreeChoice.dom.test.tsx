import { openSettings } from "../shell/overlays";
import { act, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { draftFor, uploaded } from "../composer/drafts";
import type { Bases, StartOutcome } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { sampleBases } from "../sessions/mock-worktrees";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { createAgentSource, openSession, deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { chooseMode, closePicker, picker as agentPicker } from "../test/composer-picker";
import { project, session } from "../test/sessions";
import { newSessionKey } from "./memory";

function setup(bases = sampleBases()) {
  const source = createMockSource({
    projects: [project("p1"), project("p2")],
    sessions: [],
    bases: { p1: bases },
  });
  return source;
}
const message = () => screen.getByRole("textbox", { name: "Message" });
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
const checkbox = (name = "Worktree") => screen.getByRole("checkbox", { name });
const picker = (name = "Base") => screen.getByRole("combobox", { name });
function enabled() {
  const bases = sampleBases();
  bases.defaults.worktreeByDefault = true;
  return bases;
}
test("the project default, tab order and searchable branches", async () => {
  const bases = enabled();
  bases.default = { kind: "remote", remote: "elsewhere", branch: "old", fetch: false };
  bases.local = [
    ...bases.local,
    ...Array.from({ length: 10 }, (_, i) => ({ branch: "feature-" + i })),
  ];
  bases.truncated = true;
  bases.omitted = 2;
  const source = setup(bases);
  const { user } = renderApp({ source });
  await screen.findByRole("combobox", { name: "Base" });
  expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
  expect(checkbox().getAttribute("aria-checked")).toBe("true");
  expect(picker().textContent).toContain("elsewhere/old");
  expect(screen.queryByRole("checkbox", { name: "Fetch first" })).toBeNull();
  picker("Project").focus();
  for (const element of [checkbox(), picker()]) {
    await user.tab();
    expect(document.activeElement).toBe(element);
  }
  await user.click(picker());
  const search = await screen.findByPlaceholderText("Search branches…");
  expect(screen.getByText(/More branches not shown.*2 names/)).toBeTruthy();
  expect(screen.getAllByRole("option", { name: /^main/ })).toHaveLength(1);
  expect(screen.getByRole("option", { name: "main Current" })).toBeTruthy();
  await user.type(search, "feature-9");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option", { name: "feature-9" })).toBeTruthy();
  await user.clear(search);
  await user.click(screen.getByRole("option", { name: "main Current" }));
  expect(screen.queryByRole("checkbox", { name: "Fetch first" })).toBeNull();
  const start = vi.spyOn(source, "startSession").mockResolvedValue({
    outcome: "not-started",
    failure: { code: "not_found", message: "No subfolder" },
  });
  await user.type(message(), "hello{Enter}");
  expect(start.mock.calls[0]?.[0].worktree).toEqual({ base: { kind: "local", branch: "main" } });
  expect(await screen.findByText("No subfolder")).toBeTruthy();
  expect(screen.queryByText("Start without fetching")).toBeNull();
  await user.click(picker("Project"));
  await user.click(await screen.findByRole("option", { name: "p2" }));
  await waitFor(() => expect(checkbox().getAttribute("aria-checked")).toBe("false"));
});
test("loading blocks Send and late bases cannot change a different project", async () => {
  const source = setup();
  let answer!: (value: Outcome<Bases>) => void;
  vi.spyOn(source, "listBases").mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const { user } = renderApp({ source });
  await user.type(message(), "hello{Enter}");
  expect(send().disabled).toBe(true);
  expect(screen.getByText(/Loading worktree/)).toBeTruthy();
  await user.click(picker("Project"));
  await user.click(await screen.findByRole("option", { name: "p2" }));
  await waitFor(() => expect(send().disabled).toBe(false));
  await act(async () => answer(ok(enabled())));
  expect(checkbox().getAttribute("aria-checked")).toBe("false");
});
test.each([
  ["git_unavailable", "Git 2.34.0 is required"],
  ["not_a_repository", "This project's folder is not in a Git repository"],
  ["unknown_method", "Update the server to use worktrees."],
])("a %s failure explains the disabled choice and can be retried", async (code, reason) => {
  const source = setup();
  vi.spyOn(source, "listBases").mockResolvedValueOnce(failed("Git 2.34.0 is required", code));
  const { user } = renderApp({ source });
  expect((await screen.findByText(reason)).tabIndex).toBe(0);
  expect(checkbox().hasAttribute("data-disabled")).toBe(true);
  await user.type(message(), "plain");
  expect(send().disabled).toBe(false);
  await user.click(screen.getByText("Try again"));
  await user.click(checkbox());
  expect(picker()).toBeTruthy();
});
test("unborn Current blocks a worktree until a usable base is chosen", async () => {
  const bases = enabled();
  bases.current.commit = null;
  bases.default = { kind: "current" };
  bases.remote = [];
  const { user } = renderApp({ source: setup(bases) });
  await user.type(message(), "test");
  expect(screen.getByText("Current has no commit yet.")).toBeTruthy();
  expect(send().disabled).toBe(true);
  await user.click(picker());
  expect(screen.queryByText("Remote branches")).toBeNull();
  expect(
    (await screen.findByRole("option", { name: /^Current/ })).getAttribute("aria-disabled"),
  ).toBe("true");
  await user.click(await screen.findByRole("option", { name: "release" }));
  expect(send().disabled).toBe(false);
});
test("detached Current, and branch errors return to the message", async () => {
  const bases = enabled();
  bases.current = { branch: null, commit: "abcdef0" };
  bases.default = { kind: "current" };
  const source = setup(bases);
  const { user } = renderApp({ source });
  await user.type(message(), "hello");
  expect(picker().textContent).toContain("Detached at abcdef0");
  const start = vi.spyOn(source, "startSession");
  for (const code of ["invalid_branch", "branch_exists"]) {
    start.mockResolvedValueOnce({ outcome: "not-started", failure: { code, message: code } });
    await user.click(send());
    expect(await screen.findByText(code)).toBeTruthy();
    expect(document.activeElement).toBe(message());
  }
});
test("nothing can be chosen during a start, and changing permission mode and back drops the retry", async () => {
  const source = setup(enabled());
  const starting = deferred<StartOutcome>();
  const start = vi.spyOn(source, "startSession").mockReturnValueOnce(starting.promise);
  const { user } = renderApp({ source });
  await user.type(message(), "hello");
  await user.click(send());
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    mode: "full-access",
    worktree: { base: { kind: "remote", fetch: true } },
  });
  expect(agentPicker().disabled).toBe(true);
  for (const control of [picker("Project"), picker(), checkbox()])
    expect(control.hasAttribute("data-disabled")).toBe(true);
  await act(async () =>
    starting.resolve({
      outcome: "not-started",
      failure: { code: "fetch_failed", message: "Sign in first" },
    }),
  );
  expect(await screen.findByText("Sign in first")).toBeTruthy();
  expect(screen.getByText("Start without fetching")).toBeTruthy();
  await chooseMode(user, "Ask for everything");
  expect(screen.queryByText("Start without fetching")).toBeNull();
  await chooseMode(user, "Full access");
  await closePicker(user);
  expect(screen.queryByText("Start without fetching")).toBeNull();
});

test("fetch retry preserves every input except fetch, needs a press and goes away on edit", async () => {
  const source = setup(enabled());
  const start = vi.spyOn(source, "startSession").mockResolvedValue({
    outcome: "not-started",
    failure: { message: "Sign in first", code: "fetch_failed" },
  });
  const { user } = renderApp({ source });
  await user.type(message(), "hello");
  act(() =>
    draftFor(newSessionKey, "local").update({
      chips: uploaded([{ id: "upload", name: "note", size: 1, kind: "file", mediaType: null }]),
    }),
  );
  await user.click(send());
  expect(start).toHaveBeenCalledTimes(1);
  const original = start.mock.calls[0]![0];
  const base = { kind: "remote", remote: "origin", branch: "main", fetch: true };
  expect(original.worktree).toEqual({ base });
  expect(original.attachments).toEqual(["upload"]);
  expect(screen.getByText("Sign in first")).toBeTruthy();
  await user.click(await screen.findByText("Start without fetching"));
  expect(start.mock.calls[1]?.[0]).toEqual({
    ...original,
    worktree: { base: { ...base, fetch: false } },
  });
  expect(screen.queryByText("Start without fetching")).toBeNull();
  await user.click(send());
  await screen.findByText("Start without fetching");
  await user.type(message(), "2");
  expect(screen.queryByText("Start without fetching")).toBeNull();
});
test.each([
  ["files", "1,000 files"],
  ["bytes", "100 MiB"],
  ["time", "30 seconds"],
  ["future", "future"],
  [null, null],
])("copy limit %s with no skipped paths", async (limit, label) => {
  const source = setup(enabled());
  let finish!: (result: StartOutcome) => void;
  vi.spyOn(source, "startSession").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { user } = renderApp({ source });
  await user.type(message(), "test");
  await user.click(send());
  expect(screen.getByText("Creating the worktree…")).toBeTruthy();
  await act(async () => {
    source.put({ sessions: [session("new")] });
    finish({
      outcome: "started",
      session: "new",
      copied: { files: 2, bytes: 1, limit, skipped: [], skippedCount: 0 },
    });
  });
  await screen.findByPlaceholderText("Send a message");
  if (label) {
    expect(
      screen
        .getByText("Copy limit reached (" + label + ").")
        .closest("[aria-live]")
        ?.getAttribute("aria-live"),
    ).toBe("polite");
    await user.click(screen.getByText("Dismiss"));
  }
  expect(screen.queryByText(/files copied/)).toBeNull();
});
test("a first send failure shows the copy notice with only five paths and the total remaining", async () => {
  const source = setup(enabled());
  vi.spyOn(source, "startSession").mockImplementation(async () => {
    source.put({ sessions: [session("new")] });
    return {
      outcome: "not-sent",
      session: "new",
      failure: { code: "fetch_failed", message: "Send failed" },
      copied: {
        files: 3,
        bytes: 1,
        limit: null,
        skippedCount: 25,
        skipped: Array.from({ length: 20 }, (_, i) => ({ path: "file" + i, reason: "unfamiliar" })),
      },
    };
  });
  const { user } = renderApp({ source });
  await user.type(message(), "test{Enter}");
  expect(await screen.findByText("Send failed")).toBeTruthy();
  expect(screen.getByText(/3 files copied/)).toBeTruthy();
  expect(screen.getAllByText(/unfamiliar/)).toHaveLength(5);
  expect(screen.getByText("20 more skipped")).toBeTruthy();
  expect(screen.queryByText("Start without fetching")).toBeNull();
});

test("a checked choice survives a reconnect failure until the user explicitly chooses the project folder", async () => {
  const source = createAgentSource({ sessions: [session("a")] });
  const list = vi.spyOn(source, "listBases");
  const start = vi
    .spyOn(source, "startSession")
    .mockResolvedValue({ outcome: "not-started", failure: { message: "Refused" } });
  const { user } = renderApp({ source });
  await user.type(message(), "keep");
  await user.click(checkbox());
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name: "release" }));
  await openSession();
  await user.keyboard("{Control>}n{/Control}");
  expect((await screen.findByRole("combobox", { name: "Base" })).textContent).toBe("release");
  list.mockResolvedValueOnce(failed("Git unavailable", "git_unavailable"));
  act(() => source.reconnect());
  await screen.findByText("Git unavailable");
  expect(checkbox().getAttribute("aria-checked")).toBe("true");
  await user.type(message(), "{Enter}");
  expect(start).not.toHaveBeenCalled();
  await user.click(screen.getByText("Use project folder"));
  await user.click(send());
  expect(start.mock.calls[0]![0].worktree).toBeUndefined();
});

test("a reconnect drops an old list and a late start reply without replaying it", async () => {
  const source = createAgentSource({ sessions: [] });
  const listing = deferred<Outcome<Bases>>();
  vi.spyOn(source, "listBases").mockReturnValueOnce(listing.promise);
  const starting = deferred<StartOutcome>();
  const start = vi.spyOn(source, "startSession").mockReturnValueOnce(starting.promise);
  const { user } = renderApp({ source });
  act(() => source.reconnect());
  await user.type(message(), "stay");
  await act(async () => listing.resolve(ok(enabled())));
  expect(checkbox().getAttribute("aria-checked")).toBe("false");
  await user.click(checkbox());
  await user.click(send());
  act(() => source.reconnect());
  await act(async () =>
    starting.resolve({
      outcome: "not-started",
      failure: { code: "fetch_failed", message: "Stale refusal" },
    }),
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(screen.queryByText("Stale refusal")).toBeNull();
  expect(screen.queryByText("Start without fetching")).toBeNull();
  expect(await screen.findByText(/Check the session list/)).toBeTruthy();
});

test("a checked project default keeps a draft out of the project folder after a failed reload", async () => {
  const source = createAgentSource({ sessions: [] });
  vi.spyOn(source, "listBases")
    .mockResolvedValueOnce(ok(enabled()))
    .mockResolvedValueOnce(failed("Timed out"));
  const start = vi
    .spyOn(source, "startSession")
    .mockResolvedValue({ outcome: "not-started", failure: { message: "Refused" } });
  const { user } = renderApp({ source });
  await user.type(message(), "first");
  expect(checkbox().getAttribute("aria-checked")).toBe("true");
  act(() => source.reconnect());
  await screen.findByText("Timed out");
  await user.type(message(), "{Enter}");
  expect(start).not.toHaveBeenCalled();
  expect(checkbox().getAttribute("aria-checked")).toBe("true");
  expect(send().disabled).toBe(true);
  await user.click(screen.getByText("Use project folder"));
  await user.click(send());
  expect(start.mock.calls[0]![0].worktree).toBeUndefined();
});

test("the latest project's base remains usable when the previous list arrives last", async () => {
  const source = setup();
  const first = deferred<Outcome<Bases>>();
  const second = enabled();
  second.default = { kind: "local", branch: "release" };
  vi.spyOn(source, "listBases")
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(ok(second));
  const start = vi
    .spyOn(source, "startSession")
    .mockResolvedValue({ outcome: "not-started", failure: { message: "Refused" } });
  const { user } = renderApp({ source });
  await user.click(picker("Project"));
  await user.click(await screen.findByRole("option", { name: "p2" }));
  expect(picker().textContent).toBe("release");
  await act(async () => first.resolve(ok(enabled())));
  expect(picker().textContent).toBe("release");
  await user.type(message(), "go{Enter}");
  expect(start.mock.calls[0]?.[0]).toMatchObject({
    project: "p2",
    worktree: { base: second.default },
  });
});

test("a base reveals hidden characters while sending the original name", async () => {
  const bases = enabled();
  const name = "my\u200bbranch";
  bases.local = [...bases.local, { branch: name }];
  const source = setup(bases);
  const start = vi
    .spyOn(source, "startSession")
    .mockResolvedValue({ outcome: "not-started", failure: { message: "Refused" } });
  const { user } = renderApp({ source });
  await user.type(message(), "hello");
  await user.click(picker());
  const option = await screen.findByRole("option", { name: "my[U+200B]branch" });
  expect(option.querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
  await user.click(option);
  expect(picker().querySelector('[data-hidden-character="U+200B"]')).toBeTruthy();
  await user.click(send());
  expect(start.mock.calls[0]?.[0].worktree).toEqual({ base: { kind: "local", branch: name } });
});

test.each([true, false])(
  "remote worktree fetch follows the Worktrees settings (%s)",
  async (fetch) => {
    const bases = enabled();
    bases.default = { kind: "remote", remote: "origin", branch: "main", fetch: false };
    const source = setup(bases);
    const start = vi.spyOn(source, "startSession").mockResolvedValue({
      outcome: "not-started",
      failure: { code: "not_found", message: "No folder" },
    });
    const { user } = renderApp({ source });
    await screen.findByRole("combobox", { name: "Base" });
    act(() => openSettings("worktrees"));
    const toggle = await screen.findByRole("switch", { name: "Fetch before creating a worktree" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    if (!fetch) await user.click(toggle);
    await user.keyboard("{Escape}");
    await user.type(message(), "hello{Enter}");
    expect(start.mock.calls[0]?.[0].worktree).toEqual({ base: { ...bases.default, fetch } });
  },
);
