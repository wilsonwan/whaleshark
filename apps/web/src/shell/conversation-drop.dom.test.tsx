import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { sessionDraft } from "../composer";
import { readDesktop } from "../desktop";
import { renderApp, sampleAgents, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { friends, missionId } from "../test/missions";
import { questionRequest } from "../test/requests";
import { createMockSource, needing, project, session } from "../test/sessions";
import { userItem } from "../test/timeline";

beforeEach(useFastClock);

type Source = ReturnType<typeof createMockSource>;

const idOf = (name: string) => name.padEnd(22, "_");
const place = { kind: "mission", machine: "local", id: missionId } as const;
const words = "Drop to attach";
const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
const map = new File(["world"], "map.txt", { type: "text/plain" });
const of = (...files: File[]) => ({ dataTransfer: { types: ["Files"], files } });
const over = { dataTransfer: { types: ["Files"] } };

const conversation = (id: string) =>
  document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!;
const messages = (id: string) => within(conversation(id)).getByLabelText("Conversation");
const names = (source: Source, id: string) =>
  sessionDraft(source, id)
    .read()
    .chips.map((chip) => chip.file.name);
const signs = () => screen.queryAllByText(words);

async function openSession(options: Parameters<typeof createMockSource>[1] = {}) {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a"), session("b")],
      timelines: { a: [userItem(1, "Earlier")] },
    },
    options,
  );
  const app = renderApp({ source, desktop: readDesktop({ droppedPath: () => "/code/Meadow" }) });
  act(() => showView({ kind: "session", id: "a" }));
  await screen.findByText("Earlier");
  return { ...app, source, draft: sessionDraft(source, "a") };
}

async function openProject(archivedAt: number | null = null) {
  const { sample, mission } = friends();
  mission.mission.archivedAt = archivedAt;
  const source = createMockSource(sample, { missions: [mission] });
  const app = renderApp({ source });
  act(() => showView({ ...place, thread: idOf("laptop") }));
  await screen.findByText(/^Joining works now/);
  await waitFor(() => expect(conversation("chat")).toBeTruthy());
  return { ...app, source };
}

test("the messages of a session take files, and its box keeps the words and gets the focus", async () => {
  const { user, source, draft } = await openSession();
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await user.type(box, "Keep this");
  act(() => {
    box.setSelectionRange(4, 4);
    box.blur();
  });
  expect(fireEvent.dragOver(screen.getByText("Earlier"), over)).toBe(false);
  expect(fireEvent.drop(screen.getByText("Earlier"), of(notes, map))).toBe(false);
  await waitFor(() => expect(draft.read().chips.map((c) => c.state)).toEqual(["ready", "ready"]));
  expect(names(source, "a")).toEqual(["notes.txt", "map.txt"]);
  expect(names(source, "b")).toEqual([]);
  expect([box.value, box.selectionStart, document.activeElement]).toEqual(["Keep this", 4, box]);
});

test("a chat and the thread beside it each take their own files, in the messages and around the box", async () => {
  const { source } = await openProject();
  fireEvent.drop(messages("chat"), of(notes));
  await waitFor(() => expect(names(source, "chat")).toEqual(["notes.txt"]));
  expect(names(source, "laptop")).toEqual([]);
  fireEvent.drop(conversation("laptop").querySelector("[data-column]")!, of(map));
  await waitFor(() => expect(names(source, "laptop")).toEqual(["map.txt"]));
  const field = within(conversation("laptop")).getByRole("textbox");
  fireEvent.drop(field, of(notes));
  await waitFor(() => expect(names(source, "laptop")).toEqual(["map.txt", "notes.txt"]));
  expect(names(source, "chat")).toEqual(["notes.txt"]);
});

test("the sign stands once, stays over the children, and goes with the files", async () => {
  await openSession();
  const box = screen.getByRole("textbox", { name: "Message" });
  const earlier = screen.getByText("Earlier");
  fireEvent.dragOver(earlier, { dataTransfer: { types: ["text/uri-list", "text/plain"] } });
  expect(signs()).toHaveLength(0);

  fireEvent.dragEnter(earlier, over);
  await waitFor(() => expect(signs()).toHaveLength(1));
  const sign = signs()[0]!;
  expect(sign.parentElement!.className).toContain("pointer-events-none");
  fireEvent.dragEnter(box, over);
  fireEvent.dragLeave(earlier, over);
  fireEvent.dragOver(box, over);
  expect(signs()).toEqual([sign]);
  fireEvent.dragLeave(box, over);
  expect(signs()).toHaveLength(0);

  fireEvent.dragOver(box, over);
  expect(signs()).toHaveLength(1);
  fireEvent.drop(box, of(notes));
  expect(signs()).toHaveLength(0);
});

test("the chat shows no sign while files are over the thread", async () => {
  await openProject();
  fireEvent.dragOver(messages("laptop"), over);
  await waitFor(() => expect(signs()).toHaveLength(1));
  expect(conversation("laptop").contains(signs()[0]!)).toBe(true);
});

test("a drop that something inside took is left to it", async () => {
  const { sample, mission } = friends();
  const source = createMockSource(
    {
      ...sample,
      sessions: [needing("asks", "question", Date.now(), {}, questionRequest("which"))],
    },
    { missions: [mission] },
  );
  renderApp({ source });
  act(() => showView({ kind: "session", id: "asks" }));
  await waitFor(() => expect(conversation("asks")).toBeTruthy());
  const inner = document.createElement("div");
  inner.addEventListener("drop", (event) => event.preventDefault());
  messages("asks").append(inner);
  fireEvent.drop(inner, of(notes));
  expect(names(source, "asks")).toEqual([]);
  expect(sessionDraft(source, "asks").read().failure).toBeNull();
});

