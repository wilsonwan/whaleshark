import { ownKept } from "../saved-settings";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { type CloudProvider, type WordListTerm } from "@whaleshark/protocol";
import { act, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import {
  createMockDictationSource,
  ticksPerDownload,
  type MockDictationSource,
} from "../dictation/mock-source";
import type { DictationSource, MachineDictation, UnavailableReason } from "../dictation/source";
import { createWorkspace } from "../machines/workspace";
import { deferred, done } from "../test/agents";
import { failed, type Outcome } from "../sessions";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { hoverForTooltip } from "../test/tooltip";
import { machinesConnected } from "../test/connections";
import { createMockSource } from "../sessions/mock";
import { project } from "../test/sessions";

beforeEach(useFastClock);

describe("Dictation page", () => {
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
    const page = await screen.findByRole("group", { name: "Dictation" });
    return { ...rendered, page };
  }

  function mockDictation() {
    const clock = manualTicker();
    return { dictation: createMockDictationSource({ ticker: clock.ticker }), clock };
  }

  const row = (name: string) => screen.getByRole("group", { name });
  const action = (name: string) => screen.getByRole("button", { name });
  const disabled = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";
  const newsRegion = () =>
    screen.getByRole("group", { name: "Dictation" }).querySelector('[aria-live="polite"]')!;
  const news = () => newsRegion().textContent;
  const pressed = (group: string) =>
    within(screen.getByRole("group", { name: group }))
      .getAllByRole("button")
      .find((button) => button.getAttribute("aria-pressed") === "true")?.textContent;
  const tooltip = (text: string) => screen.findByText(text, { selector: ".floating-layer" });

  function watchNews() {
    let changed = false;
    new MutationObserver(() => {
      changed = true;
    }).observe(newsRegion(), { childList: true, characterData: true, subtree: true });
    return () => changed;
  }

  const nano = "Cohere Transcribe 2 Nano";
  const cohere = "Cohere Transcribe 2";
  const qwen = "Qwen3-ASR 0.6B";

  describe("the model table", () => {
    const listed = (page: HTMLElement) =>
      within(within(page).getByRole("radiogroup", { name: "Model" }))
        .getAllByRole("group")
        .map((group) => group.textContent);
    const names = (page: HTMLElement) =>
      within(within(page).getByRole("radiogroup", { name: "Model" }))
        .getAllByRole("radio")
        .map(
          (radio) => document.getElementById(radio.getAttribute("aria-labelledby")!)!.textContent,
        );

    test("says what each model is good at, and chooses one by keyboard or click", async () => {
      const { dictation } = mockDictation();
      const configure = vi.spyOn(dictation, "configure");
      const { page, user } = await openPage(dictation);
      expect(
        within(page)
          .getAllByRole("heading", { level: 3 })
          .map((title) => title.textContent),
      ).toEqual(["Models", "Options", "Advanced"]);
      expect(within(page).queryByRole("combobox", { name: "Computer" })).toBeNull();
      expect(within(page).getByText("Sound goes to this server and no further.")).toBeTruthy();
      expect(
        screen.getByText("This page shows sample data. It is not connected to a server."),
      ).toBeTruthy();
      expect(names(page)).toEqual([
        nano,
        "Parakeet Unified English",
        "Parakeet TDT 0.6B v2",
        cohere,
        "Parakeet TDT 0.6B v3 (25 languages)",
        "Qwen3-ASR 1.7B",
        qwen,
      ]);
      const texts = listed(page);
      expect(texts[0]).toContain(
        `${nano}Fastest14 languages · 528 MB · DownloadedAccuracy: 96.0% of wordsSpeed: 30 s in 1.0 s`,
      );
      expect(texts[1]).toContain(
        "Best for EnglishEnglish · 731 MB · DownloadedAccuracy: 96.0% of wordsSpeed: 30 s in 1.2 s",
      );
      expect(texts[5]).toContain(
        "Most accurate30 languages · 2.19 GBAccuracy: 96.8% of wordsSpeed: 30 s in 7.4 s",
      );
      const filled = (name: string) => row(name).querySelectorAll('[data-step="on"]').length;
      expect([filled(nano), filled("Qwen3-ASR 1.7B")]).toEqual([4 + 5, 5 + 2]);
      expect(screen.getByRole("radio", { name: nano }).getAttribute("aria-checked")).toBe("true");
      act(() => screen.getByRole("radio", { name: nano }).focus());
      await user.keyboard("{ArrowDown}");
      await waitFor(() =>
        expect(
          screen
            .getByRole("radio", { name: "Parakeet Unified English" })
            .getAttribute("aria-checked"),
        ).toBe("true"),
      );
      await user.click(screen.getByRole("radio", { name: qwen }));
      await waitFor(() =>
        expect(screen.getByRole("radio", { name: qwen }).getAttribute("aria-checked")).toBe("true"),
      );
      expect(configure.mock.calls).toEqual([
        [{ model: "parakeet-unified-en" }],
        [{ model: "qwen3-asr-0.6b" }],
      ]);
    });

    test("sorts by accuracy and by the speed that counts on this computer, and says whose numbers they are", async () => {
      const { dictation } = mockDictation();
      const { page, user } = await openPage(dictation);
      await user.click(action("Accuracy"));
      expect(names(page).slice(0, 2)).toEqual(["Qwen3-ASR 1.7B", cohere]);
      await user.click(action("Speed"));
      expect(names(page).slice(0, 2)).toEqual([nano, "Parakeet TDT 0.6B v2"]);
      expect(names(page).at(-1)).toBe("Qwen3-ASR 1.7B");
      const source = within(page).getByText(/^Measured by/);
      expect(source.textContent).toContain("the GPU of a laptop (Ryzen 4750U)");
      expect(source.textContent).toContain("Your computer may be faster or slower.");
      expect(within(source).getByRole("link").getAttribute("href")).toBe(
        "https://huggingface.co/handy-computer",
      );
      act(() => dictation.update({ gpu: { state: "none" } }));
      expect(source.textContent).toContain("the CPU of a laptop");
      expect(row(nano).textContent).toContain("30 s in 1.6 s");
      act(() => dictation.update({ gpu: { state: "available" }, device: "cpu" }));
      expect(row(nano).textContent).toContain("30 s in 1.6 s");
    });

    test("keeps the word list, live text and licence one press away", async () => {
      const { user } = await openPage();
      const more = action("More about Parakeet Unified English");
      const licence = screen.getByText("NVIDIA Open Model Licence");
      expect(licence.closest("[hidden]")).toBeTruthy();
      await user.click(more);
      expect(more.getAttribute("aria-expanded")).toBe("true");
      const details = licence.closest("dl")!;
      expect(details.hidden).toBe(false);
      expect(details.textContent).toContain("Word listSpells the words of your list right");
      expect(details.textContent).toContain("Live textShows words as you speak");
    });

    test("an older server without measures lists its models as before", async () => {
      const { dictation } = mockDictation();
      const status = dictation.state();
      if (status.status !== "available") throw new Error("expected dictation");
      dictation.update({
        models: status.state.models.map(({ measured: _, ...model }) => model),
      });
      const { page } = await openPage(dictation);
      expect(names(page)[1]).toBe(cohere);
      expect(screen.queryByRole("button", { name: "Suggested" })).toBeNull();
      expect(screen.queryByText(/^Measured by/)).toBeNull();
      expect(listed(page).join()).not.toMatch(/Accuracy|Fastest/);
    });

    test("a download shows its progress, holds the other downloads, is announced without its progress, and can be cancelled and started again", async () => {
      const { dictation, clock } = mockDictation();
      const { user } = await openPage(dictation);
      expect(news()).toBe("");
      const button = action(`Download ${cohere}`);
      await user.click(button);
      expect(within(row(cohere)).getByText("Downloading 0% of 2.35 GB")).toBeTruthy();
      await waitFor(() => expect(news()).toBe(`Downloading ${cohere}`));
      const bar = screen.getByRole("progressbar", { name: `Download of ${cohere}` });
      expect(bar.getAttribute("aria-valuenow")).toBe("0");
      expect(bar.getAttribute("aria-valuemax")).toBe("100");
      const other = action(`Download ${qwen}`);
      expect(disabled(other)).toBe(true);
      expect(disabled(action(`Delete ${nano}`))).toBe(false);
      await hoverForTooltip(other);
      expect(await tooltip(`Wait for ${cohere} to finish downloading`)).toBeTruthy();
      await user.click(other);
      expect(within(row(qwen)).getByRole("button", { name: `Download ${qwen}` })).toBeTruthy();
      const progress = watchNews();
      clock.advance(3);
      await act(() => Promise.resolve());
      expect(progress()).toBe(false);
      expect(within(row(cohere)).getByText("Downloading 30% of 2.35 GB")).toBeTruthy();
      expect(bar.getAttribute("aria-valuenow")).toBe("30");
      expect(button.getAttribute("aria-label")).toBe(`Cancel download of ${cohere}`);
      expect(document.activeElement).toBe(button);
      await user.click(button);
      expect(within(row(cohere)).getByRole("button", { name: `Download ${cohere}` })).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(button.getAttribute("aria-label")).toBe(`Download ${cohere}`);
      expect(document.activeElement).toBe(button);
      const restarted = watchNews();
      await user.click(button);
      await waitFor(() => expect(restarted()).toBe(true));
      expect(news()).toBe(`Downloading ${cohere}`);
      clock.advance(ticksPerDownload);
      expect(within(row(cohere)).getByText(/· Downloaded$/)).toBeTruthy();
      expect(button.getAttribute("aria-label")).toBe(`Delete ${cohere}`);
      await waitFor(() => expect(news()).toBe(`${cohere} is downloaded`));
    });

    test("Delete waits for a dictation to end, asks first, and keeps the focus on the row", async () => {
      const { dictation } = mockDictation();
      const { user } = await openPage(dictation);
      const button = action(`Delete ${nano}`);
      act(() => dictation.update({ dictating: true }));
      expect(disabled(button)).toBe(true);
      await hoverForTooltip(button);
      expect(await tooltip("Wait for the dictation to end")).toBeTruthy();
      act(() => dictation.update({ dictating: false }));
      expect(disabled(button)).toBe(false);
      await user.click(button);
      const dialog = await screen.findByRole("dialog", { name: `Delete ${nano}?` });
      expect(
        within(dialog).getByText("It will be downloaded again the next time you use it."),
      ).toBeTruthy();
      await user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: `Delete ${nano}?` })).toBeNull(),
      );
      expect(screen.getByRole("group", { name: "Dictation" })).toBeTruthy();
      expect(within(row(nano)).getByText(/· Downloaded$/)).toBeTruthy();
      await waitFor(() => expect(document.activeElement).toBe(button));
      await user.click(button);
      const again = await screen.findByRole("dialog", { name: `Delete ${nano}?` });
      await user.click(within(again).getByRole("button", { name: "Delete" }));
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: `Delete ${nano}?` })).toBeNull(),
      );
      expect(within(row(nano)).queryByText(/Downloaded/)).toBeNull();
      expect(within(row(nano)).getByRole("button", { name: `Download ${nano}` })).toBeTruthy();
      expect(button.getAttribute("aria-label")).toBe(`Download ${nano}`);
      await waitFor(() => expect(document.activeElement).toBe(button));
    });
  });

  test("advanced recognition follows the confirmed state and reports a rejected update beside its switch", async () => {
    const { dictation } = mockDictation();
    const configure = vi.spyOn(dictation, "configure");
    const { user } = await openPage(dictation);
    const language = screen.getByRole("combobox", { name: "Spoken language" });
    expect(language.textContent).toBe("Automatic");
    const advanced = screen.getByText("More recognition options");
    expect(advanced.closest("details")?.open).toBe(false);
    await user.click(language);
    await user.click(await screen.findByRole("option", { name: "French" }));
    expect(configure).toHaveBeenCalledWith({ language: "fr" });
    await user.click(advanced);
    const toggle = (name: string) => screen.getByRole("switch", { name });
    expect(toggle("Translate speech into English").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("This model cannot translate speech into English.")).toBeTruthy();
    expect(screen.getByText("This model does not show words while you speak.")).toBeTruthy();
    expect(toggle("Filter silence").getAttribute("aria-checked")).toBe("true");
    expect(toggle("Remove hesitation words").getAttribute("aria-checked")).toBe("true");
    expect(
      screen.getByText("Removes “um” and “uh” when the speech is clearly English."),
    ).toBeTruthy();
    dictation.failNext("Cannot save this setting.");
    await user.click(toggle("Filter silence"));
    expect(await screen.findByText("Cannot save this setting.")).toBeTruthy();
    expect(toggle("Filter silence").getAttribute("aria-checked")).toBe("true");
    const delay = screen.getByRole("combobox", { name: "Free model memory after" });
    expect(delay.textContent).toBe("15 minutes");
    await user.click(delay);
    await user.click(await screen.findByRole("option", { name: "Never" }));
    expect(configure).toHaveBeenCalledWith({ unloadAfterMinutes: null });
    act(() =>
      dictation.update({
        model: "parakeet-unified-en",
        language: null,
        filterSilence: false,
        engine: { state: "ready" },
        dictating: true,
      }),
    );
    expect(language.textContent).toBe("English");
    expect(screen.getByText("This model recognises only English.")).toBeTruthy();
    expect(toggle("Show words while speaking").getAttribute("aria-checked")).toBe("true");
    expect(toggle("Filter silence").getAttribute("aria-checked")).toBe("false");
    const unload = vi.spyOn(dictation, "unload");
    await user.click(action("Unload now"));
    expect(unload).not.toHaveBeenCalled();
    act(() => dictation.update({ dictating: false, engineBusy: true }));
    await user.click(action("Unload now"));
    expect(unload).not.toHaveBeenCalled();
    act(() => dictation.update({ engineBusy: false, engine: { state: "loading" } }));
    expect(screen.getByText("Loading the model.")).toBeTruthy();
    await user.click(action("Unload now"));
    expect(unload).not.toHaveBeenCalled();
    act(() => dictation.update({ engine: { state: "ready" } }));
    await user.click(action("Unload now"));
    expect(unload).toHaveBeenCalledOnce();
    expect(await screen.findByText("No model loaded.")).toBeTruthy();
  });
  test("a multilingual model can translate directly, and automatic sends an explicit null", async () => {
    const { dictation } = mockDictation();
    const status = dictation.state();
    if (status.status !== "available") throw new Error("Expected a model");
    const model = {
      ...status.state.models[0]!,
      languageCodes: ["en", "fr"],
      canTranslateToEnglish: true,
    };
    dictation.update({ models: [model], language: "fr" });
    const configure = vi.spyOn(dictation, "configure");
    const { user } = await openPage(dictation);
    await user.click(screen.getByRole("combobox", { name: "Spoken language" }));
    await user.click(await screen.findByRole("option", { name: "Automatic" }));
    await user.click(screen.getByText("More recognition options"));
    await user.click(screen.getByRole("switch", { name: "Translate speech into English" }));
    expect(configure.mock.calls).toEqual([[{ language: null }], [{ translateToEnglish: true }]]);
  });
  test("an older server shows upgrade advice and receives no new settings", async () => {
    const source = createMockDictationSource({ ticker: manualTicker().ticker, options: false });
    const configure = vi.spyOn(source, "configure");
    const { user } = await openPage(source);
    await user.click(screen.getByText("More recognition options"));
    expect(screen.getAllByText(/Update the server on this computer/).length).toBeGreaterThan(1);
    await user.click(screen.getByRole("switch", { name: "Filter silence" }));
    expect(configure).not.toHaveBeenCalled();
  });
  describe("the compute device", () => {
    test("shows a line for each state of the engine and the GPU, Try the GPU again calls resetGpu, and choosing a device calls configure once", async () => {
      const { dictation } = mockDictation();
      const resetGpu = vi.spyOn(dictation, "resetGpu");
      const configure = vi.spyOn(dictation, "configure");
      const { user } = await openPage(dictation);
      await user.click(screen.getByText("More recognition options"));
      const line = (text: string) => screen.getByText(text);
      expect(line("Starts when you dictate.")).toBeTruthy();
      act(() => dictation.update({ engine: { state: "loading" }, using: "gpu" }));
      expect(line("Using the GPU")).toBeTruthy();
      act(() => dictation.update({ engine: { state: "ready" }, using: "cpu" }));
      expect(line("Using the CPU")).toBeTruthy();
      act(() => dictation.update({ gpu: { state: "none" } }));
      expect(line("No GPU found. The CPU is used.")).toBeTruthy();
      act(() => dictation.update({ engine: { state: "failed", message: "The engine exited" } }));
      expect(line("The engine exited").getAttribute("role")).toBe("alert");
      expect(screen.queryByRole("button", { name: "Try the GPU again" })).toBeNull();
      act(() =>
        dictation.update({
          engine: { state: "stopped" },
          gpu: { state: "failed", message: "Vulkan lost the device" },
        }),
      );
      expect(
        screen.getByText("The GPU failed and the CPU is used instead: Vulkan lost the device"),
      ).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Try the GPU again" }));
      expect(resetGpu).toHaveBeenCalledOnce();
      expect(screen.getByText("Starts when you dictate.")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Try the GPU again" })).toBeNull();
      expect(pressed("Run the model on")).toBe("Auto");
      await user.click(screen.getByRole("button", { name: "GPU" }));
      expect(configure).toHaveBeenCalledExactlyOnceWith({ device: "gpu" });
      await waitFor(() => expect(pressed("Run the model on")).toBe("GPU"));
    });
  });

  describe("options kept by this app", () => {
    test("turning dictation off hides recording and keeps the previous choices", async () => {
      const { user, page } = await openPage();
      const enable = () => within(page).getByRole("switch", { name: "Enable dictation" });
      expect(enable().getAttribute("aria-checked")).toBe("true");
      await user.click(action("Hold"));
      const raw = { name: "Send the recording as raw audio" };
      await user.click(screen.getByRole("switch", raw));
      await user.click(enable());
      expect(readSavedSetting("dictation.enabled")).toBe(false);
      expect(screen.queryByRole("button", { name: "Try dictation" })).toBeNull();
      expect(screen.queryByRole("switch", raw)).toBeNull();
      await user.click(enable());
      expect(pressed("Shortcut mode")).toBe("Hold");
      expect(screen.getByRole("switch", raw).getAttribute("aria-checked")).toBe("true");
    });

    test("the shortcut mode and sending raw audio are remembered after the page opens again", async () => {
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
      expect(readSavedSetting("dictation.shortcut")).toBe("hold");
      const toggle = () => screen.getByRole("switch", { name: "Send the recording as raw audio" });
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText("To models that can hear. Others get only the text.")).toBeTruthy();
      await user.click(toggle());
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(readSavedSetting("dictation.sendRecordings")).toBe(true);
      act(() => closeSettings());
      await waitFor(() => expect(screen.queryByRole("group", { name: "Dictation" })).toBeNull());
      act(() => openSettings("dictation"));
      await screen.findByRole("group", { name: "Dictation" });
      expect(pressed("Shortcut mode")).toBe("Hold");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.click(toggle());
      expect(readSavedSetting("dictation.sendRecordings")).toBe(false);
    });
  });

  describe("the heading", () => {
    const lines: Record<UnavailableReason, string> = {
      "not-connected": "Not connected",
      "no-dictation": "The server is too old for dictation.",
      subscribing: "Reading dictation…",
      unreadable: "Dictation could not be read. The app asks again shortly.",
    };

    test("each unavailable reason keeps the device switch and options without model controls", async () => {
      const { dictation } = mockDictation();
      dictation.setUnavailable("not-connected");
      const { page } = await openPage(dictation);
      for (const [reason, line] of Object.entries(lines)) {
        act(() => dictation.setUnavailable(reason as UnavailableReason));
        expect(within(page).getByRole("status").textContent).toBe(line);
        expect(within(page).queryByRole("radiogroup")).toBeNull();
        expect(
          within(page)
            .getAllByRole("region")
            .map((region) => region.textContent),
        ).toEqual([expect.stringMatching(/^Enable dictation/), expect.stringMatching(/^Options/)]);
        expect(within(page).queryByRole("button", { name: /Download|Delete/ })).toBeNull();
      }
    });
  });

  describe("Clean-up by model", () => {
    const toggle = () => screen.getByRole("switch", { name: "Clean-up by model" });

    test("advanced choices persist on the computer and can return to the built-in behaviour", async () => {
      const { dictation } = mockDictation();
      const { user } = await openPage(dictation);
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      screen.getByText(/nearby draft text, never audio, and may charge for usage/);
      const field = (name: string) => screen.getByRole("textbox", { name });
      await user.type(field("Instructions"), "Use sentence case");
      await user.click(screen.getAllByRole("button", { name: "Save" })[0]!);
      await user.type(field("Correction phrase"), "try again");
      await user.click(screen.getAllByRole("button", { name: "Save" })[1]!);
      expect(dictation.state()).toMatchObject({
        state: { cleanUpInstructions: "Use sentence case", correctionPhrase: "try again" },
      });
      await user.click(screen.getByRole("button", { name: "Use built-in instructions" }));
      await user.click(screen.getByRole("button", { name: "Clear phrase" }));
      expect(dictation.state()).toMatchObject({
        state: { cleanUpInstructions: "", correctionPhrase: "" },
      });
    });

    test("an older computer still offers its clean-up switch alone", async () => {
      const { dictation } = mockDictation();
      dictation.update({ cleanUpInstructions: undefined, correctionPhrase: undefined });
      await openPage(dictation);
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(screen.queryByText("Correction phrase")).toBeNull();
      expect(screen.queryByText(/nearby draft text/)).toBeNull();
    });

    test("the model API writer note tells people where clean-up text goes", async () => {
      const source = createMockSource({ projects: [], sessions: [] });
      await source.updateSettings({ titleWriter: "api" });
      const { dictation } = mockDictation();
      await dictation.configure({ provider: "openai" });
      await dictation.consent({ provider: "openai", given: true });
      renderApp({ source, dictation });
      act(() => openSettings("dictation"));
      expect(await screen.findByText(/It gets the text you dictate/)).toBeTruthy();
    });

    test("sends just the setting in both directions", async () => {
      const source = createMockDictationSource({ ticker: () => () => {} });
      await source.configure({ provider: "openai" });
      await source.consent({ provider: "openai", given: true });
      const before = source.state();
      const configure = vi.spyOn(source, "configure");
      const { user } = await openPage(source);
      expect(
        screen.getByText(/The model that writes titles .* gets the text you dictate/),
      ).toBeTruthy();
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      toggle().focus();
      await user.keyboard(" ");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.click(toggle());
      expect(configure.mock.calls).toEqual([[{ cleanUp: true }], [{ cleanUp: false }]]);
      expect(source.state()).toEqual(before);
    });
  });

  describe("where dictation runs", () => {
    const build = "000000000001";
    const buildServer = "00000000-0000-4000-8000-000000000001";
    const voice = (engines = true) =>
      createMockDictationSource({ ticker: () => () => {}, engines });
    const computer = () => screen.getByRole("combobox", { name: "Computer" });
    const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
    const line = (text: string) => expect(screen.getByText(text)).toBeTruthy();
    type User = Awaited<ReturnType<typeof open>>["user"];
    async function choose(user: User, name: RegExp) {
      await user.click(computer());
      await user.click(await screen.findByRole("option", { name }));
    }

    async function open(there = voice()) {
      const workspace = createWorkspace({});
      const { user } = renderApp({ workspace });
      await machinesConnected(workspace.source, 2);
      const here = voice();
      workspace.tools.get("local")!.dictation = here;
      workspace.tools.get(build)!.dictation = there;
      workspace.tools.get("000000000002")!.dictation = voice(false);
      act(() => openSettings("dictation"));
      await screen.findByRole("group", { name: "Dictation" });
      return { user, here, there };
    }

    test("a model runs on this computer at first, and a server that is too old is not offered", async () => {
      const { user } = await open();
      expect(button("A model on a computer").getAttribute("aria-pressed")).toBe("true");
      expect(computer().textContent).toBe("workstation");
      line("Sound goes to workstation and no further.");
      line("Runs the model");
      await user.click(computer());
      const options = await screen.findAllByRole("option");
      expect(options.map((option) => option.textContent)).toEqual([
        "workstation This computer",
        "build-linux",
        "vps-euThe server is too old",
        "The computer of the session",
      ]);
      expect(options[2]!.getAttribute("aria-disabled")).toBe("true");
      await user.keyboard("{Escape}");
      expect(readSavedSetting("dictation.with")).toBeNull();
    });

    test("recognition changes go to the selected computer and its subscription updates the controls", async () => {
      const { user, here, there } = await open();
      const local = vi.spyOn(here, "configure");
      const remote = vi.spyOn(there, "configure");
      await choose(user, /^build-linux/);
      await user.click(screen.getByText("More recognition options"));
      const silence = () => screen.getByRole("switch", { name: "Filter silence" });
      await user.click(silence());
      expect(remote).toHaveBeenCalledWith({ filterSilence: false });
      expect(local).not.toHaveBeenCalled();
      act(() => there.update({ filterSilence: true }));
      expect(silence().getAttribute("aria-checked")).toBe("true");
    });
    test("a cloud service on another computer is set up there, with its key and the consent", async () => {
      const { user, here, there } = await open();
      const setKey = vi.spyOn(there, "setKey");
      const consent = vi.spyOn(there, "consent");
      const elsewhere = vi.spyOn(here, "consent");
      await user.click(button("A cloud service"));
      expect(screen.queryByRole("region", { name: /^Models/ })).toBeNull();
      line("Holds the key and talks to the service");
      line(
        "OpenAI has no key on workstation yet. Until it has one, the model on workstation is used.",
      );
      await choose(user, /^build-linux/);
      line(
        "OpenAI has no key on build-linux yet. Until it has one, the model on workstation is used.",
      );
      await user.click(button("Set it up"));
      expect(document.activeElement).toBe(button("Add key"));
      expect(readSavedSetting("dictation.cloudComputer")).toBe(buildServer);
      expect(readSavedSetting("dictation.modelComputer")).toBeNull();
      await user.click(button("Add key"));
      const keyDialog = await screen.findByRole("dialog", { name: "Add the OpenAI key" });
      await user.type(within(keyDialog).getByLabelText("API key"), "dummy");
      await user.click(button("Save"));
      expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: "dummy" });
      const ask = await screen.findByRole("dialog", { name: "Send dictation to OpenAI?" });
      expect(ask.textContent).toContain(
        "build-linux sends your recorded audio and the words of your word list to OpenAI to be transcribed, with the key saved on build-linux.",
      );
      await user.click(button("Cancel"));
      line(
        "You have not allowed sending what you dictate to OpenAI yet. Until you do, the model on workstation is used.",
      );
      await user.click(button("Set it up"));
      expect(document.activeElement).toBe(button("Allow…"));
      await user.keyboard("{Enter}");
      await screen.findByRole("dialog", { name: "Send dictation to OpenAI?" });
      await user.click(button("Allow"));
      expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: true });
      expect(screen.queryByRole("button", { name: "Set it up" })).toBeNull();
      line("Sound goes to build-linux, and from there to OpenAI.");
      expect(elsewhere).not.toHaveBeenCalled();
    });

    async function openWithCloudOnBuild() {
      const { user, there } = await open();
      await act(async () => {
        await there.setKey({ provider: "openai", key: "dummy" });
        await there.consent({ provider: "openai", given: true });
      });
      await user.click(button("A cloud service"));
      await choose(user, /^build-linux/);
      return user;
    }

    test("a model and a cloud service each keep their own computer", async () => {
      const user = await openWithCloudOnBuild();
      line("Sound goes to build-linux, and from there to OpenAI.");
      await user.click(button("A model on a computer"));
      expect(computer().textContent).toBe("workstation");
      expect(screen.getByRole("region", { name: "Models on workstation" })).toBeTruthy();
      await user.click(button("A cloud service"));
      expect(computer().textContent).toBe("build-linux");
    });

    test("the computer of the session can be the one for a cloud service and for a model", async () => {
      const user = await openWithCloudOnBuild();
      await choose(user, /^The computer of the session/);
      line(
        "OpenAI has no key on the computer of the session yet. Until it has one, the model on workstation is used.",
      );
      await user.click(button("A model on a computer"));
      await choose(user, /^The computer of the session/);
      line("Sound goes to the computer of the session and no further.");
    });

    test("a shared choice cannot send speech to an older server on another computer", async () => {
      writeSavedSetting("dictation.with", "model");
      ownKept.write("dictation.modelComputer", buildServer, {
        at: 1,
        count: 0,
        by: "server-00000000-0000-4000-8000-000000000002",
      });
      await open(voice(false));
      line("Chosen on vps-eu");
      line("The server on build-linux is too old to dictate there for other connections.");
    });

    test("a missing model is named when a service lacks its key", async () => {
      writeSavedSetting("dictation.with", "cloud");
      writeSavedSetting("dictation.modelComputer", buildServer);
      const { there } = await open();
      act(() => there.setUnavailable("not-connected"));
      line("build-linux is not connected. It runs the speech model.");
      expect(button("Use workstation")).toBeTruthy();
    });

    test("the picker explains which computer is already dictating", async () => {
      const { user, there } = await open();
      act(() => there.update({ dictating: true }));
      await user.click(computer());
      const option = await screen.findByRole("option", { name: /build-linux.*Already dictating/ });
      expect(option.getAttribute("aria-disabled")).toBe("true");
      act(() => there.update({ dictating: false }));
      expect(
        screen.getByRole("option", { name: "build-linux" }).getAttribute("aria-disabled"),
      ).not.toBe("true");
    });

    test("one ready computer is offered without moving speech", async () => {
      writeSavedSetting("dictation.with", "model");
      writeSavedSetting("dictation.modelComputer", build);
      const { user, there } = await open();
      act(() => there.setUnavailable("not-connected"));
      line("build-linux is not connected. It runs the speech model.");
      expect(readSavedSetting("dictation.modelComputer")).toBe(buildServer);
      await user.click(button("Use workstation"));
      line("Sound goes to workstation and no further.");
    });

    test("a computer chosen on another device and not connected here says so and stays chosen", async () => {
      writeSavedSetting("dictation.with", "model");
      ownKept.write("dictation.modelComputer", "a-server-elsewhere", {
        at: 1,
        count: 0,
        by: `server-${buildServer}`,
      });
      const { user } = await open();
      expect(screen.getByText("Chosen on build-linux")).toBeTruthy();
      expect(computer().textContent).toBe("Not connected here");
      line("The chosen computer is not connected. It runs the speech model.");
      expect(button("Open Connections")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /^Use workstation/ })).toBeNull();
      expect(screen.queryByRole("region", { name: /^Models/ })).toBeNull();
      expect(readSavedSetting("dictation.modelComputer")).toBe("a-server-elsewhere");
      await choose(user, /^build-linux/);
      line("Sound goes to build-linux and no further.");
    });

    test("the summary shows differing earlier choices until a shared choice is made", async () => {
      writeSavedSetting("dictation.computer", "session");
      writeSavedSetting("dictation.cloud", true, build);
      writeSavedSetting("dictation.provider", "groq", build);
      const { user } = await open();
      act(() => openSettings("speech"));
      await screen.findByText("Varies by computer");
      await user.click(screen.getByText("Varies by computer"));
      await user.click(button("A cloud service"));
      expect(readSavedSetting("dictation.with")).toBe("cloud");
      await user.click(button("Back to Dictation and voice"));
      expect(screen.queryByText("Varies by computer")).toBeNull();
    });

    test("what an earlier version kept is shown until the person chooses, and then kept with the change", async () => {
      writeSavedSetting("dictation.computer", build);
      writeSavedSetting("dictation.cloud", true, build);
      writeSavedSetting("dictation.provider", "groq", build);
      const { user } = await open();
      expect(button("A cloud service").getAttribute("aria-pressed")).toBe("true");
      expect(computer().textContent).toBe("build-linux");
      expect(screen.getByRole("combobox", { name: "Service" }).textContent).toBe("Groq");
      await user.click(button("A model on a computer"));
      expect(computer().textContent).toBe("build-linux");
      await user.click(button("A cloud service"));
      expect(readSavedSetting("dictation.service")).toBe("groq");
      expect(readSavedSetting("dictation.cloudComputer")).toBe(buildServer);
      expect(readSavedSetting("dictation.provider", buildServer)).toBe("groq");
    });
  });
});

