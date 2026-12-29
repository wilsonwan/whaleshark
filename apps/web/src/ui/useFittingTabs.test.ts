import { expect, test } from "vite-plus/test";
import { barLook, fittingTabs } from "./useFittingTabs";

const usual = { gap: 4, menu: 32 };
const larger = { gap: 5, menu: 40 };
const shown = (widths: (number | undefined)[], active: number, room: number, sizes = usual) =>
  fittingTabs({ widths, active, room, ...sizes }).flatMap((fits, index) => (fits ? [index] : []));

test("all tabs show while they fit, also before the bar has a width", () => {
  expect(shown([50, 50, 50], 0, 158)).toEqual([0, 1, 2]);
  expect(shown([50, 50, 50], 0, 0)).toEqual([0, 1, 2]);
});

test("the active tab stays, and the others give way from the end to leave room for the menu", () => {
  expect(shown([50, 50, 50], 0, 157)).toEqual([0, 1]);
  expect(shown([50, 50, 50], 2, 157)).toEqual([0, 2]);
  expect(shown([50, 50, 50], 2, 90)).toEqual([2]);
});

test("larger gaps and a larger button of the menu leave less room for tabs", () => {
  expect(shown([50, 50, 50], 0, 160, larger)).toEqual([0, 1, 2]);
  expect(shown([50, 50, 50], 0, 159, larger)).toEqual([0, 1]);
  expect(shown([50, 50, 50], 0, 150, larger)).toEqual([0, 1]);
  expect(shown([50, 50, 50], 0, 149, larger)).toEqual([0]);
});

test("a tab after one that does not fit stays in the menu, so the order holds", () => {
  expect(shown([50, 90, 20], 0, 120)).toEqual([0]);
});

test("a tab that was not measured shows, so that it can be", () => {
  expect(shown([50, 50, undefined], 0, 60)).toEqual([0, 2]);
});

test("tabs that lack a part of a pixel do not fit", () => {
  expect(shown([103.45, 50, 50], 0, 211)).toEqual([0, 1]);
  expect(shown([103.45, 50, 50], 0, 211.45)).toEqual([0, 1, 2]);
});

const icon = 22;
const buttons = 200;
/** Three tabs with one digit on the first, or with two. */
const needs = { one: [90, 80, 100], two: [97, 80, 100] };
const look = (widths: (number | undefined)[], line: number, { gap } = usual) =>
  barLook({ widths, gap, icon, beside: line - buttons, own: line });

test.each([
  ["one digit", needs.one, 278],
  ["two digits", needs.two, 285],
])("with %s the tabs lose their icons and then share no line", (_, widths, words) => {
  const icons = words + 3 * icon;
  expect(look(widths, buttons + icons)).toBe("icons");
  expect(look(widths, buttons + icons - 1)).toBe("words");
  expect(look(widths, buttons + words)).toBe("words");
  expect(look(widths, buttons + words - 1)).toBe("own line");
  expect(look(widths, 100)).toBe("own line");
});

test("larger gaps make the tabs give up their icons and the line of the buttons earlier", () => {
  expect(look(needs.one, buttons + 346, larger)).toBe("icons");
  expect(look(needs.one, buttons + 345, larger)).toBe("words");
  expect(look(needs.one, buttons + 280, larger)).toBe("words");
  expect(look(needs.one, buttons + 279, larger)).toBe("own line");
});

test("a bar that was not laid out yet has its icons", () => {
  expect(look([undefined, undefined], 0)).toBe("icons");
});

test("every tab fits as long as the tabs share the line with the buttons", () => {
  for (const widths of Object.values(needs))
    for (let line = 201; line < 700; line++) {
      const all = shown(widths, 0, line).length === widths.length;
      if (look(widths, line) !== "own line") expect(all).toBe(true);
    }
});
