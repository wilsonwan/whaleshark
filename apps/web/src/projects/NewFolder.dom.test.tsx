import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { NoCommit } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory } from "../history";
import { failed, ok } from "../sessions";
import { closeAddProject, getOverlays, openAddProject } from "../shell";
import { createMockSource, folder, renderApp, type TreeFolder } from "../test/app";
import { connectedState, fakeServer, onLocal, result, sourceOf } from "../test/server";
import { restoreRealTimers } from "../test/timers";
import { freeNameDelayMs } from "./make-folder";

const form = () => within(screen.getByRole("dialog", { name: "Add folder" }));
const name = () => form().getByLabelText<HTMLInputElement>("Name of the new folder");
const button = (label: string) => form().getByRole<HTMLButtonElement>("button", { name: label });
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

afterEach(() => {
  restoreRealTimers();
});

const homeWith = (u: TreeFolder) => ({ home: "/home/u", root: folder({ home: folder({ u }) }) });

async function open(u = folder({ Documents: folder() })) {
  const source = createMockSource({ projects: [], sessions: [], folders: homeWith(u) });
  renderApp({ source });
  await act(async () => openAddProject());
  await act(async () => fireEvent.click(button("New folder")));
  return source;
}

describe("a new folder", () => {
  test("has the focus on its name, and Enter makes the project and opens a new session", async () => {
    const source = await open();
    await waitFor(() => expect(document.activeElement).toBe(name()));
    expect(button("Make folder").disabled).toBe(true);
    type(name(), "  My first app ");
    expect(form().getByText("~/projects/My first app")).toBeTruthy();
    await act(async () => fireEvent.keyDown(name(), { key: "Enter" }));
    expect(source.getState()!.projects).toMatchObject([
      { name: "My first app", path: "/home/u/projects/My first app" },
    ]);
    expect(getOverlays()).toMatchObject({ addProject: null, settings: null });
    expect(currentView(getHistory())).toEqual({ kind: "new" });
    expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain(
      "My first app",
    );
  });

  test("goes where the setting of the computer says", async () => {
    const source = await open(folder({ work: folder() }));
    await act(async () => {
      await source.updateSettings({ projectsFolder: "/home/u/work" });
    });
    act(closeAddProject);
    await act(async () => openAddProject());
    await act(async () => fireEvent.click(button("New folder")));
    type(name(), "site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/work/site" }]);
  });

  test("leads back to the one field", async () => {
    await open();
    fireEvent.click(button("Back"));
    expect(form().getByLabelText("A folder, or owner/name on GitHub")).toBeTruthy();
  });

  test("says what is wrong with a name, and with one in use, until it changes", async () => {
    const source = await open(folder({ projects: folder({ taken: folder() }) }));
    for (const bad of ["a/b", "-x", "..", "x".repeat(256)]) {
      type(name(), bad);
      expect(form().getByRole("alert").textContent, bad).toContain("Choose another name.");
      expect(button("Make folder").disabled).toBe(true);
    }
    type(name(), "taken");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(form().getByRole("alert").textContent).toBe(
      "There is already something named taken in ~/projects. Press again to make taken-2.",
    );
    expect(name().value).toBe("taken");
    expect(source.getState()!.projects).toEqual([]);
    type(name(), "free");
    expect(form().getByRole("alert").textContent).toBe("");
  });

  test("can go elsewhere", async () => {
    const source = await open(folder({ work: folder() }));
    type(name(), "site");
    fireEvent.click(button("Change where the folder goes"));
    const picker = within(
      await screen.findByRole("dialog", { name: "Choose where the folder goes" }),
    );
    fireEvent.doubleClick(await picker.findByRole("option", { name: "work" }));
    await picker.findByRole("listbox", { name: /^Folders in \/home\/u\/work/ });
    fireEvent.click(picker.getByRole("button", { name: "Use this folder" }));
    expect(form().getByText("/home/u/work/site")).toBeTruthy();
    expect(name().value).toBe("site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/work/site" }]);
  });
});

const wait = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const holdTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const described = () =>
  document.getElementById(name().getAttribute("aria-describedby") ?? "")?.textContent;
const shows = (path: string) => expect(form().getByText(path)).toBeTruthy();

