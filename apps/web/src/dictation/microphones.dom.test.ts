import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import {
  addMicrophone,
  maxMicrophones,
  microphoneIds,
  moveMicrophone,
  readMicrophones,
  removeMicrophone,
  renameMicrophones,
  usedMicrophone,
  useMicrophones,
} from "./microphones";

const key = "whaleshark.microphones";
const headset = { id: "headset", name: "Headset" };
const desk = { id: "desk", name: "Desk microphone" };
const camera = { id: "camera", name: "Camera" };

const store = (list: unknown) => localStorage.setItem(key, JSON.stringify(list));
const stored = () => JSON.parse(localStorage.getItem(key)!);
const choose = (id: string) => writeSavedSetting("dictation.microphone", id);

afterEach(() => {
  vi.restoreAllMocks();
});

describe("reading the order", () => {
  test("a choice from before the list is the first entry, without a name", () => {
    choose("headset");
    expect(readMicrophones()).toEqual([{ id: "headset", name: "" }]);
  });

  test("a first microphone that an older version chose goes before the others", () => {
    store([headset, desk]);
    choose("desk");
    expect(readMicrophones()).toEqual([desk, headset]);
    choose("new");
    expect(readMicrophones()).toEqual([{ id: "new", name: "" }, headset, desk]);
  });

  test("the order is empty after an older version went back to the system's default", () => {
    store([headset, desk]);
    choose("headset");
    expect(microphoneIds()).toEqual(["headset", "desk"]);
    choose("");
    expect(readMicrophones()).toEqual([]);
  });

  test.each(["{", "null", "7", '{"id":"desk","name":"Desk microphone"}'])(
    "only the first microphone is left of the content %s",
    (text) => {
      choose("headset");
      localStorage.setItem(key, text);
      expect(microphoneIds()).toEqual(["headset"]);
    },
  );

  test("entries that do not read or come twice are left out, and long names are cut", () => {
    choose("headset");
    const longest = "i".repeat(512);
    store([
      headset,
      null,
      "desk",
      { id: "", name: "Empty" },
      { id: `${longest}i`, name: "Too long" },
      { id: "nameless" },
      { id: 4, name: "Number" },
      { id: longest, name: "n".repeat(201) },
      desk,
      { ...desk, name: "Again" },
    ]);
    expect(readMicrophones()).toEqual([headset, { id: longest, name: "n".repeat(200) }, desk]);
  });

  test("at most 20 are read, with a first one that the list does not know", () => {
    store(Array.from({ length: 25 }, (_, index) => ({ id: `m${index}`, name: "" })));
    choose("headset");
    expect(microphoneIds()).toHaveLength(maxMicrophones);
    expect(microphoneIds().slice(0, 2)).toEqual(["headset", "m0"]);
  });
});

describe("changing the order", () => {
  test("adding, moving and removing keep the first one in the saved setting", () => {
    for (const entry of [headset, desk, camera, desk]) addMicrophone(entry);
    expect(stored()).toEqual([headset, desk, camera]);
    expect(readSavedSetting("dictation.microphone")).toBe("headset");
    moveMicrophone("camera", "headset");
    expect(stored()).toEqual([camera, headset, desk]);
    expect(readSavedSetting("dictation.microphone")).toBe("camera");
    moveMicrophone("camera", "desk");
    expect(stored()).toEqual([headset, desk, camera]);
    removeMicrophone("headset");
    expect(readSavedSetting("dictation.microphone")).toBe("desk");
    removeMicrophone("desk");
    removeMicrophone("camera");
    expect(stored()).toEqual([]);
    expect(readSavedSetting("dictation.microphone")).toBe("");
  });

  test("the list takes no more than 20", () => {
    for (let index = 0; index < 21; index++) addMicrophone({ id: `m${index}`, name: "" });
    expect(stored()).toHaveLength(20);
  });

  test("the names follow those that are connected, and nothing is written when none changed", () => {
    choose("headset");
    renameMicrophones([{ id: "headset", name: "New headset" }, desk]);
    expect(stored()).toEqual([{ id: "headset", name: "New headset" }]);
    const write = vi.spyOn(Storage.prototype, "setItem");
    renameMicrophones([{ id: "headset", name: "New headset" }]);
    renameMicrophones([]);
    expect(write).not.toHaveBeenCalled();
  });

  test("only the first one lasts when storage refuses", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    addMicrophone(headset);
    addMicrophone(desk);
    expect(readMicrophones()).toEqual([{ id: "headset", name: "" }]);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("Refused", "SecurityError");
    });
    expect(microphoneIds()).toEqual(["headset"]);
  });

  test("a change in another window is followed at once", () => {
    addMicrophone(headset);
    const { result, rerender } = renderHook(useMicrophones);
    const before = result.current;
    rerender();
    expect(result.current).toBe(before);
    store([headset, desk]);
    window.dispatchEvent(new StorageEvent("storage", { key }));
    rerender();
    expect(result.current).toEqual([headset, desk]);
  });
});

test.each([
  [["headset", "desk"], "headset"],
  [["desk"], "desk"],
  [["camera"], undefined],
  [[], undefined],
])("with %j connected, %s is used", (connected, used) => {
  expect(usedMicrophone(["headset", "desk"], connected)).toBe(used);
});
