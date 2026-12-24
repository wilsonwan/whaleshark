import type { Input } from "electron";
import { expect, test } from "vite-plus/test";
import { claimed } from "./view-placement";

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
