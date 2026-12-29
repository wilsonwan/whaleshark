import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { Session } from "../sessions";
import { renderApp, showView } from "../test/app";
import { largeProject, missionId } from "../test/missions";
import { createMockSource, type ItemDraft, useFakeClock } from "../test/sessions";
import { ReplyText } from "../pictures/ReplyText";
import { TimelineEntry } from "../timeline/Items";
import { ThreadSign } from "./ThreadSign";

vi.mock("../pictures/ReplyText", { spy: true });
vi.mock("./ThreadSign", { spy: true });
vi.mock("../timeline/Items", async (original) => {
  const all = await original<typeof import("../timeline/Items")>();
  const { type } = all.TimelineEntry as unknown as { type: typeof all.TimelineEntry };
  return { ...all, TimelineEntry: { ...all.TimelineEntry, type: vi.fn(type as never) } };
});

const idOf = (name: string) => name.padEnd(22, "_");

test("one thread of 200 that changes draws its own lines again, and no message", async () => {
  useFakeClock();
  const { sample, mission } = largeProject({ working: 26, otherSessions: 0 });
  const mention = (name: string) => ({ id: idOf(name), session: name, title: name });
  const chat = sample.timelines.chat.toSpliced(-3, 0, {
    id: "lines",
    kind: "threads",
    act: "started",
    threads: ["working1", "working2", "working3"].map(mention),
    time: Date.now(),
  } as ItemDraft);
  const source = createMockSource({ ...sample, timelines: { chat } }, { missions: [mission] });
  renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  const conversation = await screen.findByRole("region", { name: "Conversation" });
  const line = (name: string) =>
    within(conversation).getByRole("button", { name: new RegExp(`^Started the thread ${name},`) });
  await waitFor(() => expect(line("Bed 1, working")).toBeTruthy());
  const entry = vi.mocked((TimelineEntry as unknown as { type: () => void }).type);
  expect(entry).toHaveBeenCalled();
  expect(vi.mocked(ReplyText)).toHaveBeenCalled();
  const drawn = (change: () => void) => {
    const signs = vi.mocked(ThreadSign);
    for (const spy of [signs, vi.mocked(ReplyText), entry]) spy.mockClear();
    act(change);
    return { signs: signs.mock.calls.length, messages: entry.mock.calls.length };
  };
  const put = (id: string, fields: object) => () => {
    const row = source.getState()!.sessions.find((one) => one.id === id)!;
    source.put({ sessions: [{ ...row, ...fields } as Session] });
  };
  const inListAndChat = 2;
  expect(drawn(put("working1", { line: { kind: "step", text: "Reads" } }))).toEqual({
    signs: inListAndChat,
    messages: 0,
  });
  expect(drawn(put("working2", { state: "done" }))).toEqual({
    signs: inListAndChat,
    messages: 0,
  });
  expect(line("Bed 2, working").getAttribute("aria-label")).toMatch(/, Idle$/);
  expect(drawn(put("done9", { title: "Another name" })).messages).toBe(0);

  act(() => line("Bed 1, working").click());
  const other = drawn(() => line("Bed 3, working").click());
  expect(other.messages).toBe(0);
  expect(vi.mocked(ReplyText)).not.toHaveBeenCalled();
});

test("a sentence that arrives does not draw the older messages again", async () => {
  useFakeClock();
  const { sample, mission } = largeProject({ working: 26, otherSessions: 0 });
  const source = createMockSource(sample, { missions: [mission] });
  renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByRole("region", { name: "Conversation" });
  const write = (text: string) =>
    act(
      () =>
        void source.write("chat", {
          id: "live",
          kind: "agent",
          author: "Sample agent",
          model: null,
          text,
          streaming: true,
          time: Date.now(),
        }),
    );
  write("Half");
  await screen.findByText("Half");
  vi.mocked(ReplyText).mockClear();
  write("Half a sentence");
  await waitFor(() =>
    expect(document.querySelector('[data-item="live"] [data-body]')?.textContent).toBe(
      "Half a sentence",
    ),
  );
  const texts = vi.mocked(ReplyText).mock.calls.map(([{ text }]) => text);
  expect([...new Set(texts)]).toEqual(["Half a sentence"]);
});

test("a row under the pointer, a tick and a menu draw that row of 200, and no message", async () => {
  useFakeClock();
  const { sample, mission } = largeProject({ working: 26, otherSessions: 0 });
  const chat = sample.timelines.chat.toSpliced(-3, 0, {
    id: "list",
    kind: "agent",
    author: "Sample agent",
    model: null,
    text: `- [Bed 1](thread:${idOf("checking1")}) has light\n- [Bed 2](thread:${idOf("checking2")}) has water`,
    streaming: false,
    time: Date.now(),
  } as ItemDraft);
  const source = createMockSource({ ...sample, timelines: { chat } }, { missions: [mission] });
  renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByText(/has water/);
  const row = (name: string) =>
    document.querySelector<HTMLElement>(`[data-thread-row="${idOf(name)}"]`)!;
  await waitFor(() => expect(row("working1")).toBeTruthy());
  const signs = vi.mocked(ThreadSign);
  const entry = vi.mocked((TimelineEntry as unknown as { type: () => void }).type);
  const drawn = (change: () => void) => {
    for (const spy of [signs, vi.mocked(ReplyText), entry]) spy.mockClear();
    act(change);
    expect(entry).not.toHaveBeenCalled();
    expect(vi.mocked(ReplyText)).not.toHaveBeenCalled();
    return signs.mock.calls.length;
  };
  const control = (name: string, kind: string) =>
    row(name).querySelector<HTMLElement>(`[data-control="${kind}"]`)!;
  expect(drawn(() => void fireEvent.pointerEnter(row("checking1")))).toBe(1);
  drawn(() => control("checking1", "tick").click());
  expect(drawn(() => void fireEvent.pointerEnter(row("checking2")))).toBe(1);
  expect(drawn(() => control("checking2", "tick").click())).toBe(1);
  expect(drawn(() => control("checking2", "menu").click())).toBe(1);
  drawn(() => {
    void source.missions!.call("missions.changeThread", {
      id: missionId,
      thread: idOf("checking1"),
      resolved: true,
    });
  });
  await waitFor(() =>
    expect(screen.getByText(/has light/).classList.contains("line-through")).toBe(true),
  );
  expect(entry).not.toHaveBeenCalled();
  expect(vi.mocked(ReplyText)).not.toHaveBeenCalled();
});
