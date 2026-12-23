import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import type { ListedRepository } from "@whaleshark/protocol";
import { getMemory } from "../new-session";
import { ok } from "../sessions";
import { openAddProject } from "../shell";
import {
  createMockSource,
  currentView,
  getHistory,
  type MockOptions,
  renderApp,
} from "../test/app";
import { connectedState, fakeServer, result, sourceOf } from "../test/server";
import { project } from "../test/sessions";
import { fakeSignIn, signInFrom } from "../test/sign-in";
import { restoreRealTimers } from "../test/timers";

const dialog = () => screen.getByRole("dialog", { name: "Add project" });
const form = () => within(dialog());
const field = () =>
  form().getByLabelText<HTMLInputElement>("Search your repositories, or paste an address");
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const enter = () => fireEvent.keyDown(field(), { key: "Enter" });
const list = () => within(form().getByRole("list", { name: "Your repositories" }));
const rows = () => list().queryAllByRole("button");
const names = () => rows().map((row) => row.textContent);
const click = (element: HTMLElement) => act(async () => void fireEvent.click(element));

afterEach(() => {
  restoreRealTimers();
});

const repository = (name: string, more: Partial<ListedRepository> = {}): ListedRepository => ({
  owner: "ada",
  name,
  private: false,
  description: "",
  ...more,
});

async function open(options: MockOptions = {}, projects = [] as ReturnType<typeof project>[]) {
  const source = createMockSource({ projects, sessions: [] }, options);
  const start = vi.spyOn(source, "startClone");
  const ask = vi.spyOn(source, "listRepositories");
  renderApp({ source });
  await act(async () => openAddProject("elsewhere", undefined, "github"));
  return { source, start, ask };
}

