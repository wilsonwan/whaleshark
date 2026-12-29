import { act, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { missionNamesFeature, missionsFeature } from "@whaleshark/protocol";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { friends, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, project, session } from "../test/sessions";
import { fromDialog } from "./chosen-files";
import { adderOf } from "./library-add";

type Source = ReturnType<typeof createMockSource>;

const trusted = (id: string, name: string) => ({ ...project(id, name), trust: "trusted" as const });
const empty = () =>
  createMockSource({ projects: [trusted("p1", "whale")], sessions: [session("mine")] });

const sync = (source: Source, features: readonly string[] | undefined) =>
  act(() =>
    source.missions!.sync({
      source: "server",
      live: features !== undefined,
      machine: null,
      tooOld: false,
      state: features
        ? connectedState(0, "0.0.0", [missionsFeature, missionNamesFeature, ...features])
        : { state: "connecting", machine: "local", socket: "demo" },
    }),
  );
const away = (source: Source) => sync(source, undefined);
const back = (source: Source) => act(() => source.missions!.sync({ source: "sample" }));

const text = (path: string, words = path) => {
  const file = new File([words], path.split("/").at(-1)!);
  return Object.assign(file, path.includes("/") && { webkitRelativePath: path });
};
const sized = (name: string, size: number) =>
  Object.defineProperty(new File([], name), "size", { value: size });
const many = (count: number, folder = "") =>
  Array.from({ length: count }, (_, index) => text(`${folder}${index}.txt`));

const dialog = () => screen.getByRole("dialog", { name: "New project" });
const form = () => within(dialog());
const name = () => form().getByRole<HTMLInputElement>("textbox", { name: "Name" });
const button = (label: string | RegExp) => form().getByRole("button", { name: label });
const plus = () => button("Add context");
const context = () => within(form().getByRole("region", { name: /^Context/ }));
const rows = () =>
  context()
    .queryAllByRole("button", { name: /^Take out / })
    .map((one) => one.closest("li")!.textContent);
const focused = () => document.activeElement;
const target = () => screen.queryByText("Drop files here");
const question = (title: string) => screen.findByRole("dialog", { name: title });
const isGone = (title: string) =>
  waitFor(() => expect(screen.queryByRole("dialog", { name: title })).toBeNull());

async function open(source = empty(), desktop = {}) {
  const app = renderApp({ source, desktop });
  const call = vi.spyOn(source.missions!, "call");
  const begin = async () => {
    await app.user.click(screen.getByRole("button", { name: "Projects" }));
    await app.user.click(await screen.findByRole("button", { name: "New project" }));
    await screen.findByRole("dialog", { name: "New project" });
    await waitFor(() => expect(focused()).toBe(name()));
  };
  await begin();
  const sent = (method: string) =>
    call.mock.calls.filter(([one]) => one === method).map(([, params]) => params);
  return { ...app, source, call, sent, begin };
}

/** Gives files to the dialog of the system, as if the person had chosen them there. */
const choose = (files: readonly File[], label = "Files to add") =>
  act(async () => void fireEvent.change(form().getByLabelText(label), { target: { files } }));
const chooseFolder = (...files: File[]) => choose(files, "A folder to add");

const fileEntry = (file: File) => ({
  name: file.name,
  isDirectory: false,
  file: (done: (file: File) => void) => done(file),
});
const folderEntry = (
  name: string,
  children: unknown[],
  hold: Promise<void> = Promise.resolve(),
) => ({
  name,
  isDirectory: true,
  createReader: () => {
    const left = [...children];
    return {
      readEntries: (done: (all: unknown[]) => void) => void hold.then(() => done(left.splice(0))),
    };
  },
});
const dragged = (...entries: { name: string; isDirectory: boolean }[]) => ({
  types: ["Files"],
  items: entries.map((entry) => ({
    kind: "file",
    webkitGetAsEntry: () => entry,
    getAsFile: () => (entry.isDirectory ? null : text(entry.name)),
  })),
  files: entries.map((entry) => text(entry.name)),
  dropEffect: "none",
});
const drop = (at: Element, dataTransfer: object) =>
  act(async () => void fireEvent.drop(at, { dataTransfer }));

function leave(at: Element, to: Element) {
  const event = createEvent.dragLeave(at);
  Object.defineProperty(event, "relatedTarget", { value: to });
  fireEvent(at, event);
}

const isShown = () => waitFor(() => expect(currentView(getHistory()).kind).toBe("mission"));

/** Holds back each upload until the test lets it go. */
function holdUploads(source: Source) {
  const ends: (() => void)[] = [];
  const names: string[] = [];
  const { upload } = source;
  source.upload = async (...args) => {
    names.push(args[0]);
    await new Promise<void>((resolve) => ends.push(resolve));
    return upload(...args);
  };
  return {
    names,
    end: async (at: number) => {
      await waitFor(() => expect(ends.length).toBeGreaterThan(at));
      await act(async () => ends[at]!());
    },
  };
}

describe("the menu", () => {
  const entries = async () =>
    (await screen.findAllByRole("menuitem")).map((item) => item.textContent);

  test("offers what is copied beside what agents get access to", async () => {
    const { user } = await open();
    act(() => plus().focus());
    await user.keyboard("{Enter}");
    expect(await entries()).toEqual([
      "FolderThreads work in it directly.",
      "Repository",
      "Files…",
      "A copy of a folder…Its files are copied into the project.",
    ]);
    await waitFor(() => expect(focused()?.textContent).toMatch(/^Folder/));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(focused()).toBe(plus()));
  });

  test.each([
    [/^Files…/, "Files to add"],
    [/^A copy of a folder…/, "A folder to add"],
  ])("%s opens the dialog of the system, and the focus is on the plus", async (entry, label) => {
    const { user } = await open();
    const input = form().getByLabelText<HTMLInputElement>(label);
    const asked = vi.spyOn(input, "click").mockImplementation(() => {});
    await user.click(plus());
    await user.click(await screen.findByRole("menuitem", { name: entry }));
    expect(asked).toHaveBeenCalledOnce();
    await waitFor(() => expect(focused()).toBe(plus()));
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
  });

  test("the dialogs take several files, and a whole folder", async () => {
    await open();
    expect(form().getByLabelText<HTMLInputElement>("Files to add").multiple).toBe(true);
    expect(form().getByLabelText("A folder to add").hasAttribute("webkitdirectory")).toBe(true);
  });

  test("a computer that keeps no files offers the entries of before", async () => {
    const { user, source } = await open();
    sync(source, []);
    expect(
      context().getByText("Folders and repositories help the agents to know the subject."),
    ).toBeTruthy();
    expect(form().queryByLabelText("Files to add")).toBeNull();
    await user.click(plus());
    expect(await entries()).toEqual(["Folder", "Repository"]);
  });

  test("files can be chosen while the computer is away", async () => {
    const { user, source } = await open();
    away(source);
    await user.click(plus());
    expect(await entries()).toHaveLength(4);
    await user.keyboard("{Escape}");
    await choose([text("plan.md")]);
    expect(rows()).toEqual(["plan.md7 bytes"]);
  });

  test("with 20 folders only the entries for folders are grey", async () => {
    const projects = Array.from({ length: 21 }, (_, index) => trusted(`p${index}`, `f${index}.`));
    const { user } = await open(createMockSource({ projects, sessions: [session("mine")] }));
    for (let at = 0; at < 20; at++) {
      await user.click(plus());
      await user.click(await screen.findByRole("menuitem", { name: /^Folder/ }));
      if (at === 0) await user.click(await screen.findByRole("button", { name: "Choose" }));
      const list = within(await screen.findByRole("dialog", { name: "Add a folder" }));
      await user.click(list.getByRole("button", { name: `f${at}.` }));
    }
    expect(rows()).toHaveLength(20);
    await user.click(plus());
    const items = await screen.findAllByRole("menuitem");
    expect(items.map((item) => item.getAttribute("aria-disabled"))).toEqual([
      "true",
      "true",
      null,
      null,
    ]);
  });
});

