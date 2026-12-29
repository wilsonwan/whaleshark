import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { addMicrophone, finishOngoing, type Microphone, startOngoing } from "../dictation";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { closeSettings } from "../shell";
import { deferred } from "../test/agents";
import { createMockDictationSource, createMockSource, openSettings, renderApp } from "../test/app";
import { voice } from "../test/sound";
import { observe } from "../update";

const headset = { id: "headset", name: "Headset" };
const desk = { id: "desk", name: "Desk microphone" };
const camera = { id: "camera", name: "Camera" };
type Input = typeof headset;

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const list = () => screen.getByRole("list", { name: "Microphones" });
const lines = () => within(list()).getAllByRole("listitem");
const texts = () => lines().map((line) => line.textContent);
const stored = () => JSON.parse(localStorage.getItem("whaleshark.microphones") ?? "null");
const allStored = () =>
  Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index)!;
    return [key, localStorage.getItem(key)];
  });
const first = () => readSavedSetting("dictation.microphone");

async function setup(connected: Input[] = [headset, desk]) {
  let present = connected;
  let refresh = () => {};
  let emit: (pcm: Int16Array) => void = () => {};
  let unplugged = () => {};
  const release = vi.fn(async () => {});
  const start = vi.fn<Microphone["start"]>(async (_devices, chunk, lost) => {
    emit = chunk;
    unplugged = lost;
    return release;
  });
  const inputs = vi.fn(async () => present.map(({ id, name }) => ({ value: id, label: name })));
  const dictation = createMockDictationSource({
    ticker: () => () => {},
    microphone: {
      start,
      inputs,
      watchInputs: (listener) => {
        refresh = listener;
        return () => {};
      },
    },
  });
  const source = createMockSource({ projects: [], sessions: [] });
  const begun = vi.spyOn(dictation, "begin");
  const sent = vi.spyOn(dictation, "audio");
  const uploaded = vi.spyOn(source, "uploadRecording");
  const { user } = renderApp({ dictation, source });
  act(() => openSettings("dictation"));
  await screen.findByRole("list", { name: "Microphones" });
  await act(async () => {});
  return {
    user,
    dictation,
    start,
    inputs,
    release,
    connect: (next: Input[]) =>
      act(async () => {
        present = next;
        refresh();
      }),
    hear: (pcm: Int16Array) => act(async () => emit(pcm)),
    unplug: () => act(async () => unplugged()),
    expectNothingSent: () => {
      expect(begun).not.toHaveBeenCalled();
      expect(sent).not.toHaveBeenCalled();
      expect(uploaded).not.toHaveBeenCalled();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the list of microphones", () => {
  test("is only the system's default at first, and microphones are added at the end", async () => {
    const { user } = await setup([
      { id: "default", name: "Default - Headset" },
      { id: "communications", name: "Communications - Headset" },
      headset,
      desk,
    ]);
    expect(texts()).toEqual(["System defaultIn use"]);
    await user.click(button("Add"));
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual([
      "Headset",
      "Desk microphone",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Desk microphone" }));
    await user.click(button("Add"));
    await user.click(await screen.findByRole("menuitem", { name: "Headset" }));
    expect(texts()).toEqual(["Desk microphoneIn use", "Headset", "System default"]);
    expect(stored()).toEqual([desk, headset]);
    expect(first()).toBe("desk");
    await user.click(button("Add"));
    const none = await screen.findByRole("menuitem", { name: "No other microphones found" });
    expect(none.getAttribute("aria-disabled")).toBe("true");
  });

  test("keys on the grip move a microphone, keep the focus and say the new place", async () => {
    addMicrophone(headset);
    addMicrophone(desk);
    const { user } = await setup();
    button("Move Desk microphone, 2 of 2").focus();
    await user.keyboard("{ArrowDown}{ArrowUp}");
    expect(texts()).toEqual(["Desk microphoneIn use", "Headset", "System default"]);
    expect(document.activeElement).toBe(button("Move Desk microphone, 1 of 2"));
    expect(screen.getByText("Desk microphone is now 1 of 2.").getAttribute("aria-live")).toBe(
      "polite",
    );
    expect(stored()).toEqual([desk, headset]);
    expect(first()).toBe("desk");
  });

  test("a microphone dragged below the system's default stops above it", async () => {
    addMicrophone(headset);
    addMicrophone(desk);
    await setup();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return new DOMRect(0, Math.max([...list().children].indexOf(this), 0) * 32, 400, 32);
    });
    fireEvent.pointerDown(button("Move Headset, 1 of 2"), { button: 0, clientY: 10 });
    fireEvent.pointerMove(window, { clientY: 300 });
    fireEvent.pointerUp(window);
    expect(stored()).toEqual([desk, headset]);
    expect(texts().at(-1)).toBe("System default");
  });

  test("removing moves the focus to the next one, the one before, and then to Add", async () => {
    for (const entry of [headset, desk, camera]) addMicrophone(entry);
    const { user } = await setup();
    await user.click(button("Remove Desk microphone"));
    expect(document.activeElement).toBe(button("Remove Camera"));
    await user.click(button("Remove Camera"));
    expect(document.activeElement).toBe(button("Remove Headset"));
    expect(stored()).toEqual([headset]);
    await user.click(button("Remove Headset"));
    expect(document.activeElement).toBe(button("Add"));
    expect(texts()).toEqual(["System defaultIn use"]);
    expect(stored()).toEqual([]);
    expect(first()).toBe("");
  });

  test("In use follows what is plugged in", async () => {
    addMicrophone(headset);
    addMicrophone(desk);
    const { connect } = await setup();
    expect(texts()).toEqual(["HeadsetIn use", "Desk microphone", "System default"]);
    await connect([desk]);
    expect(texts()).toEqual(["HeadsetNot connected", "Desk microphoneIn use", "System default"]);
    await connect([camera]);
    expect(texts()).toEqual([
      "HeadsetNot connected",
      "Desk microphoneNot connected",
      "System defaultIn use",
    ]);
    await connect([headset, desk]);
    expect(texts()).toEqual(["HeadsetIn use", "Desk microphone", "System default"]);
  });

  test("no line has a mark while the browser gives no names", async () => {
    addMicrophone(headset);
    await setup([]);
    expect(texts()).toEqual(["Headset", "System default"]);
  });

  test("a choice from before the list has no name until it is connected, and names follow", async () => {
    writeSavedSetting("dictation.microphone", "headset");
    const { connect } = await setup([desk]);
    expect(texts()[0]).toBe("Unknown microphoneNot connected");
    await connect([headset]);
    expect(stored()).toEqual([headset]);
    await connect([{ id: "headset", name: "Renamed headset" }]);
    await connect([desk]);
    expect(texts()[0]).toBe("Renamed headsetNot connected");
    expect(within(list()).getByTitle("Renamed headset")).toBeTruthy();
  });

  test("Add is off with 20 in the list", async () => {
    for (let index = 0; index < 20; index++) addMicrophone({ id: `m${index}`, name: `M${index}` });
    await setup();
    expect(button("Add").disabled).toBe(true);
  });

  test("both rows are there when dictation is not available", async () => {
    const { dictation } = await setup();
    act(() => dictation.setUnavailable("no-dictation"));
    expect(list()).toBeTruthy();
    expect(button("Record")).toBeTruthy();
  });
});

describe("the microphone test", () => {
  let players: { src: string; onended?: () => void; onerror?: () => void; pause: () => void }[];
  let playing: () => Promise<void>;
  let recordings: Blob[];
  const revoked = vi.fn();
  const busy = vi.fn(() => true);

  beforeEach(() => {
    players = [];
    recordings = [];
    playing = async () => {};
    revoked.mockClear();
    busy.mockClear();
    vi.stubGlobal(
      "Audio",
      class {
        src: string;
        constructor(src: string) {
          this.src = src;
          players.push(this);
        }
        pause = vi.fn();
        play = () => playing();
      },
    );
    vi.spyOn(URL, "createObjectURL").mockImplementation((made) => {
      recordings.push(made as Blob);
      return `blob:${recordings.length}`;
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(revoked);
  });

  const click = (name: string) => act(async () => fireEvent.click(button(name)));
  const alerts = () =>
    screen
      .queryAllByRole("alert")
      .map((alert) => alert.textContent)
      .join("");
  const secondsOf = (blob: Blob) => (blob.size - 44) / 2 / 16_000;

  async function testing() {
    const app = await setup();
    const kept = allStored();
    await click("Record");
    return {
      ...app,
      expectOver: (played: number) => {
        app.expectNothingSent();
        expect(app.release).toHaveBeenCalledOnce();
        expect(app.start.mock.calls[0]![3].aborted).toBe(true);
        expect(players).toHaveLength(played);
        expect(revoked.mock.calls).toEqual(players.map(({ src }) => [src]));
        for (const { pause } of players) expect(pause).toHaveBeenCalled();
        expect(allStored()).toEqual(kept);
      },
    };
  }

  test("records with the order, plays after the microphone is let go, and forgets it at the end", async () => {
    addMicrophone(headset);
    addMicrophone(desk);
    const { start, inputs, release, hear, expectOver } = await testing();
    expect(start.mock.calls[0]![0]).toEqual(["headset", "desk"]);
    expect(inputs).toHaveBeenCalledTimes(2);
    expect(screen.getByText("10 s left").closest("[aria-live]")).toBeNull();
    expect(screen.getByText("Recording").closest("[aria-live]")).toBeTruthy();
    expect(document.querySelector("[data-sound-bars]")).toBeTruthy();
    await hear(voice(1500));
    expect(screen.getByText("9 s left")).toBeTruthy();
    const drained = deferred<void>();
    release.mockReturnValue(drained.promise);
    button("Stop").focus();
    await click("Stop");
    expect(release).toHaveBeenCalledOnce();
    expect(players).toHaveLength(0);
    await hear(voice(500));
    await act(async () => drained.resolve());
    expect(screen.getByText("Playing").getAttribute("aria-live")).toBe("polite");
    expect(secondsOf(recordings[0]!)).toBe(2);
    expect(document.activeElement).toBe(button("Stop"));
    act(() => players[0]!.onended?.());
    expect(document.activeElement).toBe(button("Record"));
    expect(screen.getByText(/^Records up to 10 seconds/)).toBeTruthy();
    expectOver(1);
  });

  test("Stop ends the playback", async () => {
    const { hear, expectOver } = await testing();
    await hear(voice(200));
    await click("Stop");
    await click("Stop");
    button("Record");
    expectOver(1);
  });

  test("ends by itself after 10 seconds of sound and cuts the rest", async () => {
    const { hear, expectOver } = await testing();
    await hear(voice(9900));
    expect(screen.getByText("1 s left")).toBeTruthy();
    await hear(voice(200));
    expect(screen.getByText("Playing")).toBeTruthy();
    expect(secondsOf(recordings[0]!)).toBe(10);
    act(() => players[0]!.onended?.());
    expectOver(1);
  });

  test.each([[new Int16Array(3200)], [new Int16Array(0)]])(
    "silence is not played",
    async (silence) => {
      const { hear, expectOver } = await testing();
      await hear(silence);
      await click("Stop");
      expect(alerts()).toBe("No sound from the microphone. Is it muted?");
      button("Record");
      expectOver(0);
    },
  );

  test("says after five seconds that nothing is heard", async () => {
    await setup();
    vi.useFakeTimers();
    await click("Record");
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByText("No sound from the microphone. Is it muted?")).toBeTruthy();
    button("Stop");
  });

  test("a blocked microphone gives the reason, and the next press tries again", async () => {
    const { start, expectNothingSent } = await setup();
    start.mockRejectedValueOnce(new DOMException("No", "NotAllowedError"));
    await click("Record");
    expect(alerts()).toMatch(/^The microphone is blocked\./);
    expect(start.mock.calls[0]![3].aborted).toBe(true);
    expectNothingSent();
    await click("Record");
    expect(alerts()).toBe("");
    button("Stop");
  });

  test("an unplugged microphone ends it, and nothing is played", async () => {
    const { hear, unplug, expectOver } = await testing();
    await hear(voice(200));
    await unplug();
    expect(alerts()).toBe("The microphone stopped.");
    expectOver(0);
  });

  test("a playback that fails says so", async () => {
    playing = () => Promise.reject(new Error("No"));
    const { hear, expectOver } = await testing();
    await hear(voice(200));
    await click("Stop");
    expect(alerts()).toBe("The recording could not be played.");
    expectOver(1);
  });

  test("Stop while the microphone opens goes back and lets it go once it is open", async () => {
    const { start, release, expectNothingSent } = await setup();
    const opening = deferred<() => Promise<void>>();
    start.mockReturnValueOnce(opening.promise);
    await click("Record");
    await click("Stop");
    button("Record");
    expect(start.mock.calls[0]![3].aborted).toBe(true);
    await act(async () => opening.resolve(release));
    expect(release).toHaveBeenCalledOnce();
    button("Record");
    expect(players).toHaveLength(0);
    expectNothingSent();
  });

  const leaving = {
    "another page": () => openSettings("general"),
    "Settings closed": () => closeSettings(),
    "another dictation": () => startOngoing({ finish: () => {} }).end(),
    "a voice conversation": () => void finishOngoing(),
  };
  describe.each(Object.entries(leaving))("%s", (_, leave) => {
    test("ends the recording and plays nothing", async () => {
      const { hear, expectOver } = await testing();
      await hear(voice(200));
      await act(async () => leave());
      expectOver(0);
    });

    test("ends the playback", async () => {
      const { hear, expectOver } = await testing();
      await hear(voice(200));
      await click("Stop");
      await act(async () => leave());
      await waitFor(() => expect(screen.queryByRole("button", { name: "Stop" })).toBeNull());
      expectOver(1);
    });
  });

  test("ends another dictation when it begins, and holds off a restart until it is over", async () => {
    const { hear } = await setup();
    const unobserve = observe({
      busy,
      onChange: () => () => {},
      state: async () => undefined,
    } as never);
    const finish = vi.fn(() => other.end());
    const other = startOngoing({ finish });
    await click("Record");
    expect(finish).toHaveBeenCalledOnce();
    await hear(voice(200));
    await click("Stop");
    expect(busy.mock.calls).toEqual([["dictation", true]]);
    act(() => players[0]!.onended?.());
    expect(busy.mock.calls.at(-1)).toEqual(["dictation", false]);
    unobserve?.();
  });
});
