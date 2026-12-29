import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { missionLibraryFeature, missionNamesFeature, missionsFeature } from "@whaleshark/protocol";
import { useState } from "react";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop";
import { failed, MissionError, SourceProvider } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { setupUser } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { connectedState } from "../test/server";
import { createMockSource, project, session } from "../test/sessions";
import { AddContext, noContext, type Context } from "./AddContext";
import { fromDialog } from "./chosen-files";
import { FormFiles } from "./form-files";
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
const choose = async (files: readonly File[], label = "Files to add") => {
  await act(async () => void fireEvent.change(form().getByLabelText(label), { target: { files } }));
  await waitFor(() => expect(screen.queryByText("Looking through what you chose…")).toBeNull());
};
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
  const entriesWithFiles = [
    "FolderThreads work in it directly.",
    "Repository",
    "Files…",
    "A copy of a folder…Its files are copied into the project.",
  ];
  const allEntries = [...entriesWithFiles, "SessionsThey move in as threads."];
  const entries = async () =>
    (await screen.findAllByRole("menuitem")).map((item) => item.textContent);

  test("offers what is copied beside what agents get access to", async () => {
    const { user } = await open();
    act(() => plus().focus());
    await user.keyboard("{Enter}");
    expect(await entries()).toEqual(allEntries);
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

  test("Space and the arrows reach the picker, and cancelling gives the plus focus", async () => {
    const { user } = await open();
    const input = form().getByLabelText<HTMLInputElement>("Files to add");
    const asked = vi.spyOn(input, "click").mockImplementation(() => {});
    act(() => plus().focus());
    await user.keyboard(" ");
    await waitFor(() => expect(focused()?.textContent).toMatch(/^Folder/));
    await user.keyboard("{ArrowDown}{ArrowDown}{Enter}");
    expect(asked).toHaveBeenCalledOnce();
    fireEvent(input, new Event("cancel", { bubbles: true }));
    await waitFor(() => expect(focused()).toBe(plus()));
    expect(rows()).toEqual([]);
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

  test("a computer that keeps files but cannot move sessions offers four choices", async () => {
    const { user, source } = await open();
    sync(source, [missionLibraryFeature]);
    await user.click(plus());
    expect(await entries()).toEqual(entriesWithFiles);
  });

  test("files can be chosen while the computer is away", async () => {
    const { user, source } = await open();
    away(source);
    await user.click(plus());
    expect(await entries()).toEqual(allEntries);
    await user.keyboard("{Escape}");
    await choose([text("plan.md")]);
    expect(rows()).toEqual(["plan.md7 bytes"]);
  });

  function renderNearlyFullContext() {
    const projects = Array.from({ length: 21 }, (_, i) => trusted(`p${i + 1}`, `Folder ${i + 1}`));
    const sessions = [session("mine")];
    const source = createMockSource({ projects, sessions });
    const files = new FormFiles();
    const folders = projects.slice(0, 19).map(({ id }) => id);
    function NearlyFull() {
      const [value, setValue] = useState<Context>({ ...noContext, folders, isAgreed: true });
      return (
        <AddContext
          value={value}
          projects={projects}
          movable={sessions}
          error={undefined}
          cloneError={undefined}
          files={files}
          takesFiles
          isBusy={false}
          onDropped={() => {}}
          onChange={setValue}
        />
      );
    }
    render(
      <SourceProvider source={source}>
        <NearlyFull />
      </SourceProvider>,
    );
  }

  test("with 20 folders only the entries for folders are grey", async () => {
    const user = setupUser();
    renderNearlyFullContext();
    const add = screen.getByRole("button", { name: "Add context" });
    const openMenu = async () => {
      await user.click(add);
      const items = await screen.findAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual(allEntries);
      return items.map((item) => item.ariaDisabled);
    };
    expect(await openMenu()).toEqual([null, null, null, null, null]);
    await user.click(screen.getByRole("menuitem", { name: /^Folder/ }));
    const list = within(await screen.findByRole("dialog", { name: "Add a folder" }));
    await user.click(list.getByRole("button", { name: "Folder 20" }));
    expect(screen.getAllByRole("button", { name: /^Take out / })).toHaveLength(20);
    expect(await openMenu()).toEqual(["true", "true", null, null, null]);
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
    expect(button("Take out a[U+202E]xe.txt")).toBeTruthy();
    expect(context().getByText("Added a[U+202E]xe.txt")).toBeTruthy();
  });

  test("the tooltip of the X gives the whole name", async () => {
    const { user } = await open();
    const long = `${"long".repeat(50)}.md`;
    await choose([text(long)]);
    const label = `Take out ${long}`;
    act(() => plus().focus());
    await user.tab();
    expect(focused()).toBe(button(label));
    expect((await screen.findByText("Take out")).textContent).toBe(label);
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

  test("the folder picker can be stopped before it reaches the end of a large choice", async () => {
    const { sent } = await open();
    fireEvent.change(name(), { target: { value: "Tea" } });
    const last = vi.fn(() => "Brand/plan.md");
    const plan = Object.defineProperty(text("plan.md"), "webkitRelativePath", { get: last });
    const hidden = many(1000, "Brand/node_modules/");
    const files = [...hidden, plan];
    fireEvent.change(form().getByLabelText("A folder to add"), { target: { files } });
    expect(last).not.toHaveBeenCalled();
    expect(context().getByText("Looking through what you chose…")).toBeTruthy();
    fireEvent.click(button("Create project"));
    expect(button("Creating…").ariaDisabled).toBe("true");
    fireEvent.click(button("Stop"));
    await waitFor(() => expect(screen.queryByText("Looking through what you chose…")).toBeNull());
    expect(focused()).toBe(plus());
    expect(rows()).toEqual([]);
    expect(sent("missions.create")).toEqual([]);
    expect(last).not.toHaveBeenCalled();

    await chooseFolder(...hidden, text("Brand/plan.md", "Tea"));
    expect(rows()).toEqual([
      "Brand1 file · 3 bytes1 hidden file or folder of packages was left out.",
    ]);
    expect(last).not.toHaveBeenCalled();
    expect(sent("missions.create")).toEqual([]);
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

  test("finishing a read behind the discard question cannot create the project", async () => {
    const { user, sent, source } = await open();
    const upload = vi.spyOn(source, "upload");
    let read = () => {};
    const hold = new Promise<void>((resolve) => (read = resolve));
    await drop(dialog(), dragged(folderEntry("Brand", [fileEntry(text("a.svg"))], hold)));
    await user.keyboard("Tea{Enter}{Escape}");
    const asked = await question("Discard this project?");
    await act(async () => read());
    await user.click(within(asked).getByRole("button", { name: "Discard" }));
    await isGone("New project");
    expect(sent("missions.create")).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  test("Discard stops a folder before the next page is read", async () => {
    const { user } = await open();
    let read = () => {};
    const hold = new Promise<void>((resolve) => (read = resolve));
    const folder = folderEntry("Brand", [fileEntry(text("a.svg"))], hold);
    const reader = folder.createReader();
    const pages = vi.spyOn(reader, "readEntries");
    const held = { ...folder, createReader: () => reader };
    await drop(dialog(), dragged(held));
    await user.keyboard("{Escape}");
    const asked = await question("Discard this project?");
    await user.click(within(asked).getByRole("button", { name: "Discard" }));
    await isGone("New project");
    await act(async () => read());
    expect(pages).toHaveBeenCalledOnce();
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

  test("Escape ends the drag and leaves the dialog open", async () => {
    const { user } = await open();
    await user.keyboard("Tea");
    const dataTransfer = dragged(fileEntry(text("plan.md")));
    fireEvent.dragOver(name(), { dataTransfer });
    expect(target()).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(target()).toBeNull();
    expect(name().value).toBe("Tea");
    expect(screen.queryByRole("dialog", { name: "Discard this project?" })).toBeNull();
  });

  test("a dropped folder is a copy, and no folder is added to the app", async () => {
    const droppedPath = vi.fn(() => "/code/Brand");
    await open(empty(), readDesktop({ platform: "linux", droppedPath }));
    const brand = folderEntry("Brand", [
      fileEntry(text("logo.svg", "123")),
      folderEntry(".git", []),
      folderEntry("node_modules", []),
    ]);
    const picture = (name: string) => fileEntry(text(name));
    await drop(dialog(), dragged(picture("a.png"), brand, picture("b.png"), picture("c.png")));
    expect(rows()).toEqual([
      "a.png5 bytes",
      "Brand1 file · 3 bytes2 hidden files or folders of packages were left out.",
      "b.png5 bytes",
      "c.png5 bytes",
    ]);
    expect(context().getAllByText("Added 4 files")).toHaveLength(1);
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
    const droppedPath = vi.fn(() => "/code/Brand");
    const { user } = await open(empty(), readDesktop({ platform: "linux", droppedPath }));
    const behind = name();
    await user.keyboard("Tea{Escape}");
    const asked = await question("Discard this project?");
    const dataTransfer = dragged(fileEntry(text("plan.md")));
    fireEvent.dragOver(asked, { dataTransfer });
    fireEvent.dragOver(behind, { dataTransfer });
    expect(target()).toBeNull();
    await drop(behind, dataTransfer);
    await drop(asked, dragged(folderEntry("Brand", [fileEntry(text("a.svg"))])));
    expect(droppedPath).not.toHaveBeenCalled();
    await user.click(within(asked).getByRole("button", { name: "Keep editing" }));
    expect(rows()).toEqual([]);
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

  test("every refused path can be read before dismissing the report", async () => {
    const { user } = await open();
    const films = Array.from({ length: 11 }, (_, i) => sized(`film-${i}.mp4`, 30 * 1024 * 1024));
    await choose([...films, text("plan.md")]);
    await user.click(within(said()).getByRole("button", { name: "Show 1 more" }));
    for (const file of films) expect(within(said()).getByText(file.name)).toBeTruthy();
    expect(rows()).toEqual(["plan.md7 bytes"]);
    await user.click(button("Dismiss"));
    expect(context().queryByRole("alert")).toBeNull();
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

  test("the folder limit counts folders from earlier choices", async () => {
    await open();
    await chooseFolder(text("Brand/logo.svg"));
    await chooseFolder(...Array.from({ length: 199 }, (_, i) => text(`Notes/${i}/plan.md`)));
    expect(said().textContent).toContain("at most 200 folders");
    expect(said().textContent).toContain(useTheFolder);
    expect(rows()).toEqual(["Brand1 file · 14 bytes"]);
  });

  test("a file and a folder in the same drop cannot claim the same name", async () => {
    await open();
    const brand = folderEntry("Brand", [fileEntry(text("a.svg")), folderEntry(".git", [])]);
    await drop(dialog(), dragged(fileEntry(text("Brand")), brand));
    expect(said().textContent).toContain("A file has the name of the folder “Brand”.");
    expect(said().textContent).toContain("Brand/a.svg");
    expect(rows()).toEqual(["Brand5 bytes"]);
    await choose([text("a".repeat(256)), text("plan.md")]);
    expect(said().textContent).toContain("Its name or path is too long");
    expect(rows()).toEqual(["Brand5 bytes", "plan.md7 bytes"]);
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

  test("keeping the old file may leave too little room for the others", async () => {
    const { user } = await open();
    const full = 20 * 1024 * 1024;
    await choose(Array.from({ length: 51 }, (_, i) => sized(`${i}.mp4`, full)));
    await choose([text("0.mp4"), sized("more.mp4", full)]);
    const asked = await question("1 of these files is in the list already");
    await user.click(within(asked).getByRole("button", { name: "Only add the others" }));
    expect(context().getByRole("alert").textContent).toContain("at most 1 GiB together");
    expect(rows()[0]).toBe("0.mp420 MiB");
    expect(context().queryByRole("button", { name: "Take out more.mp4" })).toBeNull();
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

  test("a folder keeps being read during a visit to Settings", async () => {
    const { user } = await open();
    let read = () => {};
    const hold = new Promise<void>((resolve) => (read = resolve));
    await drop(dialog(), dragged(folderEntry("Brand", [fileEntry(text("a.svg"))], hold)));
    await user.keyboard("{Control>},{/Control}");
    await screen.findByRole("group", { name: "General" });
    await act(async () => read());
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "New project" });
    expect(rows()).toEqual(["Brand1 file · 5 bytes"]);
  });

  test("a creation that fails keeps them", async () => {
    const { user, call, sent } = await open();
    await choose([text("plan.md")]);
    act(() => name().focus());
    call.mockRejectedValueOnce(new Error("The disk is full."));
    await user.keyboard("Tea{Enter}");
    expect((await form().findByRole("alert")).textContent).toBe("The disk is full.");
    expect(rows()).toEqual(["plan.md7 bytes"]);
    expect(sent("missions.libraryAdd")).toEqual([]);
    await user.click(button("Create project"));
    await isShown();
    await waitFor(() => expect(sent("missions.libraryAdd")).toMatchObject([{ path: "plan.md" }]));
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
  test("the answer starts adding even after the page has gone", async () => {
    const source = empty();
    const request = source.missions!.call;
    const { user, call, sent, unmount } = await open(source);
    let finish = () => {};
    const hold = new Promise<void>((resolve) => (finish = resolve));
    call.mockImplementationOnce(async (method, params) => {
      await hold;
      return request(method, params);
    });
    await choose([text("plan.md")]);
    await user.type(name(), "Tea{Enter}");
    expect(sent("missions.create")).toMatchObject([{ files: 1 }]);
    expect(sent("missions.libraryAdd")).toEqual([]);
    unmount();
    await act(async () => finish());
    await waitFor(() => expect(sent("missions.libraryAdd")).toMatchObject([{ path: "plan.md" }]));
  });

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

  test("Try again in Context adds the original files after the first list failed", async () => {
    const source = empty();
    const request = source.missions!.call;
    const { user, call, sent } = await open(source);
    let fails = true;
    call.mockImplementation(async (method, params) => {
      if (method === "missions.library" && fails) throw new MissionError("The files are busy.");
      return request(method, params);
    });
    await choose([text("plan.md")]);
    await chooseFolder(text("Brand/logo.svg"));
    await user.type(name(), "Tea{Enter}");
    await isShown();
    await screen.findByText("2 of 2 files were not added.");
    await user.click(screen.getByRole("button", { name: "Show" }));
    await screen.findByText("The files are busy.");
    expect(sent("missions.libraryAdd")).toEqual([]);
    fails = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(sent("missions.libraryAdd")).toMatchObject([
        { path: "plan.md" },
        { path: "Brand/logo.svg", fromFolder: true },
      ]),
    );
    expect(await screen.findByText("Added 2 files.")).toBeTruthy();
    expect(screen.queryByText("The files are busy.")).toBeNull();
    expect(sent("missions.create")).toHaveLength(1);
  });

  test("Try again sends only the files that failed to upload or save", async () => {
    const source = empty();
    const request = source.missions!.call;
    const { user, call, sent } = await open(source);
    const upload = vi.spyOn(source, "upload");
    upload.mockResolvedValueOnce(failed("Upload failed.", "failed"));
    let first = true;
    call.mockImplementation(async (method, params) => {
      if (method === "missions.libraryAdd" && first) {
        first = false;
        throw new MissionError("Could not save the file.");
      }
      return request(method, params);
    });
    await choose([text("plan.md")]);
    await chooseFolder(text("Brand/logo.svg"));
    await choose([text("notes.txt")]);
    await user.type(name(), "Tea{Enter}");
    await isShown();
    await screen.findByText("2 of 3 files were not added.");
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText(/Upload failed\./)).toBeTruthy();
    expect(screen.getByText(/Could not save the file\./)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText("Added 2 files.");
    expect(upload.mock.calls.map(([name]) => name)).toEqual([
      "plan.md",
      "logo.svg",
      "notes.txt",
      "plan.md",
    ]);
    const adds = sent("missions.libraryAdd");
    expect(adds).toMatchObject([
      { path: "Brand/logo.svg", fromFolder: true },
      { path: "notes.txt" },
      { path: "plan.md" },
      adds[0],
    ]);
    expect(screen.queryByText(/Not added:/)).toBeNull();
    expect(sent("missions.create")).toHaveLength(1);
  });

  test("without files nothing about them is sent", async () => {
    const { user, sent } = await open();
    await user.keyboard("Tea{Enter}");
    await isShown();
    expect(sent("missions.create")[0]).not.toHaveProperty("files");
  });

  test("a message goes through during 200 uploads that pause after 50 and resume", async () => {
    const { user, source, sent } = await open();
    const send = vi.spyOn(source, "send");
    const { upload } = source;
    let give = () => {};
    const hold = new Promise<void>((resolve) => (give = resolve));
    source.upload = async (...args) => {
      if (args[0] === "50.txt") await hold;
      return upload(...args);
    };
    await choose(many(200));
    await user.type(name(), "Tea{Enter}");
    await isShown();
    expect(sent("missions.create")).toMatchObject([{ files: 200 }]);
    const message = await screen.findByRole("textbox", { name: "Message" });
    await screen.findByText("Adding 51 of 200 files");
    expect(focused()).toBe(message);
    await user.type(message, "Read the plan{Enter}");
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send.mock.calls[0]![1]).toBe("Read the plan");
    expect(sent("missions.libraryAdd")).toHaveLength(50);
    away(source);
    await act(async () => give());
    await screen.findByText("Waiting for the connection. 50 of 200 files were added.");
    back(source);
    await user.click(screen.getByRole("button", { name: "Go on" }));
    await screen.findByText("Added 200 files.");
    const view = currentView(getHistory());
    if (view.kind !== "mission") throw new Error("The chat closed");
    const { entries } = await source.missions!.call("missions.library", { id: view.id });
    expect(entries).toHaveLength(200);
  });
});

describe("the line above the message box", () => {
  async function chat(width = 1440) {
    const { sample, mission } = friends();
    const source = createMockSource(sample, { missions: [mission] });
    const app = renderApp({ source, width });
    act(() => showView({ kind: "mission", machine: "local", id: missionId }));
    await screen.findByRole("region", { name: "Conversation" });
    const add = (...files: File[]) =>
      act(async () =>
        adderOf(source.missions!, missionId).add({
          source,
          folder: "",
          chosen: fromDialog(files),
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
    expect(screen.getAllByText("Added 2 files.")).toHaveLength(1);
    await user.click(tab("Context"));
    expect(screen.queryByText("Added 2 files.")).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^Threads/ }));
    expect(screen.queryByText("Added 2 files.")).toBeNull();
  });

  test("Try again announces one total for files from separate choices", async () => {
    const { user, source, add } = await chat();
    const upload = vi.spyOn(source, "upload");
    for (const name of ["plan.md", "notes.txt"]) {
      upload.mockResolvedValueOnce(failed("Busy.", "failed"));
      await add(text(name));
    }
    await says("2 of 2 files were not added.");
    await user.click(within(await line()).getByRole("button", { name: "Show" }));
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const added = await screen.findByText(/^Added \d+ files?\.$/);
    expect(added.getAttribute("role")).toBe("status");
    expect(added.textContent).toBe("Added 2 files.");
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

  test.each(["chat", "Context"])("Dismiss in %s clears a failed comparison", async (view) => {
    const { user, source, add } = await chat();
    const upload = vi.spyOn(source, "upload");
    vi.spyOn(source.missions!, "call").mockRejectedValueOnce(new MissionError("Busy."));
    await add(text("first.txt"));
    await says("1 file was not added.");
    if (view === "Context") {
      await user.click(within(await line()).getByRole("button", { name: "Show" }));
      await screen.findByText("Busy.");
    }
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    await isAway();
    if (view === "chat") await user.click(tab("Context"));
    expect(screen.queryByText("Busy.")).toBeNull();
    await screen.findByRole("button", { name: "View of the files" });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: /^Threads/ }));
    await isAway();
    await add(text("second.txt"));
    await screen.findByText("Added 1 file.");
    expect(upload.mock.calls.map(([name]) => name)).toEqual(["second.txt"]);
  });

  test("in a narrow window Show opens Context with the same progress", async () => {
    const { user, source, add } = await chat(320);
    const uploads = holdUploads(source);
    await add(text("plan.md"));
    await says("Adding 1 of 1 file");
    await user.click(within(await line()).getByRole("button", { name: "Show" }));
    await isAway();
    expect(await screen.findByText("Adding 1 of 1")).toBeTruthy();
    expect(tab("Context").getAttribute("aria-selected")).toBe("true");
    await uploads.end(0);
    expect(await screen.findByText("Added 1 file.")).toBeTruthy();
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