describe("the rows", () => {
  test("a file has its size, a folder is one row with what was left out, and X takes it out", async () => {
    const { user } = await open();
    await choose([text("plan.md", "12345"), sized("teapot.jpg", 2.4 * 1024 * 1024)]);
    expect(context().getByText("Added 2 files")).toBeTruthy();
    await chooseFolder(
      text("Brand/logo.svg", "123"),
      text("Brand/Type/words.md", "1234"),
      text("Brand/.git/HEAD"),
      text("Brand/node_modules/a/b.js"),
    );
    expect(rows()).toEqual([
      "plan.md5 bytes",
      "teapot.jpg2.4 MiB",
      "Brand2 files · 7 bytes2 hidden files or folders of packages were left out.",
    ]);
    expect(context().queryByText(/^Drop files or folders here/)).toBeNull();
    await user.click(button("Take out Brand"));
    expect(rows()).toHaveLength(2);
    expect(focused()).toBe(plus());
    act(() => button("Take out plan.md").focus());
    await user.keyboard("{Enter}");
    expect(rows()).toEqual(["teapot.jpg2.4 MiB"]);
    expect(focused()).toBe(plus());
  });

  test("words of others stay plain in a row", async () => {
    await open();
    await choose([text("a\u202Exe.txt")]);
    expect(dialog().querySelector('li [data-hidden-character="U+202E"]')).toBeTruthy();
  });

  test("of 500 files a row is drawn when its place comes near", async () => {
    let reach = () => {};
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        readonly seen: IntersectionObserverCallback;
        constructor(seen: IntersectionObserverCallback) {
          this.seen = seen;
        }
        observe(target: Element) {
          reach = () =>
            this.seen(
              [{ isIntersecting: true, target } as IntersectionObserverEntry],
              this as never,
            );
        }
        disconnect() {}
      },
    );
    onTestFinished(() => void vi.unstubAllGlobals());
    await open();
    await choose(many(500));
    expect(rows()).toHaveLength(40);
    act(() => reach());
    expect(rows()).toHaveLength(80);
    expect(context().getByText("Added 500 files")).toBeTruthy();
  });

  test("a folder is read while the form can be used, and creating waits for it", async () => {
    const { user, sent } = await open();
    let read = () => {};
    const hold = new Promise<void>((resolve) => (read = resolve));
    await drop(dialog(), dragged(folderEntry("Brand", [fileEntry(text("a.svg"))], hold)));
    expect(context().getByText("Looking through what you chose…")).toBeTruthy();
    await user.keyboard("Tea{Enter}");
    expect(button("Creating…").ariaDisabled).toBe("true");
    expect(sent("missions.create")).toEqual([]);
    await act(async () => read());
    await isShown();
    expect(sent("missions.create")).toMatchObject([{ title: "Tea", files: 1 }]);
  });

  test("Stop ends the reading, and with it a creation that waits for it", async () => {
    const { user, sent } = await open();
    await drop(dialog(), dragged(folderEntry("Brand", [], new Promise(() => {}))));
    await user.keyboard("Tea{Enter}");
    await user.click(button("Stop"));
    await waitFor(() => expect(button("Create project")).toBeTruthy());
    expect(rows()).toEqual([]);
    expect(focused()).toBe(plus());
    expect(sent("missions.create")).toEqual([]);
  });
});

