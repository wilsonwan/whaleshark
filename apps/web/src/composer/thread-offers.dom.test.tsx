import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { FilesFindResult, MissionPart } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import type { Outcome } from "../sessions";
import { renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { createMockSource, session } from "../test/sessions";

beforeEach(useFastClock);

const minute = 60_000;
const idOf = (name: string) => name.padEnd(22, "_");
type SessionFields = NonNullable<Parameters<typeof session>[1]>;
type Thread = [
  id: string,
  title: string,
  minutesAgo: number,
  fields?: SessionFields,
  state?: string,
];

const cups: Thread = ["cups", "Cups page", 1];
const poem: Thread = ["poem", "Tea poem", 5, {}, "done"];
const till: Thread = [
  "till",
  "The big till",
  9,
  { state: "working", workingSince: Date.now() - minute },
];

const files = (...paths: string[]): Outcome<FilesFindResult> => ({
  ok: true,
  value: { paths, complete: true },
});

/** The chat of a project with these threads, and with files that a search finds at once. */
async function open(threads: readonly Thread[], find = files("src/tea.ts")) {
  const now = Date.now();
  const { sample, mission } = friends(now);
  const parts = threads.map(([id, title, minutes, , state = "working"]): MissionPart => ({
    id: idOf(id),
    title,
    detail: "",
    state,
    note: "",
    session: id,
    pullRequests: [],
    updatedAt: now - minutes * minute,
  }));
  const sessions = threads.map(([id, title, minutes, fields]) =>
    session(id, {
      title,
      state: "done",
      mission: { id: missionId, part: idOf(id) },
      lastActivity: now - minutes * minute,
      ...fields,
    }),
  );
  const [chat] = sample.sessions;
  const idea: MissionPart = {
    ...friends(now).mission.parts!.find(({ session }) => session === null)!,
    id: idOf("idea"),
    title: "An idea about tea",
  };
  const source = createMockSource(
    { ...sample, sessions: [chat!, session("alone"), ...sessions], timelines: {} },
    { missions: [{ ...mission, parts: [...parts, idea], asks: [] }] },
  );
  const search = vi.spyOn(source, "findFiles").mockResolvedValue(find);
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await waitFor(() => expect(box()).toBeTruthy());
  await waitFor(() =>
    expect(screen.getAllByText(threads[0]?.[1] ?? "An idea about tea").length).toBeGreaterThan(0),
  );
  return { source, search, send, user };
}

const box = () =>
  document.querySelector<HTMLTextAreaElement>('[data-conversation="chat"] textarea')!;
const write = (value: string, caret = value.length) => {
  const field = box();
  act(() => field.focus());
  fireEvent.change(field, { target: { value, selectionStart: caret, selectionEnd: caret } });
};
const list = () => screen.queryByRole("listbox", { name: "Threads and files" });
const rows = () => screen.queryAllByRole("option").map(({ textContent }) => textContent);
const selected = () => document.querySelector('[role="option"][aria-selected="true"]')?.textContent;
const tinted = () =>
  [...document.querySelectorAll("[data-named-words]")].map(({ textContent }) => textContent);
const press = (key: string) => fireEvent.keyDown(box(), { key });

test("the threads come first, the last active on top, and tell how they stand", async () => {
  await open([till, poem, cups, ["gone", "Archived one", 0, { archivedAt: 1 }]]);
  write("@");
  await screen.findByRole("option", { name: /tea.ts/ });
  expect(rows()).toEqual([
    "Thread Cups page",
    "Thread Tea poemResolved",
    "Thread The big tillWorking",
    "File tea.tssrc",
  ]);
  expect(list()).toBeTruthy();
});

test("with words, titles that begin with them come before other words and the rest", async () => {
  await open([
    ["a", "Instead of cups", 1],
    ["b", "A teapot", 2],
    ["c", "Tea poem", 3],
    ["d", "TEA for two", 4],
  ]);
  write("@tea");
  await waitFor(() =>
    expect(rows()).toEqual([
      "Thread Tea poem",
      "Thread TEA for two",
      "Thread A teapot",
      "Thread Instead of cups",
      "File tea.tssrc",
    ]),
  );
});

test("a row that is chosen stays chosen when the files come, and Enter does not wait for them", async () => {
  const { search, send } = await open([cups, poem]);
  let answer = (_: Outcome<FilesFindResult>) => {};
  search.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  write("Ask @");
  expect(rows()).toHaveLength(2);
  expect(within(list()!).queryByRole("status")).toBeNull();
  press("ArrowDown");
  expect(selected()).toContain("Tea poem");
  await waitFor(() => expect(search).toHaveBeenCalled());
  await act(async () => answer(files("a.ts", "b.ts")));
  expect(rows()).toHaveLength(4);
  expect(selected()).toContain("Tea poem");
  press("Enter");
  expect(box().value).toBe("Ask @Tea poem ");
  expect(box().selectionStart).toBe(box().value.length);
  expect(list()).toBeNull();

  search.mockReturnValue(new Promise(() => {}));
  write("@cu");
  press("Enter");
  expect(box().value).toBe("@Cups page ");
  expect(send).not.toHaveBeenCalled();
});

test("activity in a thread does not move the rows under the finger", async () => {
  const { source } = await open([cups, poem]);
  write("@");
  await screen.findByRole("option", { name: /tea.ts/ });
  const row = source.getState()!.sessions.find(({ id }) => id === "poem")!;
  act(() => source.put({ sessions: [{ ...row, lastActivity: Date.now() + minute }] }));
  expect(selected()).toContain("Cups page");
  expect(rows()[1]).toContain("Tea poem");
});

test("a search of files that fails leaves the threads and says so below them", async () => {
  const failed = { ok: false, failure: { message: "The folder is gone" } } as Outcome<never>;
  await open([cups], failed);
  write("@");
  await screen.findByText("The folder is gone");
  expect(rows()).toEqual(["Thread Cups page"]);
  write("@nothing");
  await waitFor(() =>
    expect(within(list()!).getByRole("status").textContent).toBe("The folder is gone"),
  );
});

test("one line says that nothing fits", async () => {
  await open([cups], files());
  write("@zebra");
  await within(await screen.findByRole("listbox")).findByText("Nothing fits.");
  expect(rows()).toEqual([]);
});

test("the list stays open over a space while a title fits, and looks for no files then", async () => {
  const { search } = await open([cups, poem]);
  write("Ask @cups");
  await waitFor(() => expect(search).toHaveBeenCalledTimes(1));
  write("Ask @cups ");
  expect(rows()).toEqual(["Thread Cups page"]);
  write("Ask @cups pa");
  expect(rows()).toEqual(["Thread Cups page"]);
  press("Tab");
  expect(box().value).toBe("Ask @Cups page ");
  write("Ask @cups x");
  expect(list()).toBeNull();
  write("Ask @cups\npa");
  expect(list()).toBeNull();
  expect(search).toHaveBeenCalledTimes(1);
});

test("a complete name closes the list, so that Enter sends it also beside a longer title", async () => {
  const { send } = await open([cups, ["fixes", "Cups page fixes", 3]]);
  write("@Cups page");
  expect(rows()).toHaveLength(2);
  write("@Cups page ");
  expect(list()).toBeNull();
  write("@Cups page fix");
  expect(list()).toBeNull();
  write("@Cups page fix this");
  press("Enter");
  expect(send).toHaveBeenCalledWith("chat", "@Cups page fix this", expect.anything());
});

test("threads with the same title tell when they were active and go in with their id", async () => {
  await open([
    ["new1", "Cups page", 3],
    ["old1", "Cups page", 130, {}, "done"],
  ]);
  write("@cups");
  expect(rows()).toEqual(["Thread Cups page3m ago", "Thread Cups pageResolved · 2h ago"]);
  press("ArrowDown");
  press("Enter");
  expect(box().value).toBe("@Cups page (old1) ");
  expect(tinted()).toEqual(["@Cups page (old1)"]);
});

test("the keys move, and Escape closes and leaves the text", async () => {
  await open([cups, poem], files());
  write("@");
  press("ArrowUp");
  expect(selected()).toContain("Tea poem");
  press("ArrowDown");
  expect(selected()).toContain("Cups page");
  press("Escape");
  expect(list()).toBeNull();
  expect(box().value).toBe("@");
});

test("a project without threads has its files", async () => {
  await open([]);
  write("@");
  await screen.findByRole("option", { name: /tea.ts/ });
  expect(rows()).toEqual(["File tea.tssrc"]);
});

test("the plus menu offers a thread or a file", async () => {
  const { user } = await open([cups]);
  const chat = within(document.querySelector<HTMLElement>('[data-conversation="chat"]')!);
  await user.click(chat.getByRole("button", { name: "Add to the message" }));
  await user.click(await screen.findByRole("menuitem", { name: "A thread or a file" }));
  await waitFor(() => expect(list()).toBeTruthy());
  expect(box().value).toBe("@");
});

test("a session that is no project chat has only files", async () => {
  await open([cups]);
  act(() => showView({ kind: "session", id: "alone" }));
  const field = await waitFor(() => {
    const found = document.querySelector<HTMLTextAreaElement>(
      '[data-conversation="alone"] textarea',
    );
    expect(found).toBeTruthy();
    return found!;
  });
  act(() => field.focus());
  fireEvent.change(field, { target: { value: "@Cups", selectionStart: 5, selectionEnd: 5 } });
  await screen.findByRole("listbox", { name: "Files" });
  expect(screen.queryByRole("option", { name: /Thread/ })).toBeNull();
  expect(tinted()).toEqual([]);
});

test("a name is marked in the box while it is whole, and nothing lies there without one", async () => {
  await open([cups, poem]);
  write("Ask @Tea poem and @Cups page.");
  expect(tinted()).toEqual(["@Tea poem", "@Cups page"]);
  const layer = document.querySelector("[data-named-words]")!.parentElement!;
  expect(layer.textContent).toBe("Ask @Tea poem and @Cups page.\n");
  expect(layer.getAttribute("aria-hidden")).toBe("true");
  write("Ask @Tea poe and @Cups page.");
  expect(tinted()).toEqual(["@Cups page"]);
  write("Ask `@Cups page`");
  expect(tinted()).toEqual([]);
  expect(layer.isConnected).toBe(false);
  write("Ask @An idea about tea");
  expect(tinted()).toEqual(["@An idea about tea"]);
});

test("while an input method composes, its Enter picks nothing", async () => {
  await open([cups]);
  write("@");
  fireEvent.keyDown(box(), { key: "Enter", isComposing: true });
  fireEvent.keyDown(box(), { key: "Enter", keyCode: 229 });
  expect(box().value).toBe("@");
});