describe("a name that is taken", () => {
  const taken = () => folder({ work: folder(), projects: folder({ site: folder() }) });

  test("shows the free one with its path after a pause, asked for once, and that one is made", async () => {
    const source = await open(taken());
    const ask = vi.spyOn(source, "freeName");
    holdTime();
    type(name(), "sit");
    type(name(), "site");
    shows("~/projects/site");
    await wait(freeNameDelayMs - 1);
    expect(ask).not.toHaveBeenCalled();
    await wait(1);
    expect(ask.mock.calls).toEqual([[{ name: "site", parent: undefined }]]);
    shows("~/projects/site-2");
    expect(described()).toBe(
      "Makes a folder with Git and a README on This server: ~/projects/site-2" +
        "site is taken, so this one is called site-2.",
    );
    await wait(5000);
    expect(ask).toHaveBeenCalledOnce();
    await act(async () => fireEvent.keyDown(name(), { key: "Enter" }));
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/projects/site-2" }]);
  });

  test("is sent as typed before the answer, and after the refusal the second press makes the free one", async () => {
    const source = await open(taken());
    const make = vi.spyOn(source, "createProject");
    type(name(), "site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(form().getByRole("alert").textContent).toBe(
      "There is already something named site in ~/projects. Press again to make site-2.",
    );
    expect(name().value).toBe("site");
    shows("~/projects/site-2");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(make.mock.calls.map(([{ name }]) => name)).toEqual(["site", "site-2"]);
    expect(getOverlays().addProject).toBeNull();
  });

  test("keeps the words without a number when there is no free name", async () => {
    const source = await open(taken());
    vi.spyOn(source, "freeName").mockResolvedValue(failed("All are taken", "already_exists"));
    type(name(), "site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(form().getByRole("alert").textContent).toBe(
      "There is already something named site in ~/projects. Choose another name.",
    );
    shows("~/projects/site");
  });

  test("is asked about again after another refusal, and an answer for an older text changes nothing", async () => {
    const source = await open(taken());
    const answers: ((free: string) => void)[] = [];
    const ask = vi
      .spyOn(source, "freeName")
      .mockImplementation(
        () => new Promise((resolve) => answers.push((free) => resolve(ok(free)))),
      );
    holdTime();
    type(name(), "site");
    await wait(freeNameDelayMs);
    type(name(), "other");
    await act(async () => answers[0]!("site-2"));
    shows("~/projects/other");
    type(name(), "site");
    shows("~/projects/site");
    await wait(freeNameDelayMs);
    await act(async () => answers[1]!("site-3"));
    shows("~/projects/site-3");
    vi.spyOn(source, "createProject").mockResolvedValueOnce(failed("The disk is full."));
    await act(async () => fireEvent.click(button("Make folder")));
    expect(form().getByRole("alert").textContent).toBe("The disk is full.");
    shows("~/projects/site");
    await wait(freeNameDelayMs);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  test("is asked about for the place that was chosen", async () => {
    const source = await open(folder({ work: folder({ site: folder() }) }));
    const ask = vi.spyOn(source, "freeName");
    holdTime();
    type(name(), "site");
    await wait(freeNameDelayMs);
    shows("~/projects/site");
    fireEvent.click(button("Change where the folder goes"));
    await wait(100);
    const picker = within(screen.getByRole("dialog", { name: "Choose where the folder goes" }));
    fireEvent.doubleClick(picker.getByRole("option", { name: "work" }));
    await wait(100);
    fireEvent.click(picker.getByRole("button", { name: "Use this folder" }));
    shows("/home/u/work/site");
    await wait(freeNameDelayMs);
    expect(ask).toHaveBeenLastCalledWith({ name: "site", parent: "/home/u/work" });
    shows("/home/u/work/site-2");
  });
});

describe("a folder without a first commit", () => {
  const step = () => within(screen.getByRole("dialog", { name: "No first commit yet" }));
  const goOn = () => step().getByRole<HTMLButtonElement>("button", { name: "Go on" });

  async function make(noCommit: NoCommit) {
    const source = await open();
    const create = source.createProject;
    vi.spyOn(source, "createProject").mockImplementation(async (input) => {
      const made = await create.call(source, input);
      return made.ok ? ok({ ...made.value, noCommit }) : made;
    });
    type(name(), "site");
    await act(async () => fireEvent.click(button("Make folder")));
    return source;
  }

  test.each<[NoCommit, string[], number]>([
    [
      { reason: "identity" },
      ["Git on This server does not know your name", "Then commit README.md."],
      2,
    ],
    [{ reason: "no-git" }, ["Git is missing or did not start on This server."], 0],
    [
      { reason: "failed", message: "error: *not* today" },
      ["Git could not make the first commit.", "error: *not* today"],
      0,
    ],
    [{ reason: "from-later" }, ["Git could not make the first commit."], 0],
  ])(
    "for %o says what helps, and Go on opens the new session",
    async (noCommit, words, commands) => {
      await make(noCommit);
      for (const text of words) expect(step().getByText(text, { exact: false })).toBeTruthy();
      expect(step().queryAllByRole("button", { name: "Copy command" })).toHaveLength(commands);
      await act(async () => fireEvent.click(goOn()));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((await screen.findByRole("combobox", { name: "Folder" })).textContent).toContain(
        "site",
      );
    },
  );

  test("stays in the list when the page is closed, and no session opens", async () => {
    const source = await make({ reason: "identity" });
    const before = currentView(getHistory());
    act(closeAddProject);
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/projects/site" }]);
    expect(currentView(getHistory())).toEqual(before);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

test("a lost connection holds the step until it is back, and trust is asked after it", async () => {
  const features = ["new-folder", "first-commit", "project-places"];
  const fake = fakeServer(connectedState(1, "0", features, "local"), true);
  renderApp({ source: sourceOf(fake), desktop: {} });
  await act(async () => {});
  await act(async () => {
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] });
    openAddProject();
  });
  await act(async () => fireEvent.click(button("New folder")));
  type(name(), "app");
  await act(async () => fireEvent.click(button("Make folder")));
  await act(async () => {
    fake.replyTo(
      "projects.create",
      result({
        project: { id: "p", name: "app", path: "/p", trust: "ask" },
        noCommit: { reason: "identity" },
      }),
    );
    fake.changed(1, "e", 1, 2, [
      { kind: "project", id: "p", seq: 2, data: { name: "app", path: "/p", trust: "ask" } },
    ]);
  });
  const goOn = () => screen.getByRole<HTMLButtonElement>("button", { name: "Go on" });
  expect(goOn().disabled).toBe(false);
  await act(async () => fake.setState({ state: "connecting", ...onLocal }));
  expect(goOn().disabled).toBe(true);
  await act(async () => fake.setState(connectedState(2, "0", features, "local")));
  await act(async () => fake.subscribed(2, { epoch: "e", seq: 2, reset: false, entities: [] }));
  expect(goOn().disabled).toBe(false);
  await act(async () => fireEvent.click(goOn()));
  await act(async () => fake.replyTo("projects.toTrust", result({ holds: true }, 2)));
  expect(screen.getByRole("dialog", { name: "Trust this folder?" })).toBeTruthy();
});

test("a server that can make folders is asked by name alone", async () => {
  const fake = fakeServer(connectedState(1, "0", ["new-folder"], "local"), true);
  renderApp({ source: sourceOf(fake), desktop: {} });
  await act(async () => {});
  await act(async () => {
    fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] });
    openAddProject();
  });
  await act(async () => fireEvent.click(button("New folder")));
  type(name(), "app");
  expect(form().getByText(/^Makes an empty folder on/)).toBeTruthy();
  holdTime();
  await wait(freeNameDelayMs);
  restoreRealTimers();
  expect(fake.waiting()).not.toContain("projects.freeName");
  fireEvent.click(button("Make folder"));
  await vi.waitFor(() =>
    expect(fake.requests.find((r) => r.method === "projects.create")?.params).toEqual({
      name: "app",
    }),
  );
  await act(async () => {
    fake.replyTo("projects.create", result({ project: { id: "p", name: "app", path: "/p" } }));
    fake.changed(1, "e", 1, 2, [
      { kind: "project", id: "p", seq: 2, data: { name: "app", path: "/p" } },
    ]);
  });
  expect(getOverlays().addProject).toBeNull();
});