describe("dropping", () => {
  test("the box is the target while files are over the dialog, and a drop goes on with the name", async () => {
    await open();
    act(() => plus().focus());
    const dataTransfer = dragged(fileEntry(text("plan.md")));
    fireEvent.dragOver(name(), { dataTransfer });
    expect(target()).toBeTruthy();
    expect(dataTransfer.dropEffect).toBe("copy");
    leave(name(), plus());
    expect(target()).toBeTruthy();
    leave(dialog(), document.body);
    expect(target()).toBeNull();
    fireEvent.dragOver(name(), { dataTransfer });
    await drop(name(), dataTransfer);
    expect(target()).toBeNull();
    expect(rows()).toEqual(["plan.md7 bytes"]);
    expect(context().getByText("Added plan.md")).toBeTruthy();
    expect(focused()).toBe(name());
  });

  test("text shows no target and goes where it is let go", async () => {
    await open();
    const dataTransfer = { types: ["text/plain"], items: [], files: [], getData: () => "words" };
    expect(fireEvent.dragOver(name(), { dataTransfer })).toBe(true);
    expect(target()).toBeNull();
    expect(fireEvent.drop(name(), { dataTransfer })).toBe(true);
  });

  test("a dropped folder is a copy, and no folder is added to the app", async () => {
    const droppedPath = vi.fn(() => "/code/Brand");
    await open(empty(), readDesktop({ platform: "linux", droppedPath }));
    const brand = folderEntry("Brand", [
      fileEntry(text("logo.svg", "123")),
      folderEntry(".git", []),
    ]);
    await drop(dialog(), dragged(brand, fileEntry(text("plan.md"))));
    expect(rows()).toEqual([
      "plan.md7 bytes",
      "Brand1 file · 3 bytes1 hidden file or folder of packages was left out.",
    ]);
    expect(droppedPath).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
  });

  test("beside the dialog it does nothing, and does not leave the page", async () => {
    const droppedPath = vi.fn(() => "/code/Brand");
    await open(empty(), readDesktop({ platform: "linux", droppedPath }));
    const backdrop = document.querySelector(".bg-backdrop")!;
    const dataTransfer = dragged(folderEntry("Brand", [fileEntry(text("logo.svg"))]));
    fireEvent.dragOver(backdrop, { dataTransfer });
    expect(target()).toBeNull();
    expect(dataTransfer.dropEffect).toBe("none");
    await act(async () => {
      expect(fireEvent.drop(backdrop, { dataTransfer })).toBe(false);
    });
    expect(rows()).toEqual([]);
    expect(droppedPath).not.toHaveBeenCalled();
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
  });

  test("there is no target for a computer that keeps no files", async () => {
    const { source } = await open();
    sync(source, []);
    const dataTransfer = dragged(fileEntry(text("plan.md")));
    fireEvent.dragOver(name(), { dataTransfer });
    expect(target()).toBeNull();
    await drop(name(), dataTransfer);
    expect(rows()).toEqual([]);
  });

  test("there is no target while the project is being made", async () => {
    const { user, call } = await open();
    call.mockImplementationOnce(() => new Promise(() => {}));
    await user.keyboard("Tea{Enter}");
    const dataTransfer = dragged(fileEntry(text("plan.md")));
    fireEvent.dragOver(name(), { dataTransfer });
    expect(target()).toBeNull();
    await drop(name(), dataTransfer);
    expect(rows()).toEqual([]);
  });

  test("there is no target while a question lies over the form", async () => {
    const { user } = await open();
    await user.keyboard("Tea{Escape}");
    const asked = await question("Discard this project?");
    fireEvent.dragOver(asked, { dataTransfer: dragged(fileEntry(text("plan.md"))) });
    expect(target()).toBeNull();
  });
});

