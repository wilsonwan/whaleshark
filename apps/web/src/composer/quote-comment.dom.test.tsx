import { showSummaryRows } from "../test/summary";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { quotePlacesFeature } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed } from "../sessions";
import { agentWith, allCapabilities, openSession, startApp } from "../test/agents";
import {
  createMockDictationSource,
  createMockSource,
  renderApp,
  setWindowSize,
  showView,
  sideReply,
} from "../test/app";
import { letCardsSettle } from "../test/cards";
import { useFastClock } from "../test/fast-clock";
import { friends, friendsAsked, missionId } from "../test/missions";
import { markWords } from "../test/selection";
import { project, session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { sessionDraft } from "./drafts";

beforeEach(useFastClock);

const words = "The *cart subtotal is* at least 5000. Shipping is **free above it**.";
const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const comment = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Comment" });
const labels = () =>
  screen.queryAllByRole("group", { name: /^Words from/ }).map((label) => label.textContent);
const button = (name: string) => screen.getByRole("button", { name });
const field = () => within(screen.getByRole("group", { name: "Comment on the words" }));

async function start(fields: Parameters<typeof session>[1] = {}) {
  const at = startApp({
    sessions: [session("a", fields), session("b")],
    timelines: { a: [userItem(1), agentItem(2, words)], b: [agentItem(1, "Other")] },
    features: [quotePlacesFeature],
  });
  await openSession("a");
  const ask = async (text = "cart subtotal is") => {
    markWords(screen.getAllByText(text).at(-1)!);
    await at.user.click(button("Ask about this"));
  };
  return { ...at, ask };
}

test("two quotes with a comment each go out in one message with nothing in the box", async () => {
  const { user, source, ask } = await start();
  await ask();
  expect(document.activeElement).toBe(comment());
  await user.keyboard("Is exactly 5000 included?{Enter}");
  expect(comment()).toBeNull();
  expect(document.activeElement).toBe(box());
  await ask("free above it");
  await user.keyboard("Since when?{Shift>}{Enter}{/Shift}Remove it.{Enter}");
  expect(labels()).toEqual([
    "Comment: Is exactly 5000 included? · cart subtotal is",
    "Comment: Since when?\nRemove it. · free above it",
  ]);
  await user.keyboard("{Enter}");
  const text =
    "> cart subtotal is\n\nIs exactly 5000 included?\n\n> free above it\n\nSince when?\nRemove it.";
  expect(source.send).toHaveBeenCalledOnce();
  const [id, sent, delivery, , , , , quotes] = source.send.mock.calls[0]!;
  expect([id, sent, delivery]).toEqual(["a", text, "start"]);
  expect(quotes?.map(({ seq, start, end }) => [seq, text.slice(start, end)])).toEqual([
    [2, "> cart subtotal is"],
    [2, "> free above it"],
  ]);
  expect(labels()).toEqual([]);
});

test("a sent message has each comment under its quote", async () => {
  const text = "> cart subtotal is\n\nWhy?\n\nFrom the plan:\n\n> Map the route\n\nDo it first.";
  startApp({
    sessions: [session("a")],
    features: [quotePlacesFeature],
    timelines: {
      a: [
        agentItem(1, words),
        { ...userItem(2, text), quotes: [{ item: "i1", seq: 1, start: 0, end: 18 }] },
      ],
    },
  });
  await openSession("a");
  const mine = screen.getByRole("article", { name: "You" });
  const [first, why, second, last] = mine.querySelector("[data-quote-body] > div")!.children;
  expect(within(first as HTMLElement).getByTitle("Go to answer").textContent).toBe(
    "cart subtotal is",
  );
  expect(why?.textContent).toBe("Why?");
  expect(second?.textContent).toBe("From the plan:Map the route");
  expect(second?.querySelector("blockquote")?.textContent).toBe("Map the route");
  expect(last?.textContent).toBe("Do it first.");
});

test.each([
  ["{Enter}", "Why?", true],
  ["{Escape}", undefined, false],
])("%s leaves the label with the comment %s", async (key, kept, stays) => {
  const { user, source, ask } = await start();
  await user.type(box(), "My draft");
  await ask();
  await user.keyboard("Why?" + key);
  expect(comment()).toBeNull();
  expect(document.activeElement).toBe(box());
  expect(labels()).toEqual(stays ? [`Comment: ${kept} · cart subtotal is`] : []);
  expect(box().value).toBe("My draft");
  expect(source.send).not.toHaveBeenCalled();
});

test("Save and Cancel do what Enter and Escape do", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("Why?");
  await user.click(button("Cancel"));
  expect([comment(), labels()]).toEqual([null, []]);
  await ask();
  await user.keyboard("Why?");
  await user.click(button("Save"));
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  expect(document.activeElement).toBe(box());
});

test.each(["the keys", "the button"])("Send with %s sends the message of the box", async (by) => {
  const { user, source, ask } = await start();
  await user.type(box(), "Be brief.");
  await ask();
  await user.keyboard("Why?");
  if (by === "the keys") await user.keyboard("{Control>}{Enter}{/Control}");
  else await user.click(field().getByRole("button", { name: "Send" }));
  expect(source.send).toHaveBeenCalledOnce();
  expect(source.send.mock.calls[0]![1]).toBe("> cart subtotal is\n\nWhy?\n\nBe brief.");
  expect([comment(), labels(), box().value]).toEqual([null, [], ""]);
});

