import { expect, test } from "vite-plus/test";
import { decodeDeviceAnswer } from "./devices.ts";
import {
  decodeDeviceInput,
  decodeDesktopInput,
  encodeDesktopInput,
  deviceKeys,
  encodeDeviceInput,
  maxDeviceTextBytes,
  type DeviceInput,
} from "./device-input.ts";

const inputs: DeviceInput[] = [
  { type: "touch", phase: "down", finger: 0, x: 0, y: 1 },
  { type: "touch", phase: "cancel", finger: 9, x: 1, y: 0 },
  { type: "scroll", x: 1, y: 0, right: -0.5, down: 16 },
  ...deviceKeys.map((key) => ({ type: "key", key }) as const),
  { type: "text", text: "Grüße 🍋" },
  { type: "rotate" },
];

test("what a person does comes back as it was", () => {
  for (const input of inputs) expect(decodeDeviceInput(encodeDeviceInput(input))).toEqual(input);
});

test("a server without this takes none of it for an answer", () => {
  for (const input of inputs) expect(decodeDeviceAnswer(encodeDeviceInput(input))).toBeUndefined();
});

test("places and steps stay inside what a screen has", () => {
  const touch = { type: "touch", phase: "move", finger: 1, x: -3, y: 1.5 } as const;
  expect(decodeDeviceInput(encodeDeviceInput(touch))).toEqual({ ...touch, x: 0, y: 1 });
  const scroll = { type: "scroll", x: 0, y: 0, right: 900, down: -900 } as const;
  expect(decodeDeviceInput(encodeDeviceInput(scroll))).toEqual({ ...scroll, right: 16, down: -16 });
  expect(decodeDeviceInput(Uint8Array.of(4, 0, 0, 0, 0, 0x7f, 0xff, 0x80, 0))).toMatchObject({
    right: 16,
    down: -16,
  });
});

test("what is cut, unknown or too long is refused", () => {
  const touch = encodeDeviceInput(inputs[0]!);
  const refused = [
    [],
    [99],
    [5],
    [5, 200],
    [6],
    [4, 0, 0],
    [...touch.subarray(0, 6)],
    [3, 7, 0, 0, 0, 0, 0],
    [3, 0, 10, 0, 0, 0, 0],
  ];
  for (const bytes of refused) expect(decodeDeviceInput(Uint8Array.from(bytes))).toBeUndefined();
  const long = new Uint8Array(maxDeviceTextBytes + 2).fill(0x61);
  long[0] = 6;
  expect(decodeDeviceInput(long)).toBeUndefined();
  expect(() => encodeDeviceInput({ type: "text", text: "a".repeat(20_000) })).toThrow(RangeError);
});

test("desktop frames are separate from ordinary input and confirmations", () => {
  for (const input of [
    { type: "keysym", keysym: 0xffe1, down: true },
    { type: "keysym", keysym: 0x100ffff, down: false },
    { type: "pointer", x: 1, y: 0, buttons: 31 },
  ] as const) {
    const bytes = encodeDesktopInput(input);
    expect(decodeDesktopInput(bytes)).toEqual(input);
    expect(decodeDesktopInput(bytes.subarray(0, 5))).toBeUndefined();
    expect(decodeDeviceAnswer(bytes)).toBeUndefined();
    expect(decodeDeviceInput(bytes)).toBeUndefined();
  }
  expect(decodeDesktopInput(Uint8Array.of(8, 32, 0, 0, 0, 0))).toBeUndefined();
  expect(decodeDesktopInput(Uint8Array.of(9, 2, 0, 0, 0, 1))).toBeUndefined();
});
