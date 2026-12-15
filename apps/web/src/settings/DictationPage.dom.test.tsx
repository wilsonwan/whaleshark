import { dictationSubscribeResultSchema, dictationChangedSchema } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { ModelDownload } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  createMockDictationSource,
  sampleDictation,
  ticksPerDownload,
  type MockDictationSource,
} from "../dictation/mock-source";
import { createDictationServerSource } from "../dictation/server-source";
import { shortcutModeKey } from "../dictation/shortcut-mode";
import type { UnavailableReason } from "../dictation/source";
import { deferred } from "../test/agents";
import { appFailures, failed, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { connectedState, fakeServer, machine } from "../test/server";

function manualTicker() {
  const ticks = new Set<() => void>();
  return {
    ticker: (tick: () => void) => {
      ticks.add(tick);
      return () => {
        ticks.delete(tick);
      };
    },
    advance: (times = 1) =>
      act(() => {
        for (let i = 0; i < times; i++) for (const tick of ticks) tick();
      }),
  };
}

async function openPage(dictation: MockDictationSource = mockDictation().dictation) {
  const rendered = renderApp({ dictation });
  act(() => openSettings("dictation"));
  const page = await screen.findByRole("dialog", { name: "Dictation" });
  return { ...rendered, page };
}

function mockDictation() {
  const clock = manualTicker();
  return { dictation: createMockDictationSource({ ticker: clock.ticker }), clock };
}

const row = (name: string) => screen.getByRole("radio", { name }).closest("tr")!;
const action = (name: string) => screen.getByRole("button", { name });
const disabled = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";
const newsRegion = () =>
  screen.getByRole("dialog", { name: "Dictation" }).querySelector('[aria-live="polite"]')!;
const news = () => newsRegion().textContent;
const pressed = (group: string) =>
  within(screen.getByRole("group", { name: group }))
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-pressed") === "true")?.textContent;

const nano = "Cohere Transcribe 2 Nano";
const cohere = "Cohere Transcribe 2";
const qwen = "Qwen3-ASR 0.6B";

describe("the model table", () => {
  test("lists the seven models in order, with what each offers, the default marked", async () => {
    const { page } = await openPage();
    const rows = within(page)
      .getAllByRole("row")
      .slice(1)
      .map((tableRow) =>
        within(tableRow)
          .getAllByRole("cell")
          .slice(0, 6)
          .map((cell) => cell.textContent),
      );
    expect(rows).toEqual([
      [`${nano}Default`, "528 MB", "Multilingual", "No", "At each pause", "Apache-2.0"],
      [cohere, "2.35 GB", "Multilingual", "No", "At each pause", "Apache-2.0"],
      ["Parakeet Unified English", "731 MB", "English", "Yes", "Yes", "NVIDIA Open Model Licence"],
      ["Parakeet TDT 0.6B v2", "730 MB", "English", "Yes", "At each pause", "CC-BY-4.0"],
      [
        "Parakeet TDT 0.6B v3 (25 languages)",
        "740 MB",
        "25 languages",
        "Yes",
        "At each pause",
        "CC-BY-4.0",
      ],
      [qwen, "850 MB", "Multilingual", "Yes", "At each pause", "Apache-2.0"],
      ["Qwen3-ASR 1.7B", "2.19 GB", "Multilingual", "Yes", "At each pause", "Apache-2.0"],
    ]);
    expect(within(row(nano)).getByText("Downloaded")).toBeTruthy();
    expect(within(row(cohere)).getByText("Not downloaded")).toBeTruthy();
    expect(screen.getByRole("radio", { name: nano }).getAttribute("aria-checked")).toBe("true");
  });

  test("the column headers explain the word list and live text", async () => {
    const { user } = await openPage();
    await user.hover(within(screen.getByRole("table")).getByText("Word list"));
    expect(
      await screen.findByText("Whether the model can be given a list of terms to spell right."),
    ).toBeTruthy();
    await user.hover(screen.getByText("Live text"));
    expect(
      await screen.findByText(
        "Live text shows words as you speak. Other models show text at each pause.",
      ),
    ).toBeTruthy();
  });

  test("choosing a model calls configure once with it, and the server's state moves the choice", async () => {
    const { dictation } = mockDictation();
    const configure = vi.spyOn(dictation, "configure");
    const { user } = await openPage(dictation);
    await user.click(screen.getByRole("radio", { name: qwen }));
    expect(configure).toHaveBeenCalledOnce();
    expect(configure).toHaveBeenCalledWith({ model: "qwen3-asr-0.6b" });
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: qwen }).getAttribute("aria-checked")).toBe("true"),
    );
  });

  test("the model can be chosen with the keyboard alone", async () => {
    const { dictation } = mockDictation();
    const configure = vi.spyOn(dictation, "configure");
    const { user } = await openPage(dictation);
    act(() => screen.getByRole("radio", { name: nano }).focus());
    await user.keyboard("{ArrowDown}");
    expect(configure).toHaveBeenCalledWith({ model: "cohere-2" });
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: cohere }).getAttribute("aria-checked")).toBe("true"),
    );
  });

  test("a download moves through its states, with its progress, and can be cancelled", async () => {
    const { dictation, clock } = mockDictation();
    const { user } = await openPage(dictation);
    const button = action(`Download ${cohere}`);
    await user.click(button);
    expect(within(row(cohere)).getByText("Downloading 0% of 2.35 GB")).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: `Download of ${cohere}` });
    expect((bar as HTMLProgressElement).value).toBe(0);
    expect((bar as HTMLProgressElement).max).toBe(100);
    clock.advance();
    expect(within(row(cohere)).getByText("Downloading 10% of 2.35 GB")).toBeTruthy();
    expect((bar as HTMLProgressElement).value).toBe(10);
    expect(button.getAttribute("aria-label")).toBe(`Cancel download of ${cohere}`);
    expect(document.activeElement).toBe(button);
    await user.click(button);
    expect(within(row(cohere)).getByText("Not downloaded")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe(`Download ${cohere}`);
    expect(document.activeElement).toBe(button);
    await user.click(button);
    clock.advance(ticksPerDownload);
    expect(within(row(cohere)).getByText("Downloaded")).toBeTruthy();
    expect(button.getAttribute("aria-label")).toBe(`Delete ${cohere}`);
  });

  test("while one model downloads, Download on the others is disabled and says which", async () => {
    const { user } = await openPage();
    await user.click(action(`Download ${cohere}`));
    const other = action(`Download ${qwen}`);
    expect(disabled(other)).toBe(true);
    expect(disabled(action(`Delete ${nano}`))).toBe(false);
    await user.hover(other);
    expect(
      await screen.findByText(`Wait for ${cohere} to finish downloading`, {
        selector: ".floating-layer",
      }),
    ).toBeTruthy();
    await user.click(other);
    expect(within(row(qwen)).getByText("Not downloaded")).toBeTruthy();
  });

  test("with every model downloaded, no Download button shows", async () => {
    const all = sampleDictation();
    const dictation = createMockDictationSource({
      ticker: manualTicker().ticker,
      initial: {
        ...all,
        models: all.models.map((model) => ({ ...model, download: { state: "ready" } })),
      },
    });
    await openPage(dictation);
    expect(screen.queryByRole("button", { name: /^Download / })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Delete / })).toHaveLength(7);
  });

  test("Delete asks first, Cancel keeps the model, and Delete removes it with focus kept on the row", async () => {
    const { user } = await openPage();
    const button = action(`Delete ${nano}`);
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: `Delete ${nano}?` });
    expect(
      within(dialog).getByText("It will be downloaded again the next time you use it."),
    ).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: `Delete ${nano}?` })).toBeNull(),
    );
    expect(within(row(nano)).getByText("Downloaded")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button));
    await user.click(button);
    const again = await screen.findByRole("dialog", { name: `Delete ${nano}?` });
    await user.click(within(again).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: `Delete ${nano}?` })).toBeNull(),
    );
    expect(within(row(nano)).getByText("Not downloaded")).toBeTruthy();
    expect(button.getAttribute("aria-label")).toBe(`Download ${nano}`);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  test("Delete is disabled while a dictation runs, and says why", async () => {
    const { dictation } = mockDictation();
    const { user } = await openPage(dictation);
    act(() => dictation.update({ dictating: true }));
    const button = action(`Delete ${nano}`);
    expect(disabled(button)).toBe(true);
    await user.hover(button);
    expect(
      await screen.findByText("Wait for the dictation to end", { selector: ".floating-layer" }),
    ).toBeTruthy();
    act(() => dictation.update({ dictating: false }));
    expect(disabled(button)).toBe(false);
  });

  test("a failed download shows its message as an error, and Try again downloads it", async () => {
    const { dictation } = mockDictation();
    const { user } = await openPage(dictation);
    const message = "The disk has 120 MB free, and the model needs 2.35 GB";
    setDownload(dictation, cohere, { state: "failed", code: "no_space", message });
    expect(within(row(cohere)).getByText(message).className).toContain("text-error");
    await user.click(action(`Try again to download ${cohere}`));
    expect(within(row(cohere)).getByText("Downloading 0% of 2.35 GB")).toBeTruthy();
  });

  test("a failed action shows its message in its row, and the next action clears it", async () => {
    const { dictation } = mockDictation();
    const { user } = await openPage(dictation);
    act(() => dictation.failNext("The server did not answer in time"));
    await user.click(action(`Download ${qwen}`));
    expect(within(row(qwen)).getByRole("alert").textContent).toBe(
      "The server did not answer in time",
    );
    expect(within(row(cohere)).getByRole("alert").textContent).toBe("");
    await user.click(screen.getByRole("button", { name: "CPU" }));
    expect(within(row(qwen)).getByRole("alert").textContent).toBe("");
  });
});