test("a box that cannot send keeps the comment and has the focus", async () => {
  const { user, source, ask } = await start();
  await ask();
  await user.keyboard("{Control>}{Enter}{/Control}");
  expect(source.send).not.toHaveBeenCalled();
  expect(labels()).toEqual(["cart subtotal is"]);
  expect(document.activeElement).toBe(box());
});

test("a press on Send of the box takes the comment along, and a press elsewhere keeps it", async () => {
  const { user, source, ask } = await start();
  await ask();
  await user.keyboard("Why?");
  await user.click(screen.getByText("free above it"));
  expect(comment()).toBeNull();
  expect(document.activeElement).not.toBe(box());
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  await ask("free above it");
  await user.keyboard("When?");
  await user.click(screen.getAllByRole("button", { name: "Send" })[0]!);
  expect(source.send.mock.calls[0]![1]).toBe(
    "> cart subtotal is\n\nWhy?\n\n> free above it\n\nWhen?",
  );
});

test("keys of an input method belong to it", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("Why?");
  for (const key of ["Enter", "Escape"])
    fireEvent.keyDown(comment()!, { key, isComposing: true, keyCode: 229 });
  expect(comment()?.value).toBe("Why?");
});

test("the same words open with their comment, which Escape leaves as it was", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("Why?{Enter}");
  await ask();
  expect(comment()?.value).toBe("Why?");
  await user.keyboard(" And since when?{Escape}");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
});

test("the pencil changes a comment, and an empty one leaves the words", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("{Enter}");
  await user.click(button("Write a comment"));
  await user.keyboard("Why?{Enter}");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  await user.click(button("Change the comment"));
  await user.keyboard(" Now?{Escape}");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  await user.click(button("Change the comment"));
  await user.clear(comment()!);
  await user.keyboard("{Enter}");
  expect(labels()).toEqual(["cart subtotal is"]);
  expect(document.activeElement).toBe(box());
});

test("a press on the label goes back to the answer", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("Why?{Enter}");
  await user.click(screen.getByTitle("Go to answer"));
  expect(document.querySelector("[data-target]")?.textContent).toContain("cart subtotal is");
});

test("another session leaves the comment in the box without moving the focus", async () => {
  const { user, ask } = await start();
  await ask();
  await user.keyboard("Why?");
  await openSession("b");
  expect([comment(), labels()]).toEqual([null, []]);
  await openSession("a");
  expect(comment()).toBeNull();
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
});

test("a message that could not go comes back with its comments", async () => {
  const { user, source, ask } = await start();
  source.send.mockResolvedValueOnce(failed("Try later", "busy"));
  await ask();
  await user.keyboard("Why?{Control>}{Enter}{/Control}");
  await screen.findByText("Try later");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  await user.click(button("Send"));
  expect(source.send).toHaveBeenCalledTimes(2);
  expect(source.send.mock.calls[1]![1]).toBe("> cart subtotal is\n\nWhy?");
});

test("a waiting message with an empty box is named by its comment and the words", async () => {
  const { user, source, ask } = await start();
  act(() => source.disconnect());
  await ask();
  await user.keyboard("Why?{Control>}{Enter}{/Control}");
  expect(await screen.findByText("Why? · cart subtotal is")).toBeTruthy();
  expect(labels()).toEqual([]);
});

test("Send waits for the last words that are spoken, also after a press elsewhere", async () => {
  let tick = () => {};
  const dictation = createMockDictationSource({
    pieces: ["Why?"],
    ticker: (run) => {
      tick = run;
      return () => {};
    },
  });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: { a: [agentItem(1, words)] },
  });
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source, dictation });
  await openSession("a");
  markWords(screen.getByText("cart subtotal is"));
  await user.click(button("Ask about this"));
  await user.click(field().getByRole("button", { name: "Dictate" }));
  await user.keyboard("A question.");
  await act(async () => tick());
  expect(comment()?.value).toBe("A question. Why?");
  await user.keyboard("{Escape}");
  expect(comment()?.value).toBe("A question.");
  expect(field().getByRole("button", { name: "Dictate" })).toBeTruthy();
  await user.click(field().getByRole("button", { name: "Dictate" }));
  await user.click(field().getByRole("button", { name: "Send" }));
  expect(send).not.toHaveBeenCalled();
  await user.click(screen.getByText("free above it"));
  await act(async () => tick());
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![1]).toBe("> cart subtotal is\n\nA question. Why?");
});

test("words that are still being written when the field closes reach the label", async () => {
  let tick = () => {};
  const dictation = createMockDictationSource({
    pieces: ["Why?"],
    ticker: (run) => {
      tick = run;
      return () => {};
    },
  });
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a")],
    timelines: { a: [agentItem(1, words)] },
  });
  const { user } = renderApp({ source, dictation });
  await openSession("a");
  markWords(screen.getByText("cart subtotal is"));
  await user.click(button("Ask about this"));
  await user.click(field().getByRole("button", { name: "Dictate" }));
  await user.click(screen.getByText("free above it"));
  await act(async () => tick());
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
});

