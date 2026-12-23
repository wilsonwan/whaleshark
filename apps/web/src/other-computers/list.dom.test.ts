import { computerSettingName, type ListedComputer } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { ownKept as kept, readSavedSetting, writeSavedSetting } from "../saved-settings";
import { createComputerList } from "./list";

const kiln: ListedComputer = {
  id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
  name: "Kiln",
  user: "ada",
  addresses: [{ address: "192.0.2.7", port: 22 }],
  hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
};
const lathe = { ...kiln, id: "2f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10", name: "Lathe" };

function setup() {
  localStorage.clear();
  const list = createComputerList(kept, () => readSavedSetting("sameEverywhere"));
  const names = () => list.entries().map(({ name }) => name);
  return { list, names, stampOf: () => kept.get(computerSettingName(kiln.id))?.stamp };
}

test("keeps what a computer says, by name, and stamps only a change", () => {
  const { list, names, stampOf } = setup();
  let changes = 0;
  list.subscribe(() => changes++);
  list.saw(lathe);
  list.saw(kiln);
  expect(names()).toEqual(["Kiln", "Lathe"]);
  expect(changes).toBe(2);
  const before = stampOf();
  list.saw({ ...kiln });
  expect(stampOf()).toEqual(before);
  list.saw({ ...kiln, name: "Oven" });
  expect(stampOf()).not.toEqual(before);
  expect(names()).toEqual(["Lathe", "Oven"]);
});

test("one that was forgotten comes back only when the person connects to it anew", () => {
  const { list, names } = setup();
  list.saw(kiln);
  list.forget(kiln.id);
  expect(names()).toEqual([]);
  list.saw(kiln);
  expect(names()).toEqual([]);
  list.saw(kiln, true);
  expect(names()).toEqual(["Kiln"]);
});

test("hiding stays on this device", () => {
  const { list, names } = setup();
  list.saw(kiln);
  list.hide(kiln.id);
  expect(names()).toEqual([]);
  expect(kept.get("computers.hidden")).toEqual({ value: [kiln.id] });
  list.show(kiln.id);
  expect(names()).toEqual(["Kiln"]);
});

test("a device that shares nothing neither shows the list nor adds to it", () => {
  const { list, names } = setup();
  list.saw(kiln);
  writeSavedSetting("sameEverywhere", false);
  expect(names()).toEqual([]);
  list.saw(lathe);
  writeSavedSetting("sameEverywhere", true);
  expect(names()).toEqual(["Kiln"]);
});

test("leaves out what is not a computer, or says another id than its name", () => {
  const { names } = setup();
  kept.write(computerSettingName(kiln.id), lathe);
  kept.write(computerSettingName(lathe.id), { ...lathe, user: "-x" });
  expect(names()).toEqual([]);
});