describe("what does not fit", () => {
  const useTheFolder = "To let threads work in the folder itself, choose Folder with the plus.";
  const said = () => context().getByRole("alert");

  test("a file that is too large is named with the limit, and the rest is taken", async () => {
    const { user } = await open();
    await choose([sized("pouring.mp4", 30 * 1024 * 1024), text("plan.md")]);
    expect(rows()).toEqual(["plan.md7 bytes"]);
    expect(said().textContent).toMatch(
      /^Not added: One file can have at most 20 MiB\.pouring\.mp4/,
    );
    await user.click(button("Dismiss"));
    expect(context().queryByRole("alert")).toBeNull();
    expect(focused()).toBe(plus());
  });

  test("a choice over the limit of the project is refused as a whole", async () => {
    await open();
    await choose(many(300));
    await chooseFolder(...many(201, "notes/"));
    expect(said().textContent).toMatch(/^Nothing was added\. .*500 files.*/);
    expect(said().textContent).toContain(useTheFolder);
    await choose(many(3, "").map((_, index) => text(`more-${index}`)));
    expect(said().textContent).toContain("500 files");
    expect(context().queryByRole("button", { name: "Take out notes" })).toBeNull();
  });

  test("files alone over the limit are refused without words about a folder", async () => {
    await open();
    await choose(many(501));
    expect(said().textContent).toMatch(/^Nothing was added\. .*500 files/);
    expect(said().textContent).not.toContain(useTheFolder);
    expect(rows()).toEqual([]);
  });

  test("a folder without files that count says so", async () => {
    await open();
    await chooseFolder(text("Brand/.git/HEAD"));
    expect(said().textContent).toContain("There are no files in what you chose.");
    await drop(
      dialog(),
      dragged(folderEntry("Empty", []), folderEntry("Full", [fileEntry(text("a.txt"))])),
    );
    expect(said().textContent).toContain("There are no files in “Empty”.");
    expect(rows()).toEqual(["Full1 file · 5 bytes"]);
  });
});

