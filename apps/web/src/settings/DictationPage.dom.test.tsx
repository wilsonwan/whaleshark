import { dictationChangedSchema } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { ModelDownload } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  createMockDictationSource,
  sampleDictation,
  ticksPerDownload,
  type MockDictationSource,
} from "../dictation/mock-source";
import { readSpeechChoices } from "../dictation/place";
import { createDictationServerSource } from "../dictation/server-source";
import { shortcutModeKey } from "../dictation/shortcut-mode";
import type { UnavailableReason } from "../dictation/source";
import { createWorkspace } from "../machines/workspace";
import { deferred } from "../test/agents";
import { appFailures, failed, type Outcome } from "../sessions/project-actions";
import { createServerSource } from "../sessions/server-source";
import { closeSettings, openSettings } from "../shell/overlays";
import { renderApp } from "../test/app";
import { hoverForTooltip } from "../test/tooltip";
import { machinesConnected } from "../test/connections";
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
      expect(screen.getByRole("radio", { name: cohere }).getAttribute("aria-checked")).toBe("true"),
    );
    await user.click(screen.getByRole("radio", { name: qwen }));
    await waitFor(() =>
      expect(screen.getByRole("radio", { name: qwen }).getAttribute("aria-checked")).toBe("true"),
    );
    expect(configure.mock.calls).toEqual([[{ model: "cohere-2" }], [{ model: "qwen3-asr-0.6b" }]]);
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
  const voice = (engines = true) => createMockDictationSource({ ticker: () => () => {}, engines });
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
    const local = "Until OpenAI has a key and is allowed, the local model on build-linux is used.";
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