describe("Cloud transcription", () => {
  const custom = "Custom (OpenAI-compatible)";
  const address = "https://example.test/v1";
  const viewed = () => screen.getByRole("combobox", { name: "Service" });
  async function view(user: ReturnType<typeof renderApp>["user"], name: string) {
    await user.click(viewed());
    await user.click(await screen.findByRole("option", { name }));
  }
  const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
  const input = (name: string) =>
    screen.getByLabelText<HTMLInputElement>(name, { selector: "input" });
  const blocked = (name: string) => {
    const found = button(name);
    return found.disabled || found.getAttribute("aria-disabled") === "true";
  };
  const dialog = (name: string) => screen.findByRole("dialog", { name });
  const edit = (name: string, value: string) => {
    const field = input(name);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  };
  const mock = () => createMockDictationSource({ ticker: () => () => {} });
  async function open(dictation: DictationSource) {
    writeSavedSetting("dictation.with", "cloud");
    const { user } = renderApp({ dictation });
    act(() => openSettings("dictation"));
    await screen.findByRole("group", { name: "Dictation" });
    return user;
  }
  async function shown(provider: CloudProvider = "openai", consented = provider !== "custom") {
    const source = mock();
    if (consented) await source.consent({ provider, given: true });
    const user = await open(source);
    await view(user, provider === "custom" ? custom : providerName[provider]);
    return { source, user };
  }
  const providerName: Record<CloudProvider, string> = {
    openai: "OpenAI",
    xai: "xAI",
    groq: "Groq",
    openrouter: "OpenRouter",
    custom: "Custom",
  };

  test("allowing a provider asks once, names the connection that holds the key and changes no server setting, and Escape or Cancel never give consent", async () => {
    const source = mock();
    const original = source.consent;
    const configure = vi.spyOn(source, "configure");
    const consent = vi.spyOn(source, "consent");
    const user = await open(source);
    await view(user, "OpenAI");
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await user.click(button("Allow…"));
    const title = "Send dictation to OpenAI?";
    const popup = await dialog(title);
    expect(popup.textContent).toContain(
      "When you dictate with OpenAI, this server sends your recorded audio and the words of your word list to OpenAI to be transcribed, with the key saved on this server.",
    );
    expect(popup.textContent).toContain("Silence is removed first.");
    expect(popup.textContent).toContain("No audio or word list is sent until you dictate.");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.tab();
    expect(document.activeElement).toBe(button("Allow"));
    await user.tab();
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
    await user.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(button("Allow…")));
    await user.keyboard("{Enter}");
    await dialog(title);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(button("Allow…")));
    await user.keyboard("{Enter}");
    await dialog(title);
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.keyboard("{Enter}");
    expect(consent).not.toHaveBeenCalled();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button("Allow…")));
    await user.keyboard("{Enter}");
    await dialog(title);
    const gate = deferred<Outcome<void>>();
    consent.mockImplementationOnce(async (params) => {
      await gate.promise;
      return original(params);
    });
    await user.click(button("Allow"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: true });
    expect(blocked("Allow…")).toBe(true);
    await act(async () => gate.resolve(done()));
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(configure).not.toHaveBeenCalled();
  });

  test("key entry is write-only, clears on every attempt, discards a draft on Escape or Cancel and asks before removal", async () => {
    const { source, user } = await shown();
    const setKey = vi.spyOn(source, "setKey");
    const removeKey = vi.spyOn(source, "removeKey");
    const secret = "d".repeat(1024);
    expect(screen.getByText(/^No key yet\./)).toBeTruthy();
    for (const action of ["escape", "cancel"]) {
      await user.click(button("Add key"));
      const draft = input("API key");
      fireEvent.change(draft, { target: { value: "dummy-password" } });
      if (action === "escape") await user.keyboard("{Escape}");
      else await user.click(button("Cancel"));
      await waitFor(() => expect(document.activeElement).toBe(button("Add key")));
      expect(draft.value).toBe("");
      expect(screen.queryByLabelText("API key")).toBeNull();
    }
    expect(setKey).not.toHaveBeenCalled();
    await user.click(button("Add key"));
    const field = input("API key");
    expect(field.type).toBe("password");
    expect(field.autocomplete).toBe("off");
    expect(field.getAttribute("spellcheck")).toBe("false");
    for (const bad of ["", "two words", "é", secret + "a"]) {
      fireEvent.change(field, { target: { value: bad } });
      await user.click(button("Save"));
      expect(field.value).toBe("");
      expect(screen.getByText(/Use up to|letters|characters/)).toBeTruthy();
      expect(setKey).not.toHaveBeenCalled();
    }
    fireEvent.change(field, { target: { value: "  " + secret + "  " } });
    const gate = deferred<Outcome<void>>();
    setKey.mockReturnValueOnce(gate.promise);
    const save = button("Save");
    await user.click(save);
    expect(field.value).toBe("");
    fireEvent.click(save);
    expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: secret });
    await act(async () => gate.resolve(failed("refused " + secret)));
    expect(screen.getByText("Could not save the key.")).toBeTruthy();
    expect(document.body.innerHTML.includes(secret)).toBe(false);
    expect(JSON.stringify(localStorage).includes(secret)).toBe(false);
    expect(JSON.stringify(source.state()).includes(secret)).toBe(false);
    await user.click(button("Add key"));
    const next = input("API key");
    fireEvent.change(next, { target: { value: "x" } });
    await user.click(button("Save"));
    expect(next.value).toBe("");
    expect(screen.getByText(/^Key saved on /)).toBeTruthy();
    await view(user, "Groq");
    expect(screen.getByText(/^No key yet\./)).toBeTruthy();
    await view(user, "OpenAI");
    expect(screen.getByText(/^Key saved on /)).toBeTruthy();
    await user.click(button("Remove key"));
    await dialog("Remove the OpenAI key from this server?");
    await user.keyboard("{Escape}");
    expect(removeKey).not.toHaveBeenCalled();
    await user.click(button("Remove key"));
    await user.click(button("Remove"));
    expect(removeKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai" });
    expect(screen.getByText(/^No key yet\./)).toBeTruthy();
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(setKey).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["borrowed", "Uses the key from read aloud", null],
    [
      "lent",
      "Key saved on this server. Read aloud uses it too.",
      "Read aloud uses this key too. Without it, neither can use Groq on this server.",
    ],
    ["separate", "Key saved on this server", "The key from read aloud is used from then on."],
  ] as const)("a %s key says what read aloud has to do with it", async (...row) => {
    const [keySharing, line, warning] = row;
    const source = mock();
    const { state } = source.state() as { state: MachineDictation };
    source.update({
      cloud: {
        ...state.cloud!,
        providers: state.cloud!.providers.map((entry) =>
          entry.id === "groq" ? { ...entry, keySet: true, keySharing } : entry,
        ),
      },
    });
    const user = await open(source);
    await view(user, "Groq");
    expect(screen.getByText(line)).toBeTruthy();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    if (warning) {
      await user.click(button("Remove key"));
      const asked = await dialog("Remove the Groq key from this server?");
      expect(within(asked).getByText(warning)).toBeTruthy();
    } else {
      expect(screen.queryByRole("button", { name: "Remove key" })).toBeNull();
      await user.click(button("Add separate key"));
      await dialog("Add the Groq key");
      fireEvent.change(input("API key"), { target: { value: "example" } });
      await user.click(button("Save"));
      await dialog("Send dictation to Groq?");
      expect(screen.getByText("Key saved on this server")).toBeTruthy();
    }
  });

  test("model saves on blur, keeps refused text and sends only this provider", async () => {
    const { source, user } = await shown("groq");
    const configure = vi.spyOn(source, "configure");
    const field = input("Model");
    expect(field.value).toBe("whisper-large-v3-turbo");
    for (const value of ["", "a b", "a".repeat(201)]) {
      edit("Model", value);
      expect(field.value).toBe(value);
      expect(screen.getByText(/up to 200/)).toBeTruthy();
    }
    expect(configure).not.toHaveBeenCalled();
    const model = "a._/:-" + "1".repeat(194);
    source.failNext("Bad\u0001" + "🐳".repeat(300));
    await user.click(field);
    fireEvent.change(field, { target: { value: model } });
    expect(configure).not.toHaveBeenCalled();
    await user.tab();
    expect(configure).toHaveBeenCalledExactlyOnceWith({ cloudModels: { groq: model } });
    expect(screen.getByText("Bad" + "🐳".repeat(297))).toBeTruthy();
    expect(field.value).toBe(model);
    await act(async () => edit("Model", "x"));
    expect(configure).toHaveBeenLastCalledWith({ cloudModels: { groq: "x" } });
    expect(screen.queryByText(/^Bad/)).toBeNull();
  });

  test("changing the Custom address needs fresh consent and names the address the key goes to", async () => {
    const { source, user } = await shown("custom");
    const consent = vi.spyOn(source, "consent");
    await act(async () => {
      await source.setKey({ provider: "custom", key: "dummy" });
    });
    await act(async () => edit("Model", "a"));
    await act(async () => edit("Address", address));
    await user.click(button("Allow…"));
    expect((await dialog("Send dictation to Custom?")).textContent).toContain(
      "The saved Custom key will be sent to this address when dictating.",
    );
    await user.click(button("Allow"));
    expect(screen.getByText("Allowed")).toBeTruthy();
    const next = address + "🐳".repeat(2048 - address.length);
    await act(async () => edit("Address", next));
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await user.click(button("Allow…"));
    expect(within(await dialog("Send dictation to Custom?")).getByText(next)).toBeTruthy();
    await act(async () => {
      await source.configure({ customAddress: address + "/elsewhere" });
    });
    expect(screen.queryByRole("dialog", { name: "Send dictation to Custom?" })).toBeTruthy();
    await user.click(button("Allow"));
    expect(consent.mock.calls).toEqual([
      [{ provider: "custom", given: true, address }],
      [{ provider: "custom", given: true, address: next }],
    ]);
    expect(screen.getByText("Consent must name the current custom address.")).toBeTruthy();
    expect(input("Address").value).toBe(address + "/elsewhere");
    expect(screen.getByText("Not allowed")).toBeTruthy();
  });

  test("withdrawal sends consent alone and shows each reply, and a refused consent shows why", async () => {
    const { source, user } = await shown();
    const consent = vi.spyOn(source, "consent");
    const configure = vi.spyOn(source, "configure");
    source.failNext("Cannot withdraw.");
    await user.click(button("Withdraw"));
    expect(screen.getByText("Allowed")).toBeTruthy();
    expect(screen.getByText("Cannot withdraw.").closest('[role="alert"]')).toBeTruthy();
    await user.click(button("Withdraw"));
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(consent.mock.calls).toEqual(
      Array.from({ length: 2 }, () => [{ provider: "openai", given: false }]),
    );
    expect(configure).not.toHaveBeenCalled();
    source.failNext("Refused.");
    await user.click(button("Allow…"));
    await user.click(button("Allow"));
    expect(screen.getByText("Refused.")).toBeTruthy();
    expect(screen.getByText("Not allowed")).toBeTruthy();
    await view(user, "Groq");
    expect(screen.queryByText("Refused.")).toBeNull();
  });

  test("withdrawal during a recording with that provider ends the recording", async () => {
    const { source, user } = await shown();
    const listener = vi.fn();
    await act(async () => {
      await source.setKey({ provider: "openai", key: "dummy" });
      await source.begin(listener, { engine: "openai" });
    });
    await user.click(button("Withdraw"));
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      name: "dictation.ended",
      data: { dictation: "sample-1", reason: "cancelled", message: null },
    });
    expect(source.state()).toMatchObject({ state: { dictating: false } });
  });
});