function setModelDownload(dictation: MockDictationSource, name: string, download: ModelDownload) {
  const status = dictation.state();
  if (status.status !== "available") throw new Error("Dictation is not available");
  const models = status.state.models.map((model) =>
    model.name === name ? { ...model, download } : model,
  );
  dictation.update({ models });
}

function setDownload(dictation: MockDictationSource, name: string, download: ModelDownload) {
  act(() => setModelDownload(dictation, name, download));
}

describe("announcements", () => {
  test("a download's start, end and failure are announced politely, and its progress is not", async () => {
    const { dictation, clock } = mockDictation();
    const { user } = await openPage(dictation);
    expect(news()).toBe("");
    await user.click(action(`Download ${cohere}`));
    await waitFor(() => expect(news()).toBe(`Downloading ${cohere}`));
    const region = newsRegion();
    const changes = vi.fn();
    const observer = new MutationObserver(changes);
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    clock.advance(3);
    await act(() => Promise.resolve());
    observer.disconnect();
    expect(changes).not.toHaveBeenCalled();
    clock.advance(ticksPerDownload);
    await waitFor(() => expect(news()).toBe(`${cohere} is downloaded`));
    await user.click(action(`Download ${qwen}`));
    await waitFor(() => expect(news()).toBe(`Downloading ${qwen}`));
    setDownload(dictation, qwen, { state: "failed", code: "no_space", message: "No space" });
    await waitFor(() => expect(news()).toBe(`The download of ${qwen} failed: No space`));
  });

  test("a download started again after a cancel is announced again", async () => {
    const { user } = await openPage();
    const button = action(`Download ${cohere}`);
    await user.click(button);
    await waitFor(() => expect(news()).toBe(`Downloading ${cohere}`));
    await user.click(button);
    expect(within(row(cohere)).getByText("Not downloaded")).toBeTruthy();
    const changed = watchNews();
    await user.click(button);
    await waitFor(() => expect(changed()).toBe(true));
    expect(news()).toBe(`Downloading ${cohere}`);
  });

  test("the same failure twice is announced twice, even when the retry's start and failure come together", async () => {
    const { dictation } = mockDictation();
    await openPage(dictation);
    const failure = { state: "failed", code: "no_space", message: "No space" } as const;
    setDownload(dictation, cohere, failure);
    await waitFor(() => expect(news()).toBe(`The download of ${cohere} failed: No space`));
    const changed = watchNews();
    act(() => {
      setModelDownload(dictation, cohere, { state: "downloading", received: 0, total: 10 });
      setModelDownload(dictation, cohere, failure);
    });
    await waitFor(() => expect(changed()).toBe(true));
    expect(news()).toBe(`The download of ${cohere} failed: No space`);
  });
});

