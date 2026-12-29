import { maxMessageAttachments } from "@whaleshark/protocol";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { sessionDraft, uploaded } from "../composer";
import { readDesktop } from "../desktop";
import { takesFolders } from "../projects";
import { createMockSource, createWorkspace, folder, renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { project, session } from "../test/sessions";
import { sampleAgents } from "./mock";

const droppedPath = vi.fn(() => "/code/Meadow");
const desktop = readDesktop({ platform: "linux", droppedPath });
const row = (id = "a") => document.querySelector<HTMLButtonElement>(`button[data-row-id="${id}"]`)!;
const drag = { dataTransfer: { types: ["Files"] } };
const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
const files = {
  dataTransfer: { types: ["Files"], files: [notes, new File(["world"], "map.txt")] },
};
const directory = {
  dataTransfer: {
    items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
    files: [new File([], "Meadow")],
  },
};

function sourceFor(archived = false) {
  return createMockSource({
    projects: [project("p1")],
    sessions: [session("a", { archivedAt: archived ? Date.now() : null }), session("b")],
    folders: { home: "/code", root: folder({ code: folder({ Meadow: folder() }) }) },
  });
}

test("only files highlight a row, and dropping appends them to that session's draft", async () => {
  const source = sourceFor();
  const draft = sessionDraft(source, "a");
  draft.update({ text: "Keep this" });
  const { user } = renderApp({ source, desktop });
  await user.click(row("b"));
  const target = row();
  expect(fireEvent.dragOver(target, { dataTransfer: { types: ["text/plain"] } })).toBe(true);
  expect(target.className).not.toContain("bg-accent-soft");
  fireEvent.dragOver(target, drag);
  expect(target.className).toContain("bg-accent-soft");
  expect(target.textContent).toContain("Drop to attach");
  fireEvent.dragLeave(target);
  expect(target.className).not.toContain("bg-accent-soft");
  fireEvent.dragOver(target, drag);
  expect(fireEvent.drop(target, files)).toBe(false);
  expect(row().className).not.toContain("bg-accent-soft");
  await waitFor(() => expect(draft.read().chips.map((c) => c.state)).toEqual(["ready", "ready"]));
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe("Keep this");
  expect(screen.getByText("notes.txt")).toBeTruthy();
  expect(sessionDraft(source, "b").read().chips).toHaveLength(0);
});

test("a first drop on another computer uploads there, but a folder stays here", async () => {
  const workspace = createWorkspace({});
  renderApp({ workspace, desktop });
  await machinesConnected(workspace.source, 2);
  const machine = "000000000001";
  const id = machine + "/s01";
  const remote = workspace.source.forMachine!(machine);
  const upload = vi.spyOn(remote, "upload");
  fireEvent.drop(row(id), directory);
  expect(screen.getByText(/Drop a folder on this computer/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.drop(row(id), files);
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
  expect(row(id).getAttribute("aria-current")).toBe("page");
  expect(
    sessionDraft(remote, id)
      .read()
      .chips.map((c) => c.file.name),
  ).toEqual(["notes.txt", "map.txt"]);
});

test("a folder opens the form for one, except where something takes it itself", () => {
  const source = sourceFor();
  renderApp({ source, desktop });
  const own = document.createElement("div");
  own.setAttribute(takesFolders, "");
  document.body.append(own);
  fireEvent.drop(own, directory);
  expect(droppedPath).not.toHaveBeenCalled();
  own.remove();
  fireEvent.drop(row(), directory);
  expect(droppedPath).toHaveBeenCalledOnce();
});

test("an archived session refuses the files", async () => {
  const source = sourceFor(true);
  const { user } = renderApp({ source, desktop });
  await user.click(screen.getByRole("button", { name: /^Archived/ }));
  fireEvent.dragOver(row(), drag);
  expect(row().className).not.toContain("bg-accent-soft");
  fireEvent.drop(row(), files);
  expect(await screen.findByText("This session is archived.")).toBeTruthy();
  expect(sessionDraft(source, "a").read().chips).toHaveLength(0);
});

test("an agent without attachments gives the message field's reason", async () => {
  const agent = sampleAgents[0]!;
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a")] },
    {
      agents: [{ ...agent, capabilities: { ...agent.capabilities, images: false, files: false } }],
    },
  );
  renderApp({ source, desktop });
  fireEvent.drop(row(), files);
  expect(await screen.findByText("The agent does not take attachments.")).toBeTruthy();
  expect(sessionDraft(source, "a").read().chips).toHaveLength(0);
});

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

test("a folder over the message is named in it, and one beside the box opens Add folder", async () => {
  const source = sourceFor();
  const add = vi.spyOn(source, "addProject");
  const upload = vi.spyOn(source, "upload");
  const { user } = renderApp({ source, desktop });
  await user.click(row());
  await user.type(box(), "Look at");
  fireEvent.drop(box(), directory);
  await waitFor(() => expect(box().value).toBe("Look at @/code/Meadow "));
  expect(document.activeElement).toBe(box());
  expect(box().selectionStart).toBe(box().value.length);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(upload).not.toHaveBeenCalled();
  fireEvent.drop(screen.getByRole("region", { name: "Conversation" }), directory);
  expect(
    (await screen.findByLabelText<HTMLInputElement>("A folder, or owner/name on GitHub")).value,
  ).toBe("/code/Meadow");
  const found = await screen.findByRole("button", { name: /^Meadow/ });
  expect(add).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  await user.click(found);
  expect(add).toHaveBeenCalledWith("/code/Meadow");
  expect(sessionDraft(source, "a").read().text).toBe("Look at @/code/Meadow ");
});

test("a folder is named on New session too", async () => {
  renderApp({ source: sourceFor(), desktop });
  fireEvent.drop(await screen.findByLabelText("Message"), directory);
  await waitFor(() => expect(box().value).toBe("@/code/Meadow "));
});

test("a box of another computer says where the folder is", async () => {
  const workspace = createWorkspace({});
  const droppedPath = vi.fn(async () => "/code/Meadow");
  const { user } = renderApp({ workspace, desktop: { droppedPath } });
  await machinesConnected(workspace.source, 2);
  await user.click(row("000000000001/s01"));
  fireEvent.drop(box(), directory);
  expect(
    screen.getByText(/^This folder is on this computer, but the agent works on /),
  ).toBeTruthy();
  expect(droppedPath).not.toHaveBeenCalled();
  expect(box().value).toBe("");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a browser or an older desktop app points to the menu", async () => {
  const { user } = renderApp({ source: sourceFor() });
  await user.click(row());
  fireEvent.drop(box(), directory);
  expect(screen.getByText("Use + to name a folder on the computer.")).toBeTruthy();
  expect(box().value).toBe("");
});

test("a path that cannot be read, two folders and a folder with files stay out", async () => {
  const { user } = renderApp({
    source: sourceFor(),
    desktop: { droppedPath: async () => Promise.reject(new Error("gone")) },
  });
  await user.click(row());
  fireEvent.drop(box(), directory);
  expect(await screen.findByText("The folder path could not be read.")).toBeTruthy();
  const [meadow] = directory.dataTransfer.files;
  for (const other of [new File([], "Second"), notes]) {
    fireEvent.drop(box(), { dataTransfer: { ...directory.dataTransfer, files: [meadow, other] } });
    expect(screen.getByText("Drop one folder at a time, without files.")).toBeTruthy();
  }
  expect(box().value).toBe("");
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a box that is busy ignores a folder", async () => {
  const source = sourceFor();
  const { user } = renderApp({ source, desktop });
  await user.click(row());
  const draft = sessionDraft(source, "a");
  const recording = { kind: "recording", since: 0, stop: () => {}, cancel: () => {} } as const;
  for (const busy of [{ taking: "send" }, { dictation: recording }] as const) {
    act(() => draft.update({ taking: null, dictation: undefined, ...busy }));
    fireEvent.drop(box(), directory);
    await act(async () => {});
    expect(box().value).toBe("");
    expect(draft.read().failure).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  }
});

test("a slow path reaches the box it was dropped on, not the one that is open", async () => {
  const source = sourceFor();
  let found!: (path: string) => void;
  const { user } = renderApp({
    source,
    desktop: { droppedPath: () => new Promise((resolve) => (found = resolve)) },
  });
  await user.click(row());
  await user.type(box(), "Look at");
  fireEvent.drop(box(), directory);
  await user.click(row("b"));
  await act(async () => found("/code/Meadow"));
  expect(box().value).toBe("");
  expect(sessionDraft(source, "a").read().text).toBe("Look at @/code/Meadow ");

  await user.click(row());
  fireEvent.drop(box(), directory);
  await user.click(row("b"));
  act(() => sessionDraft(source, "a").update({ text: "Other words" }));
  await act(async () => found("/code/Meadow"));
  expect(sessionDraft(source, "a").read().text).toBe("Other words");
});

test("in a browser or older shell the row ignores files and a folder gives one reason", () => {
  renderApp({ source: sourceFor() });
  fireEvent.dragOver(row(), drag);
  expect(row().className).not.toContain("bg-accent-soft");
  fireEvent.drop(row(), files);
  expect(row().hasAttribute("aria-current")).toBe(false);
  fireEvent.drop(document.body, directory);
  expect(screen.getByText(/Drop a folder on this computer/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a mixed drop neither uploads a folder nor discards files silently", () => {
  const source = sourceFor();
  renderApp({ source, desktop });
  fireEvent.drop(row(), {
    dataTransfer: { ...directory.dataTransfer, files: [...directory.dataTransfer.files, notes] },
  });
  expect(screen.getByText("Drop one folder at a time, without files.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sessionDraft(source, "a").read().chips).toHaveLength(0);
});

test("a disconnected computer gives the same refusal as the message box", async () => {
  const workspace = createWorkspace({});
  renderApp({ workspace, desktop });
  await machinesConnected(workspace.source, 2);
  const target = row("000000000002/s03");
  fireEvent.dragOver(target, drag);
  expect(target.className).not.toContain("bg-accent-soft");
  fireEvent.drop(target, files);
  expect(await screen.findByText("vps-eu is not connected. Attach files when it is.")).toBeTruthy();
});

test("a desktop without a local server never reads the dropped path", () => {
  const droppedPath = vi.fn(async () => "/code/Meadow");
  renderApp({ source: sourceFor(), desktop: { localServer: false, droppedPath } });
  fireEvent.drop(document.body, directory);
  expect(droppedPath).not.toHaveBeenCalled();
  expect(screen.getByText(/Drop a folder on this computer/)).toBeTruthy();
});

test("a missing path leaves the folder out of the dialog and the draft", async () => {
  const source = sourceFor();
  renderApp({ source, desktop: { droppedPath: async () => "" } });
  fireEvent.drop(row(), directory);
  expect(await screen.findByText("The folder path could not be read.")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(sessionDraft(source, "a").read().chips).toHaveLength(0);
});

test("the first hover checks a remote agent before offering attachments", async () => {
  const workspace = createWorkspace({});
  renderApp({ workspace, desktop });
  await machinesConnected(workspace.source, 2);
  const remote = workspace.source.forMachine!("000000000001");
  const list = vi.spyOn(remote, "listAgents");
  const target = row("000000000001/s05");
  fireEvent.dragOver(target, drag);
  expect(target.textContent).not.toContain("Drop to attach");
  await waitFor(() => expect(list).toHaveBeenCalledOnce());
  fireEvent.dragOver(target, drag);
  expect(target.textContent).not.toContain("Drop to attach");
  fireEvent.dragLeave(target);
  fireEvent.dragOver(row("000000000001/s01"), drag);
  expect(row("000000000001/s01").textContent).toContain("Drop to attach");
});

test("an image-only agent highlights for a picture but not a text file", async () => {
  const agent = sampleAgents[0]!;
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a"), session("b")] },
    { agents: [{ ...agent, capabilities: { ...agent.capabilities, images: true, files: false } }] },
  );
  const { user } = renderApp({ source, desktop });
  await user.click(row("b"));
  const hover = (type: string) =>
    fireEvent.dragOver(row(), {
      dataTransfer: { types: ["Files"], items: [{ kind: "file", type }] },
    });
  hover("text/plain");
  expect(row().textContent).not.toContain("Drop to attach");
  fireEvent.dragLeave(row());
  hover("image/png");
  expect(row().textContent).toContain("Drop to attach");
});

test("a full draft refuses another file without offering to attach it", async () => {
  const source = sourceFor();
  const { user } = renderApp({ source, desktop });
  await user.click(row("b"));
  const draft = sessionDraft(source, "a");
  draft.update({
    chips: uploaded(
      Array.from({ length: maxMessageAttachments }, (_, index) => ({
        id: String(index),
        name: index + ".txt",
        size: 1,
        kind: "file",
        mediaType: null,
      })),
    ),
  });
  fireEvent.dragOver(row(), drag);
  expect(row().textContent).not.toContain("Drop to attach");
  fireEvent.drop(row(), { dataTransfer: { files: [notes] } });
  expect(draft.read().failure).toContain(
    `A message takes at most ${maxMessageAttachments} attachments.`,
  );
});