describe("the same path twice", () => {
  async function twice(...names: string[]) {
    const app = await open();
    await choose([text("plan.md", "old one")]);
    await choose(names.map((one) => text(one, "new")));
    return app;
  }

  test("Replace takes the new one", async () => {
    const { user } = await twice("plan.md");
    const asked = await question("This file is in the list already");
    expect(asked.textContent).not.toContain("brought back");
    expect(within(asked).queryByRole("button", { name: "Only add the others" })).toBeNull();
    await waitFor(() =>
      expect(focused()).toBe(within(asked).getByRole("button", { name: "Replace" })),
    );
    await user.keyboard("{Enter}");
    await isGone("This file is in the list already");
    expect(rows()).toEqual(["plan.md3 bytes"]);
  });

  test("the others can be added alone, and Escape adds nothing", async () => {
    const { user } = await twice("plan.md", "a.txt");
    const title = "1 of these files is in the list already";
    await question(title);
    await user.keyboard("{Escape}");
    await isGone(title);
    expect(rows()).toEqual(["plan.md7 bytes"]);
    await choose([text("plan.md", "new"), text("a.txt", "new")]);
    await user.click(
      within(await question(title)).getByRole("button", { name: "Only add the others" }),
    );
    await isGone(title);
    expect(rows()).toEqual(["plan.md7 bytes", "a.txt3 bytes"]);
  });
});

describe("the draft", () => {
  test("one file alone is worth the question before discarding", async () => {
    const { user, sent, begin } = await open();
    await choose([text("plan.md")]);
    await user.keyboard("{Escape}");
    await user.click(
      within(await question("Discard this project?")).getByRole("button", { name: "Discard" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await begin();
    expect(rows()).toEqual([]);
    expect(sent("missions.create")).toEqual([]);
  });

  test("files are there again after a visit to Settings", async () => {
    const { user } = await open();
    await choose([text("plan.md")]);
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "New project" });
    expect(rows()).toEqual(["plan.md7 bytes"]);
  });

  test("a creation that fails keeps them", async () => {
    const { user, call } = await open();
    await choose([text("plan.md")]);
    act(() => name().focus());
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.keyboard("Tea{Enter}");
    expect((await form().findByRole("alert")).textContent).toBe("The disk is full.");
    expect(rows()).toEqual(["plan.md7 bytes"]);
  });

  test("a computer that keeps no files keeps the rows, and says what to do", async () => {
    const { user, source, sent } = await open();
    await choose([text("plan.md")]);
    act(() => name().focus());
    sync(source, []);
    const words = context().getByText(
      "The Whaleshark on this computer is too old to keep files. Take them out, or choose another computer.",
    );
    await user.keyboard("Tea{Enter}");
    expect(focused()).toBe(words);
    expect(sent("missions.create")).toEqual([]);
    await user.click(button("Take out plan.md"));
    expect(context().queryByText(/too old/)).toBeNull();
  });
});

describe("creating", () => {
  test("sends the number of files, then the files in their order below their paths", async () => {
    const { user, source, sent } = await open();
    const uploads = holdUploads(source);
    await choose([text("plan.md"), text("cup.png")]);
    await chooseFolder(text("Brand/Type/words.md"));
    act(() => name().focus());
    await user.keyboard("Tea{Enter}");
    await isShown();
    expect(sent("missions.create")).toMatchObject([{ title: "Tea", files: 3 }]);
    const message = await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(focused()).toBe(message));
    expect(await screen.findByText("Adding 1 of 3 files")).toBeTruthy();
    for (const at of [0, 1, 2]) await uploads.end(at);
    await waitFor(() => expect(sent("missions.libraryAdd")).toHaveLength(3));
    expect(uploads.names).toEqual(["plan.md", "cup.png", "words.md"]);
    expect(sent("missions.libraryAdd")).toMatchObject([
      { path: "plan.md" },
      { path: "cup.png" },
      { path: "Brand/Type/words.md", fromFolder: true },
    ]);
    expect(sent("missions.libraryPin")).toEqual([]);
    await waitFor(() => expect(screen.queryByText(/^Adding/)).toBeNull());
    expect(screen.getByText("Added 3 files.").getAttribute("role")).toBe("status");
    expect(focused()).toBe(message);
  });

  test("without files nothing about them is sent", async () => {
    const { user, sent } = await open();
    await user.keyboard("Tea{Enter}");
    await isShown();
    expect(sent("missions.create")[0]).not.toHaveProperty("files");
  });
});

