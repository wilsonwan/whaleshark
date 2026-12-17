import {
  dictationChangedSchema,
  type ModelDownload,
  type CloudProvider,
  type WordListTerm,
} from "@whaleshark/protocol";
import { act, screen, waitFor, within, fireEvent } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  createMockDictationSource,
  sampleDictation,
  ticksPerDownload,
  type MockDictationSource,
} from "../dictation/mock-source";
import { readSpeechChoices, chooseSpeechUse } from "../dictation/place";
import { createDictationServerSource } from "../dictation/server-source";
import { shortcutModeKey } from "../dictation/shortcut-mode";
import type { UnavailableReason, DictationSource } from "../dictation/source";
import { createWorkspace } from "../machines/workspace";
import { deferred, done } from "../test/agents";
import { appFailures, failed, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { hoverForTooltip } from "../test/tooltip";
import { machinesConnected } from "../test/connections";
import { connectedState, fakeServer, machine } from "../test/server";
import { createMockSource } from "../sessions/mock";
import { project } from "../test/sessions";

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
  const tooltip = (text: string) => screen.findByText(text, { selector: ".floating-layer" });

  function watchNews() {
    let changed = false;
    new MutationObserver(() => {
      changed = true;
    }).observe(newsRegion(), { childList: true, characterData: true, subtree: true });
    return () => changed;
  }

  function setModelDownload(dictation: MockDictationSource, name: string, download: ModelDownload) {
    const status = dictation.state();
    if (status.status !== "available") throw new Error("Dictation is not available");
    const models = status.state.models.map((model) =>
      model.name === name ? { ...model, download } : model,
    );
    dictation.update({ models });
  }

  const nano = "Cohere Transcribe 2 Nano";
  const cohere = "Cohere Transcribe 2";
  const qwen = "Qwen3-ASR 0.6B";

  describe("the model table", () => {
    test("lists the seven models with what each offers, explains its columns, and chooses a model by keyboard or click", async () => {
      const { dictation } = mockDictation();
      const configure = vi.spyOn(dictation, "configure");
      const { page, user } = await openPage(dictation);
      expect(
        within(page)
          .getAllByRole("heading", { level: 3 })
          .map((title) => title.textContent),
      ).toEqual(["On this server, use", "Models", "Options"]);
      expect(within(page).queryByRole("radiogroup", { name: "Run dictation on" })).toBeNull();
      expect(within(page).queryByText(/Applies to/)).toBeNull();
      expect(within(page).getByText("Sound goes to this server and no further.")).toBeTruthy();
      expect(
        screen.getByText("This page shows sample data. It is not connected to a server."),
      ).toBeTruthy();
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
        [
          "Parakeet Unified English",
          "731 MB",
          "English",
          "Yes",
          "Yes",
          "NVIDIA Open Model Licence",
        ],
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
      await hoverForTooltip(within(screen.getByRole("table")).getByText("Word list"));
      expect(
        await screen.findByText("Whether the model can be given a list of terms to spell right."),
      ).toBeTruthy();
      await hoverForTooltip(screen.getByText("Live text"));
      expect(
        await screen.findByText(
          "Live text shows words as you speak. Other models show text at each pause.",
        ),
      ).toBeTruthy();
      act(() => screen.getByRole("radio", { name: nano }).focus());
      await user.keyboard("{ArrowDown}");
      await waitFor(() =>
        expect(screen.getByRole("radio", { name: cohere }).getAttribute("aria-checked")).toBe(
          "true",
        ),
      );
      await user.click(screen.getByRole("radio", { name: qwen }));
      await waitFor(() =>
        expect(screen.getByRole("radio", { name: qwen }).getAttribute("aria-checked")).toBe("true"),
      );
      expect(configure.mock.calls).toEqual([
        [{ model: "cohere-2" }],
        [{ model: "qwen3-asr-0.6b" }],
      ]);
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
      expect((bar as HTMLProgressElement).value).toBe(0);
      expect((bar as HTMLProgressElement).max).toBe(100);
      const other = action(`Download ${qwen}`);
      expect(disabled(other)).toBe(true);
      expect(disabled(action(`Delete ${nano}`))).toBe(false);
      await hoverForTooltip(other);
      expect(await tooltip(`Wait for ${cohere} to finish downloading`)).toBeTruthy();
      await user.click(other);
      expect(within(row(qwen)).getByText("Not downloaded")).toBeTruthy();
      const progress = watchNews();
      clock.advance(3);
      await act(() => Promise.resolve());
      expect(progress()).toBe(false);
      expect(within(row(cohere)).getByText("Downloading 30% of 2.35 GB")).toBeTruthy();
      expect((bar as HTMLProgressElement).value).toBe(30);
      expect(button.getAttribute("aria-label")).toBe(`Cancel download of ${cohere}`);
      expect(document.activeElement).toBe(button);
      await user.click(button);
      expect(within(row(cohere)).getByText("Not downloaded")).toBeTruthy();
      expect(screen.queryByRole("progressbar")).toBeNull();
      expect(button.getAttribute("aria-label")).toBe(`Download ${cohere}`);
      expect(document.activeElement).toBe(button);
      const restarted = watchNews();
      await user.click(button);
      await waitFor(() => expect(restarted()).toBe(true));
      expect(news()).toBe(`Downloading ${cohere}`);
      clock.advance(ticksPerDownload);
      expect(within(row(cohere)).getByText("Downloaded")).toBeTruthy();
      expect(button.getAttribute("aria-label")).toBe(`Delete ${cohere}`);
      await waitFor(() => expect(news()).toBe(`${cohere} is downloaded`));
    });

    test("a failed download shows and announces its message each time, and Try again downloads it", async () => {
      const { dictation } = mockDictation();
      const { user } = await openPage(dictation);
      const message = "The disk has 120 MB free, and the model needs 2.35 GB";
      const failure = { state: "failed", code: "no_space", message } as const;
      act(() => setModelDownload(dictation, cohere, failure));
      expect(within(row(cohere)).getByText(message)).toBeTruthy();
      await waitFor(() => expect(news()).toBe(`The download of ${cohere} failed: ${message}`));
      const changed = watchNews();
      act(() => {
        setModelDownload(dictation, cohere, { state: "downloading", received: 0, total: 10 });
        setModelDownload(dictation, cohere, failure);
      });
      await waitFor(() => expect(changed()).toBe(true));
      expect(news()).toBe(`The download of ${cohere} failed: ${message}`);
      await user.click(action(`Try again to download ${cohere}`));
      expect(within(row(cohere)).getByText("Downloading 0% of 2.35 GB")).toBeTruthy();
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

    test("on the server an action holds its own button until the server answers, and a timeout ends it with a message", async () => {
      const fake = fakeServer(connectedState(1, "0.0.0", ["dictation"]));
      const dictation = createDictationServerSource(fake.server);
      const { user } = renderApp({ dictation });
      await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection: 1,
        result: sampleDictation(),
      });
      act(() => openSettings("dictation"));
      const button = await screen.findByRole("button", { name: `Download ${cohere}` });
      await user.click(button);
      expect(disabled(button)).toBe(true);
      await user.click(button);
      expect(fake.waiting().filter((method) => method === "dictation.download")).toHaveLength(1);
      await user.click(screen.getByRole("radio", { name: qwen }));
      fake.replyTo("dictation.configure", { outcome: "result", connection: 1, result: {} });
      await waitFor(() => expect(fake.waiting()).not.toContain("dictation.configure"));
      await act(() => Promise.resolve());
      expect(disabled(button)).toBe(true);
      await user.click(button);
      expect(fake.waiting().filter((method) => method === "dictation.download")).toHaveLength(1);
      act(() => button.focus());
      fake.replyTo("dictation.download", { outcome: "failure", reason: "timeout" });
      await waitFor(() =>
        expect(within(row(cohere)).getByRole("alert").textContent).toBe(appFailures.timeout),
      );
      expect(disabled(button)).toBe(false);
      expect(document.activeElement).toBe(button);
      dictation.close();
    });
  });

  describe("the compute device", () => {
    test("a failed action shows in its row until the next action, and choosing a device calls configure once", async () => {
      const { dictation } = mockDictation();
      const configure = vi.spyOn(dictation, "configure");
      const { user } = await openPage(dictation);
      act(() => dictation.failNext("The server did not answer in time"));
      await user.click(action(`Download ${qwen}`));
      expect(within(row(qwen)).getByRole("alert").textContent).toBe(
        "The server did not answer in time",
      );
      expect(within(row(cohere)).getByRole("alert").textContent).toBe("");
      expect(pressed("Compute device")).toBe("Auto");
      await user.click(screen.getByRole("button", { name: "GPU" }));
      expect(within(row(qwen)).getByRole("alert").textContent).toBe("");
      expect(configure).toHaveBeenCalledExactlyOnceWith({ device: "gpu" });
      await waitFor(() => expect(pressed("Compute device")).toBe("GPU"));
    });

    test("shows a line for each state of the engine and the GPU, and Try the GPU again calls resetGpu", async () => {
      const { dictation } = mockDictation();
      const resetGpu = vi.spyOn(dictation, "resetGpu");
      const { user } = await openPage(dictation);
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
    });
  });

  describe("options kept by this app", () => {
    test("the shortcut mode and Send recordings as they are are remembered after the page opens again", async () => {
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
      const toggle = () => screen.getByRole("switch", { name: "Send recordings as they are" });
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText("For models that can hear. Others still get text.")).toBeTruthy();
      await user.click(toggle());
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      expect(localStorage.getItem("whaleshark.sendRecordings")).toBe("on");
      act(() => closeSettings());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      act(() => openSettings("dictation"));
      await screen.findByRole("dialog", { name: "Dictation" });
      expect(pressed("Shortcut mode")).toBe("Hold");
      expect(toggle().getAttribute("aria-checked")).toBe("true");
      await user.click(toggle());
      expect(localStorage.getItem("whaleshark.sendRecordings")).toBe("off");
    });

    test("the shortcut mode falls back to Auto when storage holds something else or throws", async () => {
      localStorage.setItem(shortcutModeKey, "push-to-talk");
      const first = await openPage();
      expect(pressed("Shortcut mode")).toBe("Auto");
      first.unmount();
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

  describe("the heading", () => {
    const lines: Record<UnavailableReason, string> = {
      "not-connected": "Not connected",
      "no-dictation": "This server has no dictation. Update it to use dictation.",
      subscribing: "Reading dictation…",
      unreadable: "Dictation could not be read. The app asks again shortly.",
    };

    test("each reason dictation is unavailable shows its line and no controls", async () => {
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
        ).toEqual([expect.stringMatching(/^Options/)]);
        expect(within(page).queryByRole("button", { name: /Download|Delete/ })).toBeNull();
      }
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

  describe("Clean-up by model", () => {
    const toggle = () => screen.getByRole("switch", { name: "Clean-up by model" });

    test("sends just the setting in both directions", async () => {
      const source = createMockDictationSource({ ticker: () => () => {} });
      await source.configure({ provider: "openai" });
      await source.consent({ provider: "openai", given: true });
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
    });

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

    test("a validated server event without clean-up disables the switch and explains the update", async () => {
      const fake = fakeServer(connectedState(1, "0.0.0", ["dictation"]));
      const dictation = createDictationServerSource(fake.server);
      renderApp({ dictation });
      act(() => openSettings("dictation"));
      await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
      await act(async () =>
        fake.replyTo("dictation.subscribe", {
          outcome: "result",
          connection: 1,
          result: sampleDictation(),
        }),
      );
      expect(disabled(toggle())).toBe(false);
      const old = sampleDictation();
      delete old.cleanUp;
      act(() =>
        fake.emit({
          kind: "event",
          connection: 1,
          name: "dictation.changed",
          data: dictationChangedSchema.parse(old),
        }),
      );
      expect(toggle().getAttribute("aria-checked")).toBe("false");
      expect(disabled(toggle())).toBe(true);
      expect(screen.getByText(/Update the server to use clean-up/)).toBeTruthy();
      dictation.close();
    });
  });

  describe("where dictation runs", () => {
    const build = "000000000001";
    const voice = (engines = true) =>
      createMockDictationSource({ ticker: () => () => {}, engines });
    const places = () => screen.getByRole("radiogroup", { name: "Run dictation on" });
    const place = (name: RegExp) => within(places()).getByRole("radio", { name });
    const heading = () => screen.getByRole("heading", { name: /^On .*, use$/ }).textContent;
    const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
    const line = (text: string) => expect(screen.getByText(text)).toBeTruthy();

    async function open() {
      const workspace = createWorkspace({});
      const { user } = renderApp({ workspace });
      await machinesConnected(workspace.source, 2);
      const here = voice();
      const there = voice();
      workspace.tools.get("local")!.dictation = here;
      workspace.tools.get(build)!.dictation = there;
      workspace.tools.get("000000000002")!.dictation = voice(false);
      act(() => openSettings("dictation"));
      await screen.findByRole("dialog", { name: "Dictation" });
      return { user, here, there };
    }

    test("the page asks where dictation runs, and remembers the connection and, for each, local or cloud", async () => {
      const { user } = await open();
      const labels = within(places())
        .getAllByRole("radio")
        .map((radio) => radio.closest("label")!.textContent);
      expect(labels).toEqual([
        "workstationThis computerConnected",
        "build-linuxConnected",
        "vps-euNeeds a newer server",
      ]);
      expect(place(/^workstation/).getAttribute("aria-checked")).toBe("true");
      expect(heading()).toBe("On workstation, use");
      expect(button("Local model").getAttribute("aria-pressed")).toBe("true");
      line("Sound goes to workstation and no further.");
      const titles = screen.getAllByRole("heading", { level: 3 }).map((title) => title.textContent);
      expect(titles).toEqual(["Run dictation on", "On workstation, use", "Models", "Options"]);
      const options = screen.getByRole("region", { name: "Options" });
      for (const name of ["Microphone", "Shortcut mode", "Word list", "Clean-up by model"])
        expect(within(options).getByText(name)).toBeTruthy();
      expect(readSpeechChoices().machine).toBeNull();
      await user.click(place(/^vps-eu/));
      expect(readSpeechChoices().machine).toBeNull();

      await user.click(place(/^build-linux/));
      expect(readSpeechChoices().machine).toBe(build);
      expect(heading()).toBe("On build-linux, use");
      await user.click(button("Cloud"));
      line("Until OpenAI has a key and is allowed, the local model on build-linux is used.");
      expect(screen.queryByRole("region", { name: "Models" })).toBeNull();
      await user.click(place(/^workstation/));
      expect(heading()).toBe("On workstation, use");
      expect(button("Local model").getAttribute("aria-pressed")).toBe("true");
      await user.click(place(/^build-linux/));
      expect(button("Cloud").getAttribute("aria-pressed")).toBe("true");
      expect(readSpeechChoices()).toEqual({ machine: build, uses: { [build]: { cloud: true } } });
      await user.click(button("Local model"));
      line("Sound goes to build-linux and no further.");
      expect(screen.getByRole("region", { name: "Models" })).toBeTruthy();
    });

    test("choosing Cloud where no key is saved opens nothing, and the local model stays in use until a key and consent are given", async () => {
      const { user, here, there } = await open();
      await user.click(place(/^build-linux/));
      const setKey = vi.spyOn(there, "setKey");
      const consent = vi.spyOn(there, "consent");
      const configure = vi.spyOn(there, "configure");
      const elsewhere = vi.spyOn(here, "consent");
      await user.click(button("Cloud"));
      expect(screen.queryByRole("dialog", { name: /^(?!Dictation$)/ })).toBeNull();
      expect(document.activeElement).toBe(button("Cloud"));
      expect(screen.getByText("No key yet. Add a key to use OpenAI.")).toBeTruthy();
      expect(screen.getByText("Not allowed")).toBeTruthy();
      const local =
        "Until OpenAI has a key and is allowed, the local model on build-linux is used.";
      line(local);
      await user.click(button("Add key"));
      const keyDialog = await screen.findByRole("dialog", { name: "Add the OpenAI key" });
      await user.type(within(keyDialog).getByLabelText("API key"), "dummy");
      await user.click(button("Save"));
      expect(setKey).toHaveBeenCalledExactlyOnceWith({ provider: "openai", key: "dummy" });
      const ask = await screen.findByRole("dialog", { name: "Send dictation to OpenAI?" });
      expect(ask.textContent).toContain(
        "build-linux sends your recorded audio and the terms of your word list to OpenAI to be transcribed, with the key saved on build-linux.",
      );
      line(local);
      await user.click(button("Allow"));
      expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "openai", given: true });
      line("Sound goes to build-linux, and from there to OpenAI.");
      expect(elsewhere).not.toHaveBeenCalled();
      expect(configure).not.toHaveBeenCalled();
    });
  });
});

describe("Cloud transcription", () => {
  const custom = "Custom (OpenAI-compatible)";
  const address = "https://example.test/v1";
  const viewed = () => screen.getByRole("combobox", { name: "Provider" });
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
    chooseSpeechUse("local", { cloud: true });
    const { user } = renderApp({ dictation });
    act(() => openSettings("dictation"));
    await dialog("Dictation");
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
      "When you dictate with OpenAI, this server sends your recorded audio and the terms of your word list to OpenAI to be transcribed, with the key saved on this server.",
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

  test("the provider shown first is the one with a key, and the detector reports its download progress and failure", async () => {
    const source = mock();
    await source.setKey({ provider: "xai", key: "dummy" });
    const cloud = sampleDictation().cloud!;
    await open(source);
    expect(viewed().textContent).toBe("xAI");
    expect(screen.getByText("Key saved on this server")).toBeTruthy();
    act(() =>
      source.update({
        cloud: { ...cloud, voiceDetection: { state: "downloading", received: 1, total: 4 } },
      }),
    );
    expect(screen.getByText(/Downloading 25%/)).toBeTruthy();
    act(() =>
      source.update({
        cloud: {
          ...cloud,
          voiceDetection: { state: "failed", message: "Detector\u0000 failed", code: "failed" },
        },
      }),
    );
    expect(screen.getByText(/Detector failed/).closest('[role="alert"]')).toBeTruthy();
  });

  test("the cloud group is absent on an older machine", async () => {
    const source = mock();
    source.update({ cloud: undefined });
    await open(source);
    expect(screen.queryByRole("combobox", { name: "Provider" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cloud" })).toBeNull();
    expect(screen.getByText("Sound goes to this server and no further.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Cohere Transcribe 2 Nano" })).toBeTruthy();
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
      expect(screen.getByText(/printable ASCII/)).toBeTruthy();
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

  test("model saves on blur, keeps refused text and sends only this provider", async () => {
    const { source, user } = await shown("groq");
    const configure = vi.spyOn(source, "configure");
    const field = input("Model");
    expect(field.value).toBe("whisper-large-v3-turbo");
    for (const value of ["", "a b", "a".repeat(201)]) {
      edit("Model", value);
      expect(field.value).toBe(value);
      expect(screen.getByText(/1 to 200/)).toBeTruthy();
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

  test("Custom waits for both successful replies and matching values before it can be allowed", async () => {
    const source = mock();
    const save = source.configure;
    const configure = vi.spyOn(source, "configure");
    const consent = vi.spyOn(source, "consent");
    const user = await open(source);
    await view(user, custom);
    expect(input("Model").value).toBe("");
    expect(input("Address").value).toBe("");
    expect(screen.getByText(/audio\/transcriptions/)).toBeTruthy();
    expect(blocked("Allow…")).toBe(true);
    edit("Address", "x".repeat(2049));
    expect(screen.getByText(/1 to 2,048/)).toBeTruthy();
    expect(configure).not.toHaveBeenCalled();
    source.failNext("That host was refused.");
    await act(async () => edit("Address", address));
    expect(input("Address").value).toBe(address);
    expect(screen.getByText("That host was refused.")).toBeTruthy();
    const gate = deferred<Outcome<void>>();
    configure.mockReturnValueOnce(gate.promise);
    edit("Address", address);
    await act(async () => edit("Model", "test:1"));
    expect(configure.mock.calls).toEqual([
      [{ customAddress: address }],
      [{ customAddress: address }],
      [{ cloudModels: { custom: "test:1" } }],
    ]);
    expect(blocked("Allow…")).toBe(true);
    await act(async () => gate.resolve(done()));
    expect(blocked("Allow…")).toBe(true);
    await act(async () => {
      await save({ customAddress: address });
    });
    expect(blocked("Allow…")).toBe(false);
    await user.click(button("Allow…"));
    const popup = await dialog("Send dictation to Custom?");
    expect(within(popup).getByText(address)).toBeTruthy();
    expect(popup.textContent).not.toContain("saved Custom key");
    await user.click(button("Allow"));
    expect(consent).toHaveBeenCalledExactlyOnceWith({ provider: "custom", given: true, address });
    expect(screen.getByText("Allowed")).toBeTruthy();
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
    for (const [failure, message] of [
      ["Cannot withdraw.", "Cannot withdraw."],
      ["\u0000\n\t", "Dictation failed."],
    ]) {
      source.failNext(failure!);
      await user.click(button("Withdraw"));
      expect(screen.getByText("Allowed")).toBeTruthy();
      expect(screen.getByText(message!).closest('[role="alert"]')).toBeTruthy();
    }
    await user.click(button("Withdraw"));
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(consent.mock.calls).toEqual(
      Array.from({ length: 3 }, () => [{ provider: "openai", given: false }]),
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

  test("the user can tab from the model to the key buttons and withdrawal and see a refused removal, and another client can change the provider list", async () => {
    const { source, user } = await shown();
    act(() => input("Model").focus());
    await user.tab();
    expect(document.activeElement).toBe(button("Add key"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(input("API key")));
    await user.keyboard("dummy{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button("Replace key")));
    await user.tab();
    expect(document.activeElement).toBe(button("Remove key"));
    source.failNext("dummy");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
    await user.tab();
    await user.keyboard("{Enter}");
    expect(screen.getByText("Could not remove the key.")).toBeTruthy();
    expect(screen.getByText(/^Key saved on /)).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(button("Remove key")));
    await user.tab();
    expect(document.activeElement).toBe(button("Withdraw"));
    const cloud = sampleDictation().cloud!;
    const providers = cloud.providers.filter((entry) => entry.id === "groq");
    act(() => source.update({ cloud: { ...cloud, providers } }));
    await user.click(viewed());
    expect(await screen.findByRole("option", { name: "Groq" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "OpenAI" })).toBeNull();
  });

  async function desktopPage(initial = sampleDictation()) {
    const fake = fakeServer(connectedState(1, "0", ["dictation"]));
    const source = createDictationServerSource(fake.server);
    const user = await open(source);
    await act(async () =>
      fake.replyTo("dictation.subscribe", { outcome: "result", connection: 1, result: initial }),
    );
    const changed = (state: typeof initial) =>
      fake.emit({ kind: "event", connection: 1, name: "dictation.changed", data: state });
    const reply = async (
      method: "dictation.configure" | "dictation.consent" | "dictation.setKey",
    ) => act(async () => fake.replyTo(method, { outcome: "result", connection: 1, result: {} }));
    return { fake, user, source, changed, reply };
  }

  function customState(customAddress = address, model = "old") {
    const state = sampleDictation();
    const cloud = state.cloud!;
    cloud.customAddress = customAddress;
    const entry = cloud.providers.find((item) => item.id === "custom")!;
    entry.model = model;
    entry.keySet = true;
    return state;
  }

  test("a machine switch while saving a key discards it even if the connection number is reused", async () => {
    const first = connectedState(1, "0", ["dictation"], "one");
    const fake = fakeServer(first);
    const source = createDictationServerSource(fake.server);
    const user = await open(source);
    const subscribe = async () =>
      act(async () =>
        fake.replyTo("dictation.subscribe", {
          outcome: "result",
          connection: 1,
          result: sampleDictation(),
        }),
      );
    await subscribe();
    await user.click(button("Add key"));
    const field = input("API key");
    const key = "dummy-only";
    fireEvent.change(field, { target: { value: key } });
    await user.click(button("Save"));
    expect(fake.requests[0]?.params).toEqual({ provider: "openai", key });
    act(() => fake.setState(connectedState(1, "0", ["dictation"], "two")));
    expect(field.value).toBe("");
    expect(screen.queryByLabelText("API key")).toBeNull();
    await subscribe();
    await act(async () =>
      fake.replyTo("dictation.setKey", { outcome: "error", code: "failed", message: key }),
    );
    expect(screen.queryByText("Could not save the key.")).toBeNull();
    expect(screen.getByText(/^No key yet\./)).toBeTruthy();
    expect(fake.waiting()).toEqual([]);
    expect(document.body.innerHTML.includes(key)).toBe(false);
    expect(JSON.stringify(localStorage).includes(key)).toBe(false);
    source.close();
  });

  test("a late Allow after a disconnect changes nothing on the next connection", async () => {
    const { fake, user, source } = await desktopPage();
    await user.click(button("Allow…"));
    await user.click(button("Allow"));
    expect(fake.waiting()).toEqual(["dictation.consent"]);
    act(() => fake.setState(connectedState(2, "0", ["dictation"])));
    await act(async () =>
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection: 2,
        result: sampleDictation(),
      }),
    );
    await act(async () =>
      fake.replyTo("dictation.consent", { outcome: "result", connection: 1, result: {} }),
    );
    expect(fake.waiting()).toEqual([]);
    expect(screen.getByText("Not allowed")).toBeTruthy();
    expect(blocked("Allow…")).toBe(false);
    source.close();
  });

  test("consent finishes on the same machine after leaving Dictation, and two Allows in one turn give it once", async () => {
    const { fake, user, reply, source } = await desktopPage();
    await user.click(button("Allow…"));
    const allow = button("Allow");
    act(() => {
      allow.click();
      allow.click();
    });
    expect(fake.waiting()).toEqual(["dictation.consent"]);
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", given: true });
    await user.click(button("General"));
    await dialog("General");
    await reply("dictation.consent");
    expect(fake.waiting()).toEqual([]);
    source.close();
  });

  test("an overtaken Address save displays the newest confirmed value and unlocks, and a matching state does not replace a save reply", async () => {
    const { source, user, changed, reply } = await desktopPage(customState());
    expect(viewed().textContent).toBe(custom);
    edit("Address", address + "/mine");
    act(() => {
      changed(customState(address + "/mine"));
      changed(customState(address + "/latest"));
    });
    await reply("dictation.configure");
    expect(input("Address").value).toBe(address + "/latest");
    expect(input("Address").readOnly).toBe(false);
    expect(blocked("Allow…")).toBe(false);
    edit("Address", address + "/next");
    act(() => changed(customState(address + "/next")));
    expect(blocked("Allow…")).toBe(true);
    await reply("dictation.configure");
    expect(blocked("Allow…")).toBe(false);
    await user.click(button("Allow…"));
    expect(await dialog("Send dictation to Custom?")).toBeTruthy();
    source.close();
  });

  test("an accepted key is gone before the request and stays out of the page and storage", async () => {
    const { source, user, fake, changed, reply } = await desktopPage();
    const secret = "dummy-private-key-180";
    await user.click(button("Add key"));
    const field = input("API key");
    const send = source.setKey;
    let cleared = false;
    source.setKey = (params) => {
      cleared = field.value === "";
      return send(params);
    };
    fireEvent.change(field, { target: { value: secret } });
    await user.click(button("Save"));
    expect(cleared).toBe(true);
    expect(fake.waiting()).toEqual(["dictation.setKey"]);
    expect(fake.requests[0]?.params).toStrictEqual({ provider: "openai", key: secret });
    const accepted = sampleDictation();
    accepted.cloud!.providers.find((entry) => entry.id === "openai")!.keySet = true;
    act(() => changed(accepted));
    await reply("dictation.setKey");
    expect(screen.getByText(/^Key saved on /)).toBeTruthy();
    expect(field.value).toBe("");
    await user.click(
      within(await dialog("Send dictation to OpenAI?")).getByRole("button", { name: "Cancel" }),
    );
    await user.click(button("Replace key"));
    expect(input("API key").value).toBe("");
    await user.click(button("Cancel"));
    for (const value of [
      document.body.innerHTML,
      JSON.stringify(localStorage),
      JSON.stringify(source.state()),
      JSON.stringify(fake.requests),
    ])
      expect(value.includes(secret)).toBe(false);
    source.close();
  });
});

describe("Word list page", () => {
  const mock = () => createMockDictationSource({ ticker: () => () => {} });
  const button = (name: string) => screen.getByRole("button", { name });
  const input = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
  const change = (name: string, value: string) =>
    fireEvent.change(input(name), { target: { value } });
  const select = () => screen.getByRole("combobox", { name: "Word list" });

  async function page(dictation = mock()) {
    const source = createMockSource({ projects: [project("p", "Example")], sessions: [] });
    const { user } = renderApp({ source, dictation });
    act(() => openSettings("word-list"));
    await screen.findByRole("dialog", { name: "Word list" });
    return { source, dictation, user };
  }

  test("choose a project, add, filter, edit and confirm deletion", async () => {
    const { user, dictation } = await page();
    expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
    expect(screen.getByText(/sample data/)).toBeTruthy();
    expect(input("Filter terms").value).toBe("");
    expect(screen.getAllByRole("row")).toHaveLength(13);
    change("Filter terms", "no such spelling");
    expect(screen.getByText("No matching terms.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    change("Filter terms", "");
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Example" }));
    expect(await screen.findByText("Example (0 of 500)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add term" })).toBeTruthy();
    const add = vi.spyOn(dictation, "addTerm");
    await user.click(button("Add term"));
    await waitFor(() => expect(document.activeElement).toBe(input("Term")));
    change("Term", "  Cafe\u0301   Name ");
    await user.click(button("Add spelling"));
    change("Heard as", "cafe, naym");
    await user.click(button("Add spelling"));
    await user.click(button("Remove spelling 2"));
    await user.click(button("Save"));
    expect(add).toHaveBeenCalledExactlyOnceWith({
      project: "p",
      term: "Café Name",
      heardAs: ["cafe, naym"],
    });
    expect(await screen.findByText("Example (1 of 500)")).toBeTruthy();
    await act(async () => {
      await dictation.addTerm({ project: "p", term: "Other", heardAs: [] });
    });
    expect(screen.getAllByRole("row")[1]?.textContent).toContain("OtherNone");
    change("Filter terms", "NAym");
    expect(screen.queryByText("Other")).toBeNull();
    expect(screen.getByText("Café Name")).toBeTruthy();
    change("Filter terms", "OTH");
    expect(screen.getByText("Other")).toBeTruthy();
    expect(screen.queryByText("Café Name")).toBeNull();
    change("Filter terms", "𐐀".repeat(65));
    expect(input("Filter terms").value).toBe("𐐀".repeat(64));
    change("Filter terms", "");
    await user.click(button("Edit Café Name"));
    expect(input("Heard as").value).toBe("cafe, naym");
    change("Term", "Renamed");
    await user.click(button("Save"));
    await user.click(await screen.findByRole("button", { name: "Delete Renamed" }));
    expect(screen.getByRole("dialog", { name: "Delete Renamed from Example?" })).toBeTruthy();
    await user.click(button("Delete"));
    await waitFor(() => expect(screen.queryByText("Renamed")).toBeNull());
    expect(screen.getByText("Example (1 of 500)")).toBeTruthy();
  });

  test("Escape and Cancel restore focus without adding, and a missing opener returns to the list", async () => {
    const { user, dictation } = await page();
    const opener = button("Add term");
    await user.click(opener);
    change("Term", "Unsent");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(opener));
    await user.click(opener);
    expect(input("Term").value).toBe("");
    await user.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(opener));
    const result = await act(() =>
      dictation.addTerm({ project: null, term: "Transient", heardAs: [] }),
    );
    if (!result.ok) throw Error("Missing test term");
    await user.click(button("Edit Transient"));
    await act(() => dictation.removeTerm({ id: result.value.id }));
    await user.click(button("Save"));
    expect(await screen.findByText("The term does not exist")).toBeTruthy();
    await user.click(button("Cancel"));
    await waitFor(() => expect(document.activeElement).toBe(select()));
  });

  test("reports conflicts, a concurrent full list and bounded write errors without repeat writes", async () => {
    const { user, dictation } = await page();
    await user.click(button("Add term"));
    change("Term", "whaleshark");
    await user.click(button("Save"));
    expect(screen.getByText("This term is already in this list")).toBeTruthy();
    change("Term", "whale shark");
    await user.click(button("Save"));
    expect(screen.getByText("Another term uses this spelling")).toBeTruthy();
    const pending = deferred<Outcome<WordListTerm>>();
    const write = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(pending.promise);
    await user.click(button("Save"));
    await user.click(button("Save"));
    expect(write).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(failed("full", "word_list_full")));
    expect(screen.getByText("This list is full. It holds 500 terms.")).toBeTruthy();
    dictation.failNext("🐋".repeat(301));
    await user.click(button("Save"));
    expect(screen.getByText("🐋".repeat(300))).toBeTruthy();
  });

  test("an old server offers retry instead of showing an empty list", async () => {
    const dictation = mock();
    const failure = failed<never>("Missing", "unknown_method");
    const refresh = vi.fn();
    vi.spyOn(dictation, "wordList").mockReturnValue({
      subscribe: () => () => {},
      snapshot: () => failure,
      refresh,
    });
    const { user } = await page(dictation);
    expect(screen.getByText("Update the server to use word lists.")).toBeTruthy();
    expect(screen.queryByText(/No terms yet/)).toBeNull();
    await user.click(button("Try again"));
    expect(refresh).toHaveBeenCalledOnce();
  });

  test("unavailable shows the reason and never reads a list", async () => {
    const dictation = mock();
    dictation.setUnavailable("not-connected");
    const read = vi.spyOn(dictation, "wordList");
    await page(dictation);
    expect(screen.getByText("Not connected")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Word list" })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  test("Projects opens the chosen machine's list using the server id", async () => {
    const workspace = createWorkspace({});
    const { user } = renderApp({ workspace });
    const machine = "000000000001";
    await machinesConnected(workspace.source, 2);
    const read = vi.spyOn(workspace.tools.get(machine)!.dictation, "wordList");
    const local = vi.spyOn(workspace.tools.get("local")!.dictation, "wordList");
    act(() => openSettings("projects"));
    await screen.findByRole("dialog", { name: "Projects" });
    const row = document.querySelector<HTMLElement>(`[data-project-id^="${machine}/"]`)!;
    await user.click(within(row).getByRole("button", { name: /^Actions for / }));
    await user.click(await screen.findByRole("menuitem", { name: "Word list" }));
    expect(
      await screen.findByText(/Personal terms are used in every dictation on build-linux/),
    ).toBeTruthy();
    const projectId = row.dataset.projectId!.slice(machine.length + 1);
    expect(read).toHaveBeenCalledExactlyOnceWith(projectId);
    const write = vi.spyOn(workspace.tools.get(machine)!.dictation, "addTerm");
    await user.click(button("Add term"));
    change("Term", "Remote");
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
    await user.click(await screen.findByRole("option", { name: "Personal" }));
    expect(read).toHaveBeenLastCalledWith(null);
    expect(local).not.toHaveBeenCalled();
  });

  test("loading does not claim a list is empty and a failed read retries", async () => {
    const dictation = mock();
    const subscribe = vi.fn(() => () => {});
    vi.spyOn(dictation, "wordList").mockReturnValueOnce({
      subscribe,
      snapshot: () => null,
      refresh: vi.fn(),
    });
    const { user } = await page(dictation);
    expect(screen.getByText("Loading word list…")).toBeTruthy();
    expect(screen.queryByText(/No terms yet/)).toBeNull();
    await user.click(select());
    dictation.failNext("Read refused.");
    await user.click(await screen.findByRole("option", { name: "Example" }));
    expect(await screen.findByText("Read refused.")).toBeTruthy();
    expect(screen.queryByText(/No terms yet/)).toBeNull();
    await user.click(button("Try again"));
    expect(await screen.findByRole("button", { name: "Add term" })).toBeTruthy();
  });

  test("a lost write is reported beside the refreshed list after reconnect", async () => {
    const connected = (id: number) => connectedState(id, "0.0.0", ["dictation"]);
    const fake = fakeServer(connected(1));
    const dictation = createDictationServerSource(fake.server);
    const { user } = renderApp({ dictation });
    act(() => openSettings("word-list"));
    async function load(connection: number) {
      await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
      await act(async () =>
        fake.replyTo("dictation.subscribe", {
          outcome: "result",
          connection,
          result: sampleDictation(),
        }),
      );
      await act(async () =>
        fake.replyTo("dictation.wordList", {
          outcome: "result",
          connection,
          result: { project: null, terms: [], limit: 500 },
        }),
      );
      expect(await screen.findByText("Personal (0 of 500)")).toBeTruthy();
    }
    await load(1);
    await user.click(button("Add term"));
    change("Term", "New");
    await user.click(button("Save"));
    act(() => fake.setState(connected(2)));
    await act(async () =>
      fake.replyTo("dictation.addTerm", { outcome: "failure", reason: "connection_lost" }),
    );
    await load(2);
    expect(screen.getByText(appFailures.connection_lost)).toBeTruthy();
    dictation.close();
  });

  test("validates the term and each spelling under its field, rejects multiline paste and stops at eight spellings", async () => {
    const { user, dictation } = await page();
    const add = vi.spyOn(dictation, "addTerm");
    await user.click(button("Add term"));
    await user.click(button("Add spelling"));
    await user.click(button("Save"));
    expect(screen.getAllByText(/Use 1 to 64 characters/)).toHaveLength(2);
    change("Term", "𐐀".repeat(65));
    change("Heard as", "%%%");
    expect(screen.getByText("Use 1 to 64 characters.")).toBeTruthy();
    expect(screen.getByText("Include a letter or decimal digit.")).toBeTruthy();
    change("Term", "ALPHA");
    change("Heard as", "alpha");
    expect(screen.getByText(/differs from the term/)).toBeTruthy();
    await user.click(input("Heard as"));
    await user.paste("more\nwords");
    expect(screen.getByText(/Remove control characters/)).toBeTruthy();
    expect(add).not.toHaveBeenCalled();
    change("Term", "𐐀".repeat(64));
    change("Heard as", "a b c d");
    for (let i = 1; i < 8; i++) await user.click(button("Add spelling"));
    expect(screen.getAllByRole("textbox", { name: "Heard as" })).toHaveLength(8);
    expect(button("Add spelling").hasAttribute("disabled")).toBe(true);
  });

  test("a write error stays on its own list, and removing the selected project closes its editor and drops the option", async () => {
    const { source, user, dictation } = await page();
    await user.click(button("Add term"));
    change("Term", "Pending");
    dictation.failNext("Declined");
    await user.click(button("Save"));
    await user.keyboard("{Escape}");
    expect(screen.getByText("Declined")).toBeTruthy();
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Example" }));
    expect(screen.queryByText("Declined")).toBeNull();
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Personal" }));
    await user.click(button("Dismiss"));
    expect(screen.queryByText("Declined")).toBeNull();
    await user.click(select());
    await user.click(await screen.findByRole("option", { name: "Example" }));
    await user.click(button("Add term"));
    change("Term", "Project only");
    act(() => source.remove({ projects: ["p"] }));
    expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Add term" })).toBeNull();
    await user.click(select());
    expect(await screen.findByRole("option", { name: "Personal" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Example" })).toBeNull();
  });

  test("reopening Add term cannot repeat an outstanding save", async () => {
    const { user, dictation } = await page();
    const pending = deferred<Outcome<WordListTerm>>();
    const write = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(pending.promise);
    await user.click(button("Add term"));
    change("Term", "Pending");
    await user.click(button("Save"));
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(button("Add term"));
    change("Term", "Pending");
    await user.click(button("Save"));
    expect(write).toHaveBeenCalledOnce();
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await act(async () => pending.resolve(failed("Try later")));
    expect(button("Save").hasAttribute("disabled")).toBe(false);
  });

  test("a write explains a known refusal even when the server message differs", async () => {
    const { user, dictation } = await page();
    const write = vi.spyOn(dictation, "addTerm");
    await user.click(button("Add term"));
    change("Term", "New");
    for (const [code, message] of [
      ["heard_as_taken", "Another term uses this spelling"],
      ["unknown_method", "Update the server to use word lists."],
    ]) {
      write.mockResolvedValueOnce(failed("opaque", code));
      await user.click(button("Save"));
      expect(screen.getByRole("alert").textContent).toBe(message);
    }
  });
});