describe("Word list page", () => {
  const mock = () => createMockDictationSource({ ticker: () => () => {} });
  const button = (name: string) => screen.getByRole("button", { name });
  const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
  const change = (name: string, value: string) =>
    fireEvent.change(input(name), { target: { value } });
  const select = () => screen.getByRole("combobox", { name: "Word list" });

  const words = () =>
    within(screen.getByRole("list", { name: "Words" }))
      .getAllByRole("listitem")
      .map((word) => word.textContent);

  async function page(dictation = mock()) {
    const source = createMockSource({ projects: [project("p", "Example")], sessions: [] });
    const { user } = renderApp({ source, dictation });
    act(() => openSettings("word-list"));
    await screen.findByRole("group", { name: "Word list" });
    return { source, dictation, user };
  }

  test.each(["Delete", "Edit"])(
    "a conflict closes %s and leaves other words editable",
    async (action) => {
      const source = mock();
      const mars = { id: "shared", term: "Mars", updated: 1, heardAs: [] };
      const earth = { ...mars, id: "unique", term: "Earth" };
      const value = { project: null, limit: 500 } as const;
      let reply = { ok: true as const, value: { ...value, terms: [mars, earth] } };
      let changed!: () => void;
      vi.spyOn(source, "wordList").mockReturnValue({
        subscribe: (notify) => {
          changed = notify;
          return () => {};
        },
        snapshot: () => reply,
        refresh: () => {},
      });
      const { user } = await page(source);
      await user.click(button(action + " Mars"));
      expect(button(action === "Delete" ? "Delete" : "Save")).toBeTruthy();
      reply = { ok: true, value: { ...value, terms: [{ ...mars, term: "Venus" }, mars, earth] } };
      act(() => changed());
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: action === "Delete" ? "Delete" : "Save" }),
        ).toBeNull(),
      );
      expect(screen.queryByRole("button", { name: "Delete Mars" })).toBeNull();
      expect(screen.getByText("Update the server to edit these words.")).toBeTruthy();
      expect(button("Edit Earth")).toBeTruthy();
      expect(button("Delete Earth")).toBeTruthy();
    },
  );

  test.each([false, true])(
    "choosing a folder keeps the path back through Dictation (%s)",
    async (viaDictation) => {
      const source = createMockSource({ projects: [project("p", "Example")], sessions: [] });
      const { user } = renderApp({ source, dictation: mock() });
      act(() => openSettings("speech"));
      const speech = within(await screen.findByRole("group", { name: "Dictation and voice" }));
      await user.click(speech.getByText(viaDictation ? "Dictation" : "Word list"));
      if (viaDictation) await user.click(await screen.findByRole("button", { name: "Edit…" }));
      await user.click(select());
      await user.click(await screen.findByRole("option", { name: "Example" }));
      await screen.findByText("No words yet.");
      if (viaDictation) {
        await user.click(button("Back to Dictation"));
        await screen.findByRole("group", { name: "Dictation" });
      }
      await user.click(button("Back to Dictation and voice"));
      await screen.findByRole("group", { name: "Dictation and voice" });
    },
  );

  test.each([null, "p"])("a rename in %s keeps the spelling draft open", async (project) => {
    const dictation = mock();
    const original = { project, term: "Mars", heardAs: ["marks"] };
    const added = await dictation.addTerm(original);
    if (!added.ok) throw new Error(added.failure.message);
    const { id } = added.value;
    const { user } = await page(dictation);
    if (project) {
      await user.click(select());
      await user.click(await screen.findByRole("option", { name: "Example" }));
    }
    await user.click(await screen.findByRole("button", { name: "Edit Mars" }));
    change("Heard as", "marsh");
    await act(async () => {
      if (project) await dictation.updateTerm({ id, term: "Venus" });
      else {
        await dictation.removeTerm({ id });
        await dictation.addTerm({ ...original, term: "Venus" });
      }
    });
    expect(input("Heard as").value).toBe("marsh");
    expect(screen.getByText(/This word changed/)).toBeTruthy();
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await user.click(button("Cancel"));
    expect(button("Edit Venus")).toBeTruthy();
  });

  test("a newer spelling prevents saving or deleting an open word", async () => {
    const { user, dictation } = await page();
    await user.click(await screen.findByRole("button", { name: "Edit Whaleshark" }));
    change("Heard as", "whale sharp");
    await act(async () => {
      await dictation.addHeardAs({ project: null, term: "Whaleshark", heardAs: "whale park" });
    });
    await user.click(button("Save"));
    expect(await screen.findByText(/This word changed/)).toBeTruthy();
    expect(input("Heard as").value).toBe("whale sharp");
    await user.click(button("Cancel"));
    await user.click(button("Edit Whaleshark"));
    expect(screen.queryByText(/This word changed/)).toBeNull();
    expect(screen.getByDisplayValue("whale park")).toBeTruthy();
    change("Word", "Whale");
    await user.click(button("Save"));
    await user.click(await screen.findByRole("button", { name: "Delete Whale" }));
    await act(async () => {
      await dictation.addHeardAs({ project: null, term: "Whale", heardAs: "whale dark" });
    });
    await user.click(button("Delete"));
    expect(await screen.findByText(/This word changed/)).toBeTruthy();
  });

  test("choose a project, add, filter, edit and confirm deletion", async () => {
    const { user, dictation } = await page();
    expect(await screen.findByPlaceholderText("Search 12 words")).toBeTruthy();
    expect(screen.getByText(/sample data/)).toBeTruthy();
    expect(input("Search words").value).toBe("");
    expect(words()).toHaveLength(12);
    change("Search words", "no such spelling");
    expect(screen.getByText("No word matches.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Words" })).toBeNull();
    change("Search words", "");
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Example" }));
    expect(await screen.findByText("No words yet.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a word" })).toBeTruthy();
    const add = vi.spyOn(dictation, "addTerm");
    await user.click(button("Add a word"));
    await waitFor(() => expect(document.activeElement).toBe(input("Word")));
    change("Word", "  Cafe\u0301   Name ");
    await user.click(button("Add “heard as”"));
    change("Heard as", "cafe, naym");
    await user.click(button("Add “heard as”"));
    await user.click(button("Remove heard as 2"));
    await user.click(button("Save"));
    expect(add).toHaveBeenCalledExactlyOnceWith({
      project: "p",
      term: "Café Name",
      heardAs: ["cafe, naym"],
    });
    expect(await screen.findByText("Heard as “cafe, naym”")).toBeTruthy();
    await act(async () => {
      await dictation.addTerm({ project: "p", term: "Other", heardAs: [] });
    });
    expect(words()).toEqual(["Other", "Café NameHeard as “cafe, naym”"]);
    change("Search words", "NAym");
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.getByText("Café Name")).toBeTruthy();
    change("Search words", "OTH");
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.queryByText("Café Name")).toBeNull();
    change("Search words", "𐐀".repeat(65));
    expect(input("Search words").value).toBe("𐐀".repeat(64));
    change("Search words", "");
    await user.click(button("Edit Café Name"));
    expect(input("Heard as").value).toBe("cafe, naym");
    change("Word", "Renamed");
    await user.click(button("Save"));
    await user.click(await screen.findByRole("button", { name: "Delete Renamed" }));
    expect(screen.getByRole("dialog", { name: "Delete Renamed from Example?" })).toBeTruthy();
    await user.click(button("Delete"));
    await waitFor(() => expect(screen.queryByText("Renamed")).toBeNull());
    expect(screen.getByPlaceholderText("Search 1 word")).toBeTruthy();
  });

  test("reports an empty term, conflicts, a concurrent full list and bounded write errors without repeat writes", async () => {
    const { user, dictation } = await page();
    await user.click(button("Add a word"));
    await user.click(button("Save"));
    expect(screen.getByText(/Use 1 to 64 characters/)).toBeTruthy();
    change("Word", "whaleshark");
    await user.click(button("Save"));
    expect(screen.getByText("This word is already in this list")).toBeTruthy();
    change("Word", "whale shark");
    await user.click(button("Save"));
    expect(screen.getByText("Another word is heard as this")).toBeTruthy();
    const pending = deferred<Outcome<WordListTerm>>();
    const write = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(pending.promise);
    await user.click(button("Save"));
    await user.click(button("Save"));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(failed("full", "word_list_full")));
    expect(screen.getByText("This list is full. It holds 500 words.")).toBeTruthy();
    dictation.failNext("🐋".repeat(301));
    await user.click(button("Save"));
    expect(screen.getByText("🐋".repeat(300))).toBeTruthy();
  });

  test("a word that is being typed stays while the connection is gone, and can be saved afterwards", async () => {
    const { user, dictation } = await page();
    await user.click(button("Add a word"));
    change("Word", "Heron");
    act(() => dictation.setUnavailable("not-connected"));
    expect(screen.queryByLabelText("Search words")).toBeNull();
    expect(input("Word").value).toBe("Heron");
    act(() => dictation.setUnavailable(null));
    const add = vi.spyOn(dictation, "addTerm");
    await user.click(button("Save"));
    expect(add).toHaveBeenCalledExactlyOnceWith({ project: null, term: "Heron", heardAs: [] });
    await waitFor(() => expect(screen.queryByLabelText("Word")).toBeNull());
  });

  test("Projects opens the chosen machine's list using the server id", async () => {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    const machine = "000000000001";
    await machinesConnected(workspace.source, 2);
    const read = vi.spyOn(workspace.tools.get(machine)!.dictation, "wordList");
    const local = vi.spyOn(workspace.tools.get("local")!.dictation, "wordList");
    act(() => openSettings("projects"));
    await screen.findByRole("group", { name: "Folders" });
    const row = document.querySelector<HTMLElement>(`[data-project-id*="${machine}/"]`)!;
    await user.click(within(row).getByRole("button", { name: /build-linux/ }));
    await user.click(within(row).getByRole("button", { name: /^Actions for .* on build-linux$/ }));
    await user.click(await screen.findByRole("menuitem", { name: "Word list" }));
    expect(await screen.findByText(/Used first when you dictate in this folder on/)).toBeTruthy();
    const projectId = row.dataset
      .projectId!.split(" ")
      .find((id) => id.startsWith(machine))!
      .slice(machine.length + 1);
    expect(read).toHaveBeenCalledExactlyOnceWith(projectId);
    const write = vi.spyOn(workspace.tools.get(machine)!.dictation, "addTerm");
    await user.click(button("Add a word"));
    change("Word", "Remote");
    act(() => workspace.store.desktop.choose("local"));
    await waitFor(() => expect(workspace.source.getState()?.filter).toBe("local"));
    await user.click(button("Save"));
    expect(write).toHaveBeenCalledExactlyOnceWith({
      project: projectId,
      term: "Remote",
      heardAs: [],
    });
    expect(local).not.toHaveBeenCalled();
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Yours" }));
    expect(read).toHaveBeenLastCalledWith(null);
    expect(local).not.toHaveBeenCalled();
  });
});