describe("the line above the message box", () => {
  async function chat() {
    const { sample, mission } = friends();
    const source = createMockSource(sample, { missions: [mission] });
    const app = renderApp({ source });
    act(() => showView({ kind: "mission", machine: "local", id: missionId }));
    await screen.findByRole("region", { name: "Conversation" });
    const add = (...files: File[]) =>
      act(async () =>
        adderOf(source.missions!, missionId).add({
          source,
          folder: "",
          chosen: () => fromDialog(files),
        }),
      );
    return { ...app, source, add };
  }
  const line = () => screen.findByRole("group", { name: "Files of the project" });
  const words = async () => (await line()).querySelector("p")!.textContent;
  const buttons = async () =>
    within(await line())
      .queryAllByRole("button")
      .map((one) => one.textContent);
  const says = (wanted: string) => waitFor(async () => expect(await words()).toBe(wanted));
  const isAway = () =>
    waitFor(() => expect(screen.queryByRole("group", { name: "Files of the project" })).toBeNull());
  const tab = (label: string) => screen.getByRole("tab", { name: label });

  test("counts, and Show opens the files in its place", async () => {
    const { user, source, add } = await chat();
    const uploads = holdUploads(source);
    expect(screen.queryByRole("group", { name: "Files of the project" })).toBeNull();
    await add(text("a.txt"), text("b.txt"));
    await says("Adding 1 of 2 files");
    expect(await buttons()).toEqual(["Show"]);
    expect(
      within(await line())
        .getByRole("progressbar")
        .getAttribute("aria-valuenow"),
    ).toBe("0");
    await uploads.end(0);
    await says("Adding 2 of 2 files");
    await user.click(within(await line()).getByRole("button", { name: "Show" }));
    await isAway();
    expect(tab("Context").getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(focused()).toBe(tab("Context")));
    expect(screen.getByText("Adding 2 of 2")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: /^Threads/ }));
    await says("Adding 2 of 2 files");
    await uploads.end(1);
    await isAway();
  });

  test("the files are made ready first", async () => {
    const { source, add } = await chat();
    const { call } = source.missions!;
    vi.spyOn(source.missions!, "call").mockImplementation((method, params) =>
      method === "missions.library" ? new Promise(() => {}) : call(method, params),
    );
    await add(text("a.txt"));
    await says("Getting the files ready…");
    expect(await buttons()).toEqual([]);
  });

  test("it waits for a connection that went away, and Go on adds the rest", async () => {
    const { user, source, add } = await chat();
    const { upload } = source;
    const uploads = holdUploads(source);
    await add(text("a.txt"), text("b.txt"), text("c.txt"));
    await uploads.end(0);
    await says("Adding 2 of 3 files");
    away(source);
    await uploads.end(1);
    await says("Waiting for the connection. 1 of 3 files was added.");
    expect(await buttons()).toEqual(["Go on", "Show"]);
    const goOn = within(await line()).getByRole("button", { name: "Go on" });
    expect(goOn.getAttribute("aria-disabled")).toBe("true");
    source.upload = upload;
    back(source);
    expect(goOn.getAttribute("aria-disabled")).not.toBe("true");
    await user.click(goOn);
    await isAway();
    expect(source.missions!.snapshot().rows.get(missionId)?.data).toBeTruthy();
  });

  test("a file with the path of another waits in the tab for the answer", async () => {
    const { user, add } = await chat();
    await add(text("cups.csv"), text("a.txt"));
    await says("1 of these files is here already.");
    expect(await buttons()).toEqual(["Show"]);
    await user.click(within(await line()).getByRole("button", { name: "Show" }));
    expect(await question("1 of these files is here already")).toBeTruthy();
  });

  test("it says what was not added, and Dismiss does so in both places", async () => {
    const { user, add } = await chat();
    await add(text("a.txt"), sized("a.mp4", 30 * 1024 * 1024), sized("b.mp4", 30 * 1024 * 1024));
    await says("2 of 3 files were not added.");
    expect(await buttons()).toEqual(["Show", "Dismiss"]);
    await user.click(within(await line()).getByRole("button", { name: "Dismiss" }));
    await isAway();
    await waitFor(() => expect(focused()).toBe(screen.getByRole("textbox", { name: "Message" })));
    await user.click(tab("Context"));
    await screen.findByRole("button", { name: "View of the files" });
    expect(screen.queryByText(/One file can have at most/)).toBeNull();
  });

  test("one file alone has words of its own", async () => {
    const { add } = await chat();
    await add(sized("a.mp4", 30 * 1024 * 1024));
    await says("1 file was not added.");
  });
});