describe("the list", () => {
  const repositories = [
    repository("engine", { private: true, description: "Weaves algebraic patterns" }),
    repository("notes"),
  ];

  test("shows each repository with its lock and description, and one press clones it", async () => {
    const { start, source } = await open({ repositories: { repositories } });
    expect(names()).toEqual(["Clone ada/engine, private", "Clone ada/notes"]);
    const [engine] = rows();
    expect(document.getElementById(engine!.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Weaves algebraic patterns",
    );
    vi.useFakeTimers();
    await click(engine!);
    expect(start).toHaveBeenCalledExactlyOnceWith({ url: "https://github.com/ada/engine.git" });
    expect(form().getByRole("region", { name: "Clone of ada/engine" })).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    const added = source.getState()!.projects[0]!;
    expect(added.path).toMatch(/\/projects\/engine$/);
    expect(getMemory().project).toBe(added.id);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: /^Clone of/ })).toBeNull();
  });

  test("says which is a project already, and opens that one instead", async () => {
    const { start } = await open(
      {
        repositories: {
          repositories,
          projects: [{ project: "p1", owner: "Ada", name: "Engine" }],
        },
      },
      [project("p0", "other", "/other"), project("p1", "engine", "/engine")],
    );
    expect(names()[0]).toBe("Open ada/engine, private, already a project");
    await click(rows()[0]!);
    expect(start).not.toHaveBeenCalled();
    expect(getMemory().project).toBe("p1");
    expect(currentView(getHistory()).kind).toBe("new");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("goes on with Show more, and searches at GitHub for those not loaded", async () => {
    const many = Array.from({ length: 5 }, (_, i) => repository(`tool-${i}`));
    const { ask } = await open({ repositories: { repositories: many, pageSize: 2 } });
    expect(names()).toHaveLength(2);
    await click(form().getByRole("button", { name: "Show more" }));
    expect(names()).toHaveLength(4);
    vi.useFakeTimers();
    type("tool-4");
    expect(names()).toEqual([]);
    expect(form().getByText("Searching…")).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(300));
    expect(ask).toHaveBeenLastCalledWith({ query: "tool-4" });
    expect(names()).toEqual(["Clone ada/tool-4"]);
    type("");
    expect(names()).toHaveLength(4);
  });

  test("a search of a list that is whole asks nothing, and says when nothing matches", async () => {
    const { ask } = await open({ repositories: { repositories } });
    type("algebraic eng");
    expect(names()).toEqual(["Clone ada/engine, private"]);
    type("nothing");
    expect(form().getByText(/^No repository of yours matches/)).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  test("the arrow keys go from the field through the rows and back, and Enter goes to the first", async () => {
    const { start } = await open({ repositories: { repositories } });
    enter();
    expect(document.activeElement).toBe(rows()[0]);
    fireEvent.keyDown(rows()[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.keyDown(rows()[1]!, { key: "ArrowDown" });
    fireEvent.keyDown(rows()[1]!, { key: "ArrowUp" });
    fireEvent.keyDown(rows()[0]!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(field());
    expect(start).not.toHaveBeenCalled();
  });

  test("says that an account has none, and leaves the address", async () => {
    await open({ repositories: { repositories: [] } });
    expect(form().getByText(/^This GitHub account has no repositories yet/)).toBeTruthy();
    type("ada/engine");
    expect(form().getByRole("button", { name: "Clone" })).toBeTruthy();
  });
});

test("the field takes any address, and Enter clones what it offers", async () => {
  const { start } = await open();
  start.mockResolvedValue({ ok: false, failure: { message: "Not now" } });
  for (const [text, label, url] of [
    ["https://github.com/ada/engine", "ada/engine", "https://github.com/ada/engine.git"],
    [
      "https://github.com/ada/engine/pull/7/files",
      "ada/engine",
      "https://github.com/ada/engine.git",
    ],
    ["ada/engine", "ada/engine", "https://github.com/ada/engine.git"],
    ["git@github.com:ada/engine.git", "ada/engine", "git@github.com:ada/engine.git"],
    ["ssh://git@forge.example/ada/engine", undefined, "ssh://git@forge.example/ada/engine"],
  ] as const) {
    type(text);
    expect(form().getByText(label ?? text), text).toBeTruthy();
    await act(async () => enter());
    expect(start, text).toHaveBeenLastCalledWith({ url });
  }
  expect(form().getByRole("alert").textContent).toBe("Not now");
  type("https://github.com/settings");
  expect(form().getByRole("alert").textContent).toContain("does not name a repository");
});

test("signed out, the app's sign-in brings the list, and a public address needs none", async () => {
  const signIn = fakeSignIn();
  const { source, start } = await open({
    forgeSignIn: signIn,
    repositories: { account: "signed-out" },
  });
  expect(form().queryByRole("list", { name: "Your repositories" })).toBeNull();
  type("https://github.com/ada/engine");
  start.mockResolvedValue(ok("clone"));
  expect(form().getByRole<HTMLButtonElement>("button", { name: "Clone" }).disabled).toBe(false);
  type("");
  vi.spyOn(source, "listRepositories").mockResolvedValue(
    ok({ repositories: [repository("engine")], next: null, complete: true }),
  );
  await signInFrom(dialog, signIn);
  expect(names()).toEqual(["Clone ada/engine"]);
  expect(source.listRepositories).toHaveBeenLastCalledWith({ refresh: true });
});

test("without GitHub's tool the app's own help shows, and a failure can be tried again", async () => {
  await open({ repositories: { account: "unavailable" } });
  expect(form().getByRole("link", { name: "How to install GitHub's tool" })).toBeTruthy();
  expect(form().getByRole("button", { name: "Check again" })).toBeTruthy();
});

test("a private clone refused for want of a sign-in offers it, and goes on after it", async () => {
  const signIn = fakeSignIn();
  const { source, start } = await open({ forgeSignIn: signIn });
  vi.useFakeTimers();
  type("ada/restricted");
  await act(async () => enter());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  vi.useRealTimers();
  const region = () => form().getByRole("region", { name: "Clone of ada/restricted" });
  expect(within(region()).getByRole("button", { name: "Try again" })).toBeTruthy();
  fireEvent.click(within(region()).getByRole("button", { name: "Sign in to GitHub" }));
  await click(screen.getByRole("button", { name: "Get a code" }));
  await signIn.tell({ state: "signed-in", login: "ada", git: "set-up" });
  await click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(start).toHaveBeenLastCalledWith(
    expect.objectContaining({ url: "https://github.com/ada/restricted.git" }),
  );
  expect(start.mock.lastCall![0]).not.toHaveProperty("name");
  expect(source.getClones().dismissed.size).toBe(1);
});

describe("a person who never saw the first run finds it", () => {
  test("as a tab of Add project and as a command for github and for clone", async () => {
    const { user } = renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    for (const words of ["github", "clone"]) {
      await user.keyboard("{Control>}k{/Control}");
      await user.keyboard(words);
      await user.click(await screen.findByRole("option", { name: /Add project from GitHub/ }));
      const tab = form().getByRole("tab", { name: "From GitHub" });
      expect(tab.getAttribute("aria-selected")).toBe("true");
      fireEvent.click(form().getByRole("button", { name: "Close" }));
    }
  });

  test("in the project choice of New session, with projects and without", async () => {
    const alpha = project("p1", "alpha", "/alpha");
    const { user, unmount } = renderApp({
      source: createMockSource({ projects: [alpha], sessions: [] }),
    });
    await user.click(screen.getByRole("combobox", { name: "Project" }));
    await user.click(await screen.findByRole("option", { name: "From GitHub" }));
    expect(field()).toBeTruthy();
    expect(getMemory().project).not.toBe("from-github");
    unmount();
    renderApp({ source: createMockSource({ projects: [], sessions: [] }) });
    fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "From GitHub" }));
    expect(field()).toBeTruthy();
  });
});

test("a server that lists is asked for the list and the projects, and chooses folder and name", async () => {
  const features = ["github-repositories"];
  const fake = fakeServer(connectedState(1, "0", features, "local"), true);
  renderApp({ source: sourceOf(fake), desktop: {} });
  await act(async () => {});
  await act(async () => {
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] });
    fake.replyTo("clones.subscribe", result({ clones: [] }));
    openAddProject("elsewhere", undefined, "github");
  });
  expect(fake.requests.find((r) => r.method === "forge.repositories")?.params).toEqual({
    forge: "github",
  });
  await act(async () => {
    fake.replyTo(
      "forge.repositories",
      result({ repositories: [repository("engine")], next: null, complete: true }),
    );
    fake.replyTo("projects.repositories", result({ projects: [] }));
  });
  await click(rows()[0]!);
  expect(fake.requests.find((r) => r.method === "projects.clone")?.params).toEqual({
    url: "https://github.com/ada/engine.git",
  });
});