function watchNews() {
  let changed = false;
  new MutationObserver(() => {
    changed = true;
  }).observe(newsRegion(), { childList: true, characterData: true, subtree: true });
  return () => changed;
}

describe("the compute device", () => {
  test("choosing a device calls configure once with it", async () => {
    const { dictation } = mockDictation();
    const configure = vi.spyOn(dictation, "configure");
    const { user } = await openPage(dictation);
    expect(pressed("Compute device")).toBe("Auto");
    await user.click(screen.getByRole("button", { name: "GPU" }));
    expect(configure).toHaveBeenCalledOnce();
    expect(configure).toHaveBeenCalledWith({ device: "gpu" });
    await waitFor(() => expect(pressed("Compute device")).toBe("GPU"));
  });

  test("shows a line for each state of the engine and the GPU", async () => {
    const { dictation } = mockDictation();
    await openPage(dictation);
    const line = (text: string) => screen.getByText(text);
    expect(line("Starts when you dictate.")).toBeTruthy();
    act(() => dictation.update({ engine: { state: "loading" }, using: "gpu" }));
    expect(line("Using the GPU")).toBeTruthy();
    act(() => dictation.update({ engine: { state: "ready" }, using: "cpu" }));
    expect(line("Using the CPU")).toBeTruthy();
    act(() => dictation.update({ gpu: { state: "none" } }));
    expect(line("No GPU found. The CPU is used.")).toBeTruthy();
    act(() => dictation.update({ engine: { state: "failed", message: "The engine exited" } }));
    const failure = line("The engine exited");
    expect(failure.getAttribute("role")).toBe("alert");
    expect(failure.className).toContain("text-error");
    expect(screen.queryByRole("button", { name: "Try the GPU again" })).toBeNull();
  });

  test("a failed GPU says so, and Try the GPU again calls resetGpu", async () => {
    const { dictation } = mockDictation();
    const resetGpu = vi.spyOn(dictation, "resetGpu");
    const { user } = await openPage(dictation);
    act(() => dictation.update({ gpu: { state: "failed", message: "Vulkan lost the device" } }));
    expect(
      screen.getByText("The GPU failed and the CPU is used instead: Vulkan lost the device"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try the GPU again" }));
    expect(resetGpu).toHaveBeenCalledOnce();
    expect(screen.getByText("Starts when you dictate.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try the GPU again" })).toBeNull();
  });
});

describe("the shortcut mode", () => {
  test("shows the keys and a line for the mode, and keeps the mode after the page opens again", async () => {
    const { user } = await openPage();
    expect(screen.getByText("Ctrl+Shift+D").closest("kbd")).toBeTruthy();
    expect(pressed("Shortcut mode")).toBe("Auto");
    expect(
      screen.getByText("Tap to start and tap again to stop. Hold to talk, and let go to stop."),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Toggle" }));
    expect(screen.getByText("Press to start and press again to stop.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Hold" }));
    expect(screen.getByText("Hold to talk, and let go to stop.")).toBeTruthy();
    expect(localStorage.getItem(shortcutModeKey)).toBe("hold");
    act(() => closeSettings());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    act(() => openSettings("dictation"));
    await screen.findByRole("dialog", { name: "Dictation" });
    expect(pressed("Shortcut mode")).toBe("Hold");
  });

  test("falls back to Auto when storage holds something else", async () => {
    localStorage.setItem(shortcutModeKey, "push-to-talk");
    await openPage();
    expect(pressed("Shortcut mode")).toBe("Auto");
  });

  test("falls back to Auto when storage throws", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("Storage is blocked");
    });
    try {
      await openPage();
      expect(pressed("Shortcut mode")).toBe("Auto");
    } finally {
      getItem.mockRestore();
    }
  });
});

