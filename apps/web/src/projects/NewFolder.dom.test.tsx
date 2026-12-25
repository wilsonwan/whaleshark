import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { currentView, getHistory } from "../history";
import { closeAddProject, getOverlays, openAddProject } from "../shell";
import { createMockSource, folder, renderApp, type TreeFolder } from "../test/app";
import { connectedState, fakeServer, result, sourceOf } from "../test/server";

const form = () => within(screen.getByRole("dialog", { name: "Add folder" }));
const name = () => form().getByLabelText<HTMLInputElement>("Name of the new folder");
const button = (label: string) => form().getByRole<HTMLButtonElement>("button", { name: label });
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } });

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
      "There is already something named taken in ~/projects. Choose another name.",
    );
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
