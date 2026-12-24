import { fireEvent } from "@testing-library/react";
import { maxDeviceTextBytes, type DeviceInput } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { listenToPerson } from "./input";

let screen: HTMLElement;
let field: HTMLTextAreaElement;
let seen: DeviceInput[];
let stop: () => void;

beforeEach(() => {
  screen = document.createElement("div");
  field = document.createElement("textarea");
  document.body.append(screen, field);
  screen.setPointerCapture = vi.fn();
  screen.getBoundingClientRect = () => new DOMRect(100, 50, 200, 400);
  seen = [];
  stop = listenToPerson(screen, field, (input) => seen.push(input));
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
});

const at = (pointerId: number, clientX: number, clientY: number, button = 0) => ({
  pointerId,
  clientX,
  clientY,
  button,
});
const write = (text: string, isComposing = false) => {
  field.value = text;
  fireEvent.input(field, { isComposing });
};

test("a press is a finger at its place, and gives the keyboard to the device", () => {
  fireEvent.pointerMove(screen, at(1, 150, 150));
  fireEvent.pointerDown(screen, at(1, 150, 150, 2));
  expect(seen).toEqual([]);
  fireEvent.pointerDown(screen, at(1, 150, 150));
  fireEvent.pointerMove(screen, at(1, 200, 250));
  fireEvent.pointerUp(screen, at(1, 200, 250));
  fireEvent.pointerMove(screen, at(1, 200, 250));
  expect(seen).toEqual([
    { type: "touch", phase: "down", finger: 0, x: 0.25, y: 0.25 },
    { type: "touch", phase: "move", finger: 0, x: 0.5, y: 0.5 },
    { type: "touch", phase: "up", finger: 0, x: 0.5, y: 0.5 },
  ]);
  expect(document.activeElement).toBe(field);
});

test("two pointers are two fingers, and a free number is used again", () => {
  fireEvent.pointerDown(screen, at(7, 100, 50));
  fireEvent.pointerDown(screen, at(9, 100, 50));
  fireEvent.pointerCancel(screen, at(7, 100, 50));
  fireEvent.pointerDown(screen, at(8, 100, 50));
  expect(seen.map((input) => input.type === "touch" && [input.phase, input.finger])).toEqual([
    ["down", 0],
    ["down", 1],
    ["cancel", 0],
    ["down", 0],
  ]);
});

test("the wheel scrolls in steps, and zooming stays with the app", () => {
  const place = { clientX: 200, clientY: 250 };
  fireEvent.wheel(screen, { ...place, deltaY: 100, ctrlKey: true });
  fireEvent.wheel(screen, { ...place, deltaY: 50 });
  fireEvent.wheel(screen, { ...place, deltaX: -3, deltaMode: WheelEvent.DOM_DELTA_LINE });
  expect(seen).toEqual([
    { type: "scroll", x: 0.5, y: 0.5, right: 0, down: 0.5 },
    { type: "scroll", x: 0.5, y: 0.5, right: -1, down: 0 },
  ]);
});

test("keys go to the device, but Tab and shortcuts stay with the app", () => {
  const app = vi.fn();
  document.body.addEventListener("keydown", app);
  for (const key of ["Escape", "Backspace", "a"]) fireEvent.keyDown(field, { key });
  expect(app).not.toHaveBeenCalled();
  fireEvent.keyDown(field, { key: "Tab" });
  fireEvent.keyDown(field, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  expect(app).toHaveBeenCalledTimes(3);
  document.body.removeEventListener("keydown", app);
  expect(seen).toEqual([
    { type: "key", key: "back" },
    { type: "key", key: "backspace" },
  ]);
});

test("text goes when it is written, and a composed word when it is whole", () => {
  write("h");
  write("にほ", true);
  field.value = "日本";
  fireEvent.compositionEnd(field);
  expect(seen).toEqual([
    { type: "text", text: "h" },
    { type: "text", text: "日本" },
  ]);
  expect(field.value).toBe("");
});

test("a long text goes in pieces that fit, and no character is cut", () => {
  const text = "a" + "🍋".repeat(maxDeviceTextBytes / 2);
  write(text);
  const pieces = seen.map((input) => (input.type === "text" ? input.text : ""));
  expect(pieces.join("")).toBe(text);
  for (const piece of pieces) {
    expect(new TextEncoder().encode(piece).length).toBeLessThanOrEqual(maxDeviceTextBytes);
    expect(piece).not.toMatch(/\p{Surrogate}/u);
  }
});

test("nothing goes to the device after the end", () => {
  stop();
  fireEvent.pointerDown(screen, at(1, 150, 150));
  write("a");
  expect(seen).toEqual([]);
});
