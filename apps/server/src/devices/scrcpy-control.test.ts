import { deviceKeys, type DeviceInput } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { controlMessage } from "./scrcpy-control.ts";

const size = { width: 576, height: 1280 };
const written = (input: Exclude<DeviceInput, { type: "rotate" }>) =>
  controlMessage(input, size).toString("hex");

test("a touch is at its place in the video, and has pressure while the finger is down", () => {
  const touch = { type: "touch", phase: "down", finger: 3, x: 0.5, y: 1 } as const;
  const place = "00000120" + "000004ff" + "0240" + "0500";
  expect(written(touch)).toBe(`0200${"3".padStart(16, "0")}${place}ffff${"0".repeat(16)}`);
  expect(written({ ...touch, phase: "up" })).toBe(
    `0201${"3".padStart(16, "0")}${place}0000${"0".repeat(16)}`,
  );
});

test("a scroll goes to the end of the page where Android counts to its start", () => {
  const scroll = { type: "scroll", x: 0, y: 0, right: 1, down: 16 } as const;
  expect(written(scroll)).toBe(
    "03" + "00000000" + "00000000" + "02400500" + "0800" + "8000" + "0".repeat(8),
  );
  expect(written({ ...scroll, down: -16 })).toContain("08007fff");
});

test("a key is pressed and let go, and every key has a code", () => {
  const press = (action: string) => `00${action}00000004${"0".repeat(16)}`;
  expect(written({ type: "key", key: "back" })).toBe(press("00") + press("01"));
  const codes = deviceKeys.map((key) => written({ type: "key", key }));
  expect(new Set(codes).size).toBe(deviceKeys.length);
});

test("plain text is typed, and any other text is pasted", () => {
  expect(written({ type: "text", text: "Oat" })).toBe("01" + "00000003" + "4f6174");
  expect(written({ type: "text", text: "ü" })).toBe(`09${"0".repeat(16)}01` + "00000002" + "c3bc");
  expect(written({ type: "text", text: "a".repeat(301) }).startsWith("09")).toBe(true);
});