describe("on the server", () => {
  test("an action holds its button until the server answers, and a timeout ends it with a message", async () => {
    const fake = fakeServer(connectedState(1, "0.0.0", ["dictation"]));
    const dictation = createDictationServerSource(fake.server);
    const { user } = renderApp({ dictation });
    await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
    const state = sampleDictation();
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state });
    act(() => openSettings("dictation"));
    const button = await screen.findByRole("button", { name: `Download ${cohere}` });
    await user.click(button);
    expect(disabled(button)).toBe(true);
    await user.click(button);
    expect(fake.waiting().filter((method) => method === "dictation.download")).toHaveLength(1);
    fake.replyTo("dictation.download", { outcome: "failure", reason: "timeout" });
    await waitFor(() =>
      expect(within(row(cohere)).getByRole("alert").textContent).toBe(appFailures.timeout),
    );
    expect(disabled(button)).toBe(false);
    expect(document.activeElement).toBe(button);
    dictation.close();
  });

  test("each action holds its own button: another action ending does not free it", async () => {
    const fake = fakeServer(connectedState(1, "0.0.0", ["dictation"]));
    const dictation = createDictationServerSource(fake.server);
    const { user } = renderApp({ dictation });
    await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
    const state = sampleDictation();
    fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: state });
    act(() => openSettings("dictation"));
    const button = await screen.findByRole("button", { name: `Download ${cohere}` });
    await user.click(button);
    await user.click(screen.getByRole("radio", { name: qwen }));
    fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
    await waitFor(() => expect(fake.waiting()).not.toContain("dictation.configure"));
    await act(() => Promise.resolve());
    expect(disabled(button)).toBe(true);
    await user.click(button);
    expect(fake.waiting().filter((method) => method === "dictation.download")).toHaveLength(1);
    fake.replyTo("dictation.download", { outcome: "result", connection: 1, result: {} });
    await waitFor(() => expect(disabled(button)).toBe(false));
    dictation.close();
  });
});

