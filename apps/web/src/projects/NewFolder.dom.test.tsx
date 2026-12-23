import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory } from "../history";
import { closeAddProject, getOverlays, openAddProject } from "../shell";
import { createMockSource, folder, renderApp, repo, type TreeFolder } from "../test/app";
import { connectedState, fakeServer, result, sourceOf } from "../test/server";
import { windowsTreeWith } from "../test/folders";
import { project } from "../test/sessions";

const form = () => within(screen.getByRole("dialog", { name: "Add project" }));
const name = () => form().getByLabelText<HTMLInputElement>("Name of your project");
const button = (label: string) => form().getByRole<HTMLButtonElement>("button", { name: label });
const tab = (label: string) => form().queryByRole("tab", { name: label });
const chosen = (label: string) => tab(label)?.getAttribute("aria-selected") === "true";
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

const homeWith = (u: TreeFolder) => ({ home: "/home/u", root: folder({ home: folder({ u }) }) });

async function open(u = folder({ Documents: folder() }), projects = [] as object[]) {
  const source = createMockSource({
    projects: projects as ReturnType<typeof project>[],
    sessions: [],
    folders: homeWith(u),
  });
  renderApp({ source });
  await act(async () => openAddProject());
  return source;
}

describe("a new folder", () => {
  test("opens first without projects, with the focus on the name, and Enter makes the project", async () => {
    const source = await open();
    expect(chosen("New folder")).toBe(true);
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
    expect((await screen.findByRole("combobox", { name: "Project" })).textContent).toContain(
      "My first app",
    );
  });

  test("made from the Projects page, shows its row there", async () => {
    await open();
    act(closeAddProject);
    await act(async () => openAddProject("projects"));
    type(name(), "site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(getOverlays()).toMatchObject({ addProject: null, settings: "projects" });
  });

  test("is one tab away once there is a project, or a repository in the home folder", async () => {
    await open(folder(), [project("p1", "old", "/old")]);
    expect(chosen("Existing folder")).toBe(true);
    act(() => void fireEvent.keyDown(document.activeElement!, { key: "3", ctrlKey: true }));
    expect(document.activeElement).toBe(name());
  });

  test("gives way to the folders when one at home is a repository, unless a name is typed", async () => {
    await open(folder({ code: repo() }));
    await waitFor(() => expect(chosen("Existing folder")).toBe(true));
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
      "There is already something named taken in ~/projects. Choose another name.",
    );
    expect(source.getState()!.projects).toEqual([]);
    type(name(), "free");
    expect(form().getByRole("alert").textContent).toBe("");
  });

  test("can go elsewhere, and what was typed stays when the tab changes", async () => {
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
    fireEvent.click(tab("Clone by URL")!);
    fireEvent.click(tab("New folder")!);
    expect(name().value).toBe("site");
    await act(async () => fireEvent.click(button("Make folder")));
    expect(source.getState()!.projects).toMatchObject([{ path: "/home/u/work/site" }]);
  });
});

test("a server that cannot make folders offers none, and one that can is asked by name alone", async () => {
  for (const features of [[], ["new-folder"]]) {
    const fake = fakeServer(connectedState(1, "0", features, "local"), true);
    const { unmount } = renderApp({ source: sourceOf(fake), desktop: {} });
    await act(async () => {});
    await act(async () => {
      fake.subscribed(1, { epoch: "e", seq: 1, reset: true, entities: [] });
      openAddProject();
    });
    expect(tab("New folder") !== null).toBe(features.length > 0);
    expect(chosen("Existing folder")).toBe(features.length === 0);
    if (features.length > 0) {
      type(name(), "app");
      fireEvent.click(button("Make folder"));
      await vi.waitFor(() =>
        expect(fake.requests.find((r) => r.method === "projects.create")?.params).toEqual({
          name: "app",
        }),
      );
      await act(async () =>
        fake.replyTo("projects.create", result({ project: { id: "p", name: "app", path: "/p" } })),
      );
      expect(getOverlays().addProject).toBeNull();
    }
    unmount();
    act(closeAddProject);
  }
});

test("Add project lists the Git folders in Windows, and a click chooses one", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: windowsTreeWith([], ["shop"]),
  });
  const { user } = renderApp({ source });
  await act(async () => openAddProject());
  const dialog = await screen.findByRole("dialog", { name: "Add project" });
  const list = await within(dialog).findByRole("list", { name: "In Windows" });
  await user.click(within(list).getByRole("button", { name: /^shop/ }));
  expect(within(dialog).getByLabelText<HTMLInputElement>("Folder").value).toBe(
    "/mnt/c/Users/ada/source/repos/shop",
  );
  await user.click(within(dialog).getByRole("button", { name: "Add project" }));
  await waitFor(() => expect(source.getState()!.projects).toHaveLength(1));
});
