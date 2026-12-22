import { expect, test } from "vite-plus/test";
import { fittingTabs } from "./useFittingTabs";

const shown = (widths: (number | undefined)[], active: number, room: number) =>
  fittingTabs({ widths, active, room }).flatMap((fits, index) => (fits ? [index] : []));

test("all tabs show while they fit, also before the bar has a width", () => {
  expect(shown([50, 50, 50], 0, 158)).toEqual([0, 1, 2]);
  expect(shown([50, 50, 50], 0, 0)).toEqual([0, 1, 2]);
});

test("the active tab stays, and the others give way from the end to leave room for the menu", () => {
  expect(shown([50, 50, 50], 0, 157)).toEqual([0, 1]);
  expect(shown([50, 50, 50], 2, 157)).toEqual([0, 2]);
  expect(shown([50, 50, 50], 2, 90)).toEqual([2]);
});

test("a tab after one that does not fit stays in the menu, so the order holds", () => {
  expect(shown([50, 90, 20], 0, 120)).toEqual([0]);
});

test("a tab that was not measured shows, so that it can be", () => {
  expect(shown([50, 50, undefined], 0, 60)).toEqual([0, 2]);
});