describe("the heading", () => {
  const lines: Record<UnavailableReason, string> = {
    "not-connected": "Not connected",
    "no-dictation": "This server has no dictation. Update it to use dictation.",
    subscribing: "Reading dictation…",
    unreadable: "Dictation could not be read. The app asks again shortly.",
  };

  test.each(Object.entries(lines))(
    "unavailable because %s shows its line and no controls",
    async (reason, line) => {
      const { dictation } = mockDictation();
      dictation.setUnavailable(reason as UnavailableReason);
      const { page } = await openPage(dictation);
      expect(within(page).getByRole("status").textContent).toBe(line);
      expect(within(page).queryByRole("radiogroup")).toBeNull();
      expect(
        within(page)
          .getAllByRole("region")
          .map((region) => region.textContent),
      ).toEqual([expect.stringMatching(/^Options/)]);
      expect(within(page).queryByRole("button", { name: /Download|Delete/ })).toBeNull();
    },
  );

  test("sample data is labelled as such", async () => {
    await openPage();
    expect(
      screen.getByText("This page shows sample data. It is not connected to a server."),
    ).toBeTruthy();
  });

  test("the page names its connection once, in the heading of how it turns speech into text", async () => {
    const { page } = await openPage();
    const titles = within(page)
      .getAllByRole("heading", { level: 3 })
      .map((title) => title.textContent);
    expect(titles).toEqual(["On this server, use", "Models", "Options"]);
    expect(within(page).queryByText(/Applies to/)).toBeNull();
    expect(within(page).getByText("Sound goes to this server and no further.")).toBeTruthy();
  });

  test("a server without dictation shows the update line", async () => {
    const fake = fakeServer(connectedState(1));
    const source = createServerSource(fake.server);
    const dictation = createDictationServerSource(fake.server);
    renderApp({ source, dictation });
    await waitFor(() => expect(fake.waiting()).toContain("directory.subscribe"));
    fake.subscribed(1, { epoch: "e1", seq: 1, reset: true, entities: [machine("forge", 1)] });
    act(() => openSettings("dictation"));
    const page = await screen.findByRole("dialog", { name: "Dictation" });
    await waitFor(() =>
      expect(within(page).getByRole("status").textContent).toBe(lines["no-dictation"]),
    );
    expect(within(page).queryByText(/sample data/)).toBeNull();
    expect(within(page).queryByRole("radiogroup")).toBeNull();
    expect(fake.waiting()).not.toContain("dictation.subscribe");
    dictation.close();
    source.close();
  });
});

