import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { closeSettings } from "../shell";
import { createMockDictationSource, openSettings, renderApp, sampleDictation } from "../test/app";
import type { Microphone } from "./microphone";
import type { DictationEvent } from "./source";

const tryLine = "Click and say something to try it";

async function open(pieces: string[] = ["Check the", "connection", "."]) {
  const ticks = new Set<() => void>();
  const release = vi.fn(async () => {});
  const start = vi.fn<Microphone["start"]>(async (_device, hear) => {
    hear(new Int16Array(3200));
    return release;
  });
  const dictation = createMockDictationSource({
    pieces,
    ticker: (tick) => {
      ticks.add(tick);
      return () => ticks.delete(tick);
    },
    microphone: { start, inputs: async () => [], watchInputs: () => () => {} },
  });
  const begin = vi.spyOn(dictation, "begin");
  const cancel = vi.spyOn(dictation, "cancel");
  const { user } = renderApp({ dictation });
  act(() => openSettings("dictation"));
  await screen.findByRole("dialog", { name: "Dictation" });
  const area = within(screen.getByRole("region", { name: "Try it" }));
  return {
    user,
    dictation,
    start,
    release,
    begin,
    cancel,
    area,
    press: (name: string) => user.click(area.getByRole("button", { name })),
    tick: (times: number) =>
      act(async () => {
        for (let i = 0; i < times; i++) for (const run of ticks) run();
      }),
  };
}

test("shows what was said, as the settings turn it into text, and can be tried again", async () => {
  const { area, begin, press, release, tick } = await open();
  expect(area.getByText(tryLine)).toBeTruthy();
  await press("Try dictation");
  expect(area.getByText("Listening")).toBeTruthy();
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  expect(begin.mock.calls[0]![1]).toEqual({ engine: "local" });
  await tick(2);
  expect(area.getByText("Check the connection")).toBeTruthy();
  await press("Stop");
  expect(release).toHaveBeenCalledOnce();
  await tick(2);
  expect(area.getByText("Check the connection.")).toBeTruthy();
  await press("Try dictation");
  expect(area.getByText("Listening")).toBeTruthy();
});

test("names the model to download, and does not listen", async () => {
  const { area, dictation, press, start } = await open();
  act(() =>
    dictation.update({
      models: sampleDictation().models.map((model) => ({
        ...model,
        download: { state: "absent" as const },
      })),
    }),
  );
  await press("Try dictation");
  expect(area.getByText("Download Cohere Transcribe 2 Nano to try it.")).toBeTruthy();
  expect(area.queryByRole("alert")).toBeNull();
  expect(area.queryByText(tryLine)).toBeNull();
  expect(start).not.toHaveBeenCalled();
});

test("keeps the words heard before a failure", async () => {
  const { area, begin, dictation, press, tick } = await open(["Hello"]);
  await press("Try dictation");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  const { value } = (await begin.mock.results[0]!.value) as { value: { dictation: string } };
  await tick(1);
  const ended: DictationEvent = {
    name: "dictation.ended",
    data: { dictation: value.dictation, reason: "failed", message: "The model stopped." },
  };
  act(() => dictation.emit(ended));
  expect(area.getByText("Hello")).toBeTruthy();
  expect(area.getByRole("alert").textContent).toBe("The model stopped.");
});

test("says so when nothing was heard", async () => {
  const { area, begin, press, tick } = await open([]);
  await press("Try dictation");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  await press("Stop");
  await tick(1);
  expect(area.getByRole("alert").textContent).toBe("Nothing was heard.");
});

test("leaving the page ends it and turns the microphone off", async () => {
  const { begin, cancel, press, release } = await open();
  await press("Try dictation");
  await waitFor(() => expect(begin).toHaveBeenCalledOnce());
  await act(async () => closeSettings());
  await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  expect(release).toHaveBeenCalledOnce();
});