test.each([
  ["send", /^Nothing was attached, because a message is being sent\. Drop the file again after/],
  ["edit", /^Nothing was attached, because a waiting message is coming back to the box\. Drop/],
] as const)("while a waiting message is taken to %s it, a drop says why", async (taking, why) => {
  const { draft, source } = await openSession();
  act(() => draft.update({ taking }));
  fireEvent.dragOver(screen.getByText("Earlier"), over);
  expect(signs()).toHaveLength(0);
  fireEvent.drop(screen.getByText("Earlier"), of(notes));
  expect(screen.getByText(why)).toBeTruthy();
  act(() => draft.update({ taking: null, failure: null }));
  act(() => draft.update({ taking }));
  fireEvent.drop(screen.getByRole("textbox", { name: "Message" }), of(notes));
  expect(screen.getByText(why)).toBeTruthy();
  act(() => draft.update({ taking: null }));
  expect(screen.getByText(why)).toBeTruthy();
  fireEvent.drop(screen.getByText("Earlier"), of(notes));
  await waitFor(() => expect(names(source, "a")).toEqual(["notes.txt"]));
  expect(screen.queryByText(why)).toBeNull();
});

test("a drop without a file, and one that the agent does not take, say so under the box", async () => {
  const agent = sampleAgents[0]!;
  const capabilities = { ...agent.capabilities, images: false, files: false };
  const { draft } = await openSession({ agents: [{ ...agent, capabilities }] });
  fireEvent.dragOver(screen.getByText("Earlier"), over);
  await act(async () => {});
  expect(signs()).toHaveLength(0);
  fireEvent.drop(screen.getByText("Earlier"), of(notes));
  expect(await screen.findByText("The agent does not take attachments.")).toBeTruthy();
  fireEvent.drop(screen.getByText("Earlier"), of());
  expect(await screen.findByText("What was dropped has no file that can be read.")).toBeTruthy();
  expect(draft.read().chips).toEqual([]);
});

test("an archived session takes files on its page, as its box does", async () => {
  const { source } = await openSession();
  act(() => source.put({ sessions: [session("a", { archivedAt: Date.now() })] }));
  fireEvent.dragOver(screen.getByText("Earlier"), over);
  await waitFor(() => expect(signs()).toHaveLength(1));
  fireEvent.drop(screen.getByText("Earlier"), of(notes));
  await waitFor(() => expect(names(source, "a")).toEqual(["notes.txt"]));
});

test("an archived project says why above its bar, until it is left or brought back", async () => {
  const { source, user } = await openProject(Date.now());
  const why = "This project is archived. Files cannot be attached here now.";
  await within(conversation("laptop")).findByText("This project is archived.");
  fireEvent.dragOver(messages("laptop"), over);
  expect(signs()).toHaveLength(0);
  fireEvent.drop(messages("laptop"), of(notes));
  const alert = within(conversation("laptop")).getByRole("alert");
  expect(alert.textContent).toBe(why);
  expect(alert.nextElementSibling?.getAttribute("aria-label")).toBe("Archived project");
  expect(within(conversation("chat")).queryByRole("alert")).toBeNull();
  expect(names(source, "laptop")).toEqual([]);
  expect(sessionDraft(source, "laptop").read().failure).toBeNull();
  await user.click(within(conversation("laptop")).getByRole("button", { name: "Bring back" }));
  await waitFor(() => expect(screen.queryByText(why)).toBeNull());

  await act(() => source.missions!.call("missions.archive", { id: missionId, archived: true }));
  fireEvent.drop(messages("chat"), of(notes));
  expect(screen.getByText(why)).toBeTruthy();
  act(() => showView({ kind: "missions" }));
  act(() => showView(place));
  await waitFor(() => expect(conversation("chat")).toBeTruthy());
  expect(screen.queryByText(why)).toBeNull();
});

test("a paused project says why in each conversation, until it goes on", async () => {
  const { source, user } = await openProject();
  const drafts = () => ["chat", "laptop"].flatMap((id) => names(source, id));
  await act(() => source.missions!.call("missions.pause", { id: missionId, paused: true }));
  const why = "This project is paused. Files cannot be attached here now.";
  for (const id of ["chat", "laptop"]) {
    fireEvent.dragOver(messages(id), over);
    expect(signs()).toHaveLength(0);
    fireEvent.drop(messages(id), of(notes));
    const alert = within(conversation(id)).getByText(why);
    expect(alert.nextElementSibling?.getAttribute("aria-label")).toBe("Paused project");
  }
  const bar = within(conversation("chat")).getByLabelText("Paused project");
  await user.click(within(bar).getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(screen.queryByText(why)).toBeNull());
  expect(drafts()).toEqual([]);
  fireEvent.drop(messages("laptop"), of(notes));
  await waitFor(() => expect(drafts()).toEqual(["notes.txt"]));
});

test("a folder opens Add folder and stays out of the box", async () => {
  const { draft } = await openSession();
  const upload = vi.fn();
  draft.subscribe(upload);
  fireEvent.drop(screen.getByText("Earlier"), {
    dataTransfer: {
      types: ["Files"],
      items: [{ webkitGetAsEntry: () => ({ isDirectory: true }) }],
      files: [new File([], "Meadow")],
    },
  });
  expect(await screen.findByRole("dialog", { name: "Add folder" })).toBeTruthy();
  expect(upload).not.toHaveBeenCalled();
});
