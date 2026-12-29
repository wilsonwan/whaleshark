import type { PairedPhone, PhoneByHand } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { phoneRows, type PhonesAt } from "./phone-rows";

const [pixel, fold] = ["pixel-key", "fold-key"];

const listed = (name: string, more: Partial<PairedPhone> = {}): PairedPhone => ({
  id: name,
  name,
  addedAt: 1,
  lastConnectedAt: null,
  connected: false,
  ...more,
});

const at = (
  name: string,
  phones: readonly PairedPhone[],
  byHand: readonly PhoneByHand[] = [],
): PhonesAt => ({ id: name, name, phones, byHand });

const shown = (computers: readonly PhonesAt[]) =>
  phoneRows(computers).map(({ name, connectedTo, places }) => ({
    name,
    connectedTo,
    at: places.map(({ computer }) => computer.name),
  }));

test("the key makes it one phone, whatever its names are", () => {
  const rows = shown([
    at("mars", [listed("Pixel 11", { key: pixel, connected: true })]),
    at("neptune", [listed("My phone", { key: pixel }), listed("Pixel 11", { key: fold })]),
    at("venus", [], [{ id: 1, name: "Pixel", key: pixel }]),
  ]);
  expect(rows).toEqual([
    { name: "Pixel 11", connectedTo: ["mars", "venus"], at: ["mars", "neptune", "venus"] },
    { name: "Pixel 11", connectedTo: [], at: ["neptune"] },
  ]);
});

test("a phone without a key has a row for each computer", () => {
  const byHand = [{ id: 1, name: "Pixel 11" }];
  expect(shown([at("mars", [], byHand), at("neptune", [], byHand)])).toEqual([
    { name: "Pixel 11", connectedTo: ["mars"], at: ["mars"] },
    { name: "Pixel 11", connectedTo: ["neptune"], at: ["neptune"] },
  ]);
});

test("a phone with two lines on one computer is there once, by the name of the listed one", () => {
  const rows = phoneRows([
    at("mars", [listed("Pixel 11", { key: pixel })], [{ id: 1, name: "Other", key: pixel }]),
  ]);
  expect(rows).toMatchObject([
    {
      name: "Pixel 11",
      connectedTo: ["mars"],
      places: [{ listed: { name: "Pixel 11" }, byHand: { id: 1 } }],
    },
  ]);
});

test("an older server gets no marker, and a known local key cannot be removed", () => {
  const rows = phoneRows([
    {
      ...at("mars", [listed("Here", { key: pixel }), listed("There", { key: fold })]),
      legacyKey: pixel,
    },
    { ...at("venus", [listed("Here", { key: pixel })]), currentId: "Here" },
  ]);
  expect(rows).toMatchObject([
    {
      name: "Here",
      places: [
        { current: false, removable: false },
        { current: true, removable: false },
      ],
    },
    { name: "There", places: [{ current: false, removable: true }] },
  ]);
});

test("a live pairing that may belong to this desktop is protected when the old server lacks a key", () => {
  const live = listed("Desk", { connected: true });
  const places = phoneRows([
    { ...at("mars", [live]), legacyKey: pixel },
    { ...at("venus", [live]), currentId: null },
    { ...at("earth", [{ ...live, connected: false }]), legacyKey: pixel },
    { ...at("mercury", [{ ...live, key: fold }]), legacyKey: null },
  ]).flatMap((entry) => entry.places);
  expect(places).toHaveLength(4);
  expect(places.every((place) => !place.current)).toBe(true);
  expect(places.filter((place) => place.removable).map((place) => place.computer.name)).toEqual([
    "venus",
    "earth",
  ]);
});

test("computers connected by hand stay out of the connected phone summary", () => {
  const [computer] = phoneRows([at("mars", [], [{ id: 1, name: "Desk", device: "computer" }])]);
  expect(computer).toMatchObject({ device: "computer", connectedTo: ["mars"] });
  expect(computer?.places[0]?.removable).toBeFalsy();
});

test("connected phones come first, then the one that connected last", () => {
  const rows = phoneRows([
    at(
      "mars",
      [
        listed("Never"),
        listed("Before", { lastConnectedAt: 5 }),
        listed("Lately", { lastConnectedAt: 9 }),
        listed("Now", { lastConnectedAt: 2, connected: true }),
      ],
      [{ id: 1, name: "By hand" }],
    ),
  ]);
  expect(rows.map(({ name }) => name)).toEqual(["Now", "By hand", "Lately", "Before", "Never"]);
});