test("Send recordings as they are is off at first, says which models it is for, and is kept by this app", async () => {
  const source = createMockDictationSource({ ticker: () => () => {} });
  const { user } = await openPage(source);
  const toggle = () => screen.getByRole("switch", { name: "Send recordings as they are" });
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(screen.getByText("For models that can hear. Others still get text.")).toBeTruthy();
  await user.click(toggle());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(localStorage.getItem("whaleshark.sendRecordings")).toBe("on");
  await user.click(toggle());
  expect(localStorage.getItem("whaleshark.sendRecordings")).toBe("off");
});

describe("Clean-up by model", () => {
  const toggle = () => screen.getByRole("switch", { name: "Clean-up by model" });
  test.each([true, false])(
    "sends just the setting in both directions, cloud present=%s",
    async (cloud) => {
      const initial = sampleDictation();
      if (!cloud) delete initial.cloud;
      const source = createMockDictationSource({ initial, ticker: () => () => {} });
      if (cloud) {
        await source.configure({ provider: "openai" });
        await source.consent({ provider: "openai", given: true });
      }
      const before = source.state();
      const configure = vi.spyOn(source, "configure");
      const { user } = await openPage(source);
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      toggle().focus();
      await user.keyboard(" ");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.click(toggle());
      expect(configure.mock.calls).toEqual([[{ cleanUp: true }], [{ cleanUp: false }]]);
      expect(source.state()).toEqual(before);
    },
  );
  test("explains a missing setting and follows state until a failed write settles", async () => {
    const initial = sampleDictation();
    delete initial.cleanUp;
    const source = createMockDictationSource({ initial, ticker: () => () => {} });
    const pending = deferred<Outcome<void>>();
    const configure = vi.spyOn(source, "configure").mockReturnValueOnce(pending.promise);
    const { user } = await openPage(source);
    expect(screen.getByText(/Update the server to use clean-up/)).toBeTruthy();
    await user.click(toggle());
    expect(configure).not.toHaveBeenCalled();
    act(() => source.update({ cleanUp: false }));
    await user.click(toggle());
    await user.click(toggle());
    expect(configure).toHaveBeenCalledExactlyOnceWith({ cleanUp: true });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => pending.resolve(failed("Declined.")));
    expect(screen.getByText("Declined.")).toBeTruthy();
    expect(toggle().getAttribute("aria-checked")).toBe("false");
  });
});

test.each(["reply", "event"])(
  "a validated %s without clean-up disables the switch and explains the update",
  async (kind) => {
    const fake = fakeServer(connectedState(1, "0.0.0", ["dictation"]));
    const dictation = createDictationServerSource(fake.server);
    renderApp({ dictation });
    act(() => openSettings("dictation"));
    await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
    const old = sampleDictation();
    delete old.cleanUp;
    await act(async () =>
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection: 1,
        result: dictationSubscribeResultSchema.parse(kind === "reply" ? old : sampleDictation()),
      }),
    );
    const toggle = () => screen.getByRole("switch", { name: "Clean-up by model" });
    if (kind === "event") {
      expect(disabled(toggle())).toBe(false);
      act(() =>
        fake.emit({
          kind: "event",
          connection: 1,
          name: "dictation.changed",
          data: dictationChangedSchema.parse(old),
        }),
      );
    }
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(disabled(toggle())).toBe(true);
    expect(screen.getByText(/Update the server to use clean-up/)).toBeTruthy();
    dictation.close();
  },
);
