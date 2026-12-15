import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMockDictationSource } from "../dictation/mock-source";
import type { Microphone } from "../dictation/microphone";
import { setSendRecordings } from "../dictation/send-recordings";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { openSession } from "../test/git";
import { project, session } from "../test/sessions";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const bar = () => screen.getByRole("region", { name: "Dictation" });
const chip = () => screen.getByRole("group", { name: /^Recording\.wav/ });
const click = async (name: string | RegExp) =>
  act(async () => {
    fireEvent.click(button(name));
  });

async function setup(model: string | null) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [session("a", { model })],
  });
  const ticks = new Set<() => void>();
  let chunk: (samples: Int16Array) => void = () => {};
  const start = vi.fn<Microphone["start"]>(async (_device, emit) => {
    chunk = emit;
    return async () => {};
  });
  const dictation = createMockDictationSource({
    pieces: ["Hello", "world"],
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const send = vi.spyOn(source, "send");
  const upload = vi.spyOn(source, "uploadRecording");
  const { user } = renderApp({ source, dictation });
  await openSession("a");
  await screen.findByRole("button", { name: /^(Record|Dictate)$/ });
  const tick = async () =>
    act(async () => {
      for (const run of ticks) run();
    });
  return {
    source,
    send,
    upload,
    start,
    user,
    tick,
    speak: (samples: Int16Array) => chunk(samples),
  };
}

async function record(speak: (samples: Int16Array) => void) {
  await click("Record");
  expect(bar().textContent).toContain("Recording to send as it is");
  await act(async () => speak(new Int16Array(16_000).fill(4000)));
  await act(async () => {
    fireEvent.click(within(bar()).getByRole("button", { name: "Stop" }));
  });
  await waitFor(() => expect(chip().getAttribute("aria-label")).toMatch(/0:01, recording, ready$/));
}

afterEach(() => {
  setSendRecordings(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("with the setting on and a model that hears, stopping attaches the recording, which goes only with Send and plays from the conversation", async () => {
  setSendRecordings(true);
  const { send, upload, start, speak } = await setup("sample-ear");
  await waitFor(() => expect(button("Record")).toBeTruthy());
  await record(speak);
  expect(start).toHaveBeenCalledOnce();
  expect(upload).toHaveBeenCalledOnce();
  expect(upload.mock.calls[0]![0]).toBe("Recording.wav");
  expect(within(chip()).getByRole("button", { name: "Play the recording, 0:01" })).toBeTruthy();
  expect(chip().querySelector("[data-levels]")).not.toBeNull();
  expect(screen.queryByRole("region", { name: "Dictation" })).toBeNull();
  expect(send).not.toHaveBeenCalled();

  fireEvent.change(field(), { target: { value: "Listen to this" } });
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });
  expect(send).toHaveBeenCalledWith("a", "Listen to this", "start", [expect.any(String)]);

  const play = vi.fn(async () => {});
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL() {} }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(play);
  const sent = await waitFor(() => {
    const articles = screen.getAllByRole("article", { name: "You" });
    return within(articles.at(-1)!).getByRole("group", { name: /^Recording\.wav, 0:01/ });
  });
  await act(async () => {
    fireEvent.click(within(sent).getByRole("button", { name: "Play the recording, 0:01" }));
  });
  expect(play).toHaveBeenCalledOnce();
  expect(within(sent).getByRole("button", { name: "Pause the recording, 0:01" })).toBeTruthy();
});

test("with the setting off, or a model that cannot hear, the microphone dictates as before", async () => {
  const off = await setup("sample-ear");
  await click("Dictate");
  expect(bar().textContent).toContain("Listening");
  expect(off.upload).not.toHaveBeenCalled();
});

test("a model that cannot hear keeps the microphone dictating with the setting on", async () => {
  setSendRecordings(true);
  await setup(null);
  await click("Dictate");
  expect(bar().textContent).toContain("Listening");
});

test("a removed recording leaves the message", async () => {
  setSendRecordings(true);
  const { speak, send } = await setup("sample-ear");
  await record(speak);
  await click("Remove Recording.wav");
  expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

test("a model changed to one that cannot hear says so, holds Send, and turns the recording into text", async () => {
  setSendRecordings(true);
  const { source, speak, send, tick } = await setup("sample-ear");
  await record(speak);
  await act(async () => {
    await source.setModel("a", null, null);
  });
  const notice = await screen.findByRole("status", {
    name: (_name, element) => !!element.textContent?.includes("cannot hear"),
  });
  expect(notice.textContent).toContain("Sample large cannot hear recordings.");
  expect(button("Dictate")).toBeTruthy();
  fireEvent.change(field(), { target: { value: "Note" } });
  await act(async () => {
    fireEvent.keyDown(field(), { key: "Enter" });
  });
  expect(send).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(within(notice).getByRole("button", { name: "Turn into text" }));
  });
  await waitFor(async () => {
    await tick();
    expect(field().value).toBe("Note Hello world");
    expect(screen.queryByRole("group", { name: /^Recording\.wav/ })).toBeNull();
  });
  expect(screen.queryByText(/cannot hear recordings/)).toBeNull();
});
