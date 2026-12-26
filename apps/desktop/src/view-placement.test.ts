import type { Input } from "electron";
import { expect, test } from "vite-plus/test";
import { claimed, clipped } from "./view-placement";

const binding = (key: string, code: string, shift = false) => ({
  key,
  code,
  ctrl: true,
  alt: false,
  shift,
});
const press = (key: string, code: string, shift: boolean) =>
  ({ type: "keyDown", key, code, control: true, shift, alt: false, meta: false }) as Input;

test("a sign that a keyboard gives only with Shift is kept like the sign alone, unless it has a shortcut with Shift", () => {
  const bindings = [
    binding("/", "Slash"),
    binding("`", "Backquote"),
    binding("`", "Backquote", true),
    binding("b", "KeyB"),
    binding("1", "Digit1"),
  ];
  expect(claimed(press("/", "Slash", false), bindings)).toBe(0);
  expect(claimed(press("/", "Digit7", true), bindings)).toBe(0);
  expect(claimed(press("`", "Equal", true), bindings)).toBe(2);
  expect(claimed(press("?", "Slash", true), bindings)).toBeUndefined();
  expect(claimed(press("B", "KeyB", true), bindings)).toBeUndefined();
  expect(claimed(press("1", "Digit1", true), bindings)).toBeUndefined();
});

test("a view has an even size within its place", () => {
  const place = { x: 1, y: 2, width: 891, height: 761 };
  expect(clipped(place, 1, [1000, 1000])).toEqual({ ...place, width: 890, height: 760 });
  expect(clipped({ ...place, width: 1 }, 1, [1000, 1000])).toBeNull();
});

test("native views match Alt+Shift+Backquote when the key gives a tilde", () => {
  const keys = [{ ...binding("`", "Backquote", true), ctrl: false, alt: true }];
  const input = { ...press("~", "Backquote", true), control: false, alt: true };
  expect(claimed(input, keys)).toBe(0);
  expect(claimed({ ...input, code: "Equal" }, keys)).toBeUndefined();
});

test("native views leave AltGr text to the page even when only Control and Alt are reported", () => {
  const keys = [{ ...binding("e", "KeyE"), alt: true }];
  const input = { ...press("€", "KeyE", false), alt: true, modifiers: ["control", "alt"] };
  expect(claimed(input, keys)).toBeUndefined();
  expect(claimed({ ...input, key: "e" }, keys)).toBe(0);
  expect(
    claimed({ ...input, key: "e", modifiers: ["control", "alt", "altgr"] }, keys),
  ).toBeUndefined();
});

test("native Ctrl+Alt shortcuts still follow letter positions on a non-Latin layout", () => {
  const input = { ...press("и", "KeyB", false), alt: true, modifiers: ["control", "alt"] };
  expect(claimed(input, [{ ...binding("b", "KeyB"), alt: true }])).toBe(0);
});