test("a pane over the conversation closes, and the box has the focus as before", async () => {
  const { user, ask } = await start();
  act(() => setWindowSize(900));
  await user.click(button("Tools pane"));
  await ask();
  expect(comment()).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(box()));
  await user.click(button("Write a comment"));
  expect(document.activeElement).toBe(comment());
});

test("a removed label closes its field for good", async () => {
  const { source, ask } = await start();
  await ask();
  act(() => sessionDraft(source, "a").update({ excerpts: [] }));
  expect(comment()).toBeNull();
});

test("the plan beside the conversation takes a comment", async () => {
  showSummaryRows("plan");
  const { user, source } = await start({ plan: [{ text: "Map the route", state: "doing" }] });
  const card = within(screen.getByRole("complementary", { name: "Session summary" }));
  markWords(await card.findByText("Map the route"));
  await user.click(button("Ask about this"));
  expect(document.activeElement).toBe(comment());
  await user.keyboard("Do this one first.{Control>}{Enter}{/Control}");
  expect(source.send.mock.calls[0]![1]).toBe(
    "From the plan:\n\n> Map the route\n\nDo this one first.",
  );
});

test("a side chat takes comments for its own box", async () => {
  const source = createMockSource(
    { projects: [project("p1")], sessions: [session("a")] },
    { agents: [agentWith("sample-ready", allCapabilities)] },
  );
  const ask = vi.spyOn(source, "askSideChat");
  const { user } = renderApp({ source });
  await openSession("a");
  await user.keyboard("{Control>}{Shift>}s{/Shift}{/Control}");
  const side = within(await screen.findByRole("region", { name: "Side chat" }));
  const question = await side.findByRole("textbox", { name: "Ask a quick question" });
  await user.type(question, "Hello?{Enter}");
  markWords(await side.findByText(sideReply));
  await user.click(side.getByRole("button", { name: "Ask about this" }));
  expect(document.activeElement).toBe(comment());
  await user.keyboard("Why?{Enter}");
  expect(document.activeElement).toBe(question);
  expect(labels()).toEqual([`Comment: Why? · ${sideReply}`]);
  await user.click(side.getByTitle("Go to answer"));
  expect(document.querySelector("[data-target]")?.textContent).toContain(sideReply);
  await user.click(button("Change the comment"));
  await user.keyboard(" Say more.{Control>}{Enter}{/Control}");
  await waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
  expect(ask.mock.calls[1]![1]).toBe(`> ${sideReply}\n\nWhy? Say more.`);
});

test("a comment is the answer to the question of a thread", async () => {
  const { sample, mission } = friendsAsked();
  sample.timelines.colours.push(agentItem(2, words));
  const source = createMockSource(sample, { missions: [mission] });
  const answer = vi.spyOn(source, "answer");
  const send = vi.spyOn(source, "send");
  const { user } = renderApp({ source });
  act(() => showView({ kind: "session", id: "colours" }));
  markWords(await screen.findByText("cart subtotal is"));
  await user.click(button("Ask about this"));
  await user.keyboard("Purple");
  letCardsSettle();
  await screen.findByRole("button", { name: "Answer" });
  await user.click(field().getByRole("button", { name: "Send" }));
  const written = "> cart subtotal is\n\nPurple";
  await waitFor(() =>
    expect(answer).toHaveBeenCalledWith("colours", "colour", {
      kind: "question",
      answers: [{ chosen: [], written }],
    }),
  );
  expect(send).not.toHaveBeenCalled();
  await waitFor(() => expect(labels()).toEqual([]));
});

test("in the window with a file, the field opens there and closes alone", async () => {
  const { sample, mission } = friends();
  mission.library = [
    {
      path: "mine.txt",
      content: "Mine",
      thread: { id: "pairing".padEnd(22, "_"), title: "Pairing a phone" },
      session: "pairing",
    },
  ];
  sample.timelines.pairing.push(agentItem(90, words));
  localStorage.setItem(
    "whaleshark.project-panes",
    JSON.stringify({ [`local/${missionId}`]: { tab: "context", added: [], open: true } }),
  );
  const { user } = renderApp({ source: createMockSource(sample, { missions: [mission] }) });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await user.click(await screen.findByRole("button", { name: /^mine.txt, / }));
  const dialog = await screen.findByRole("dialog", { name: "mine.txt" });
  markWords(await within(dialog).findByText("cart subtotal is"));
  await user.click(within(dialog).getByRole("button", { name: "Ask about this" }));
  expect(document.activeElement).toBe(comment());
  expect(dialog.contains(comment())).toBe(true);
  await user.keyboard("Why?{Enter}");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  await user.click(within(dialog).getByRole("button", { name: "Change the comment" }));
  await user.keyboard(" Now?{Escape}");
  expect(labels()).toEqual(["Comment: Why? · cart subtotal is"]);
  expect(dialog.isConnected).toBe(true);
  expect(dialog.contains(document.activeElement)).toBe(true);
});
