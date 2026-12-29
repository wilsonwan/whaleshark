import { act, cleanup, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { changeListView, defaultListView, useListView } from "./list-view";

const key = "whaleshark.project-list";
const shown = () => renderHook(useListView).result;

/** What another window stores, which this one hears of. */
function storeElsewhere(text: string | null) {
  if (text === null) localStorage.removeItem(key);
  else localStorage.setItem(key, text);
  act(() => void window.dispatchEvent(new StorageEvent("storage", { key })));
}

test.each([
  ["nothing", null, defaultListView],
  ["broken text", "{", defaultListView],
  ["another kind of value", "[1]", defaultListView],
  ["wrong types", '{"sort":"age","archived":"no","folded":1}', defaultListView],
  ["one wrong value", '{"sort":"name","archived":0}', { ...defaultListView, sort: "name" }],
  [
    "a whole choice",
    '{"sort":"created","archived":false,"folded":true}',
    { sort: "created", archived: false, folded: true },
  ],
])("%s reads as what can be used", (_, text, expected) => {
  const result = shown();
  storeElsewhere(text);
  expect(result.current).toEqual(expected);
});

test("a choice stays after a reload and reaches every place that shows it", () => {
  const [one, other] = [shown(), shown()];
  act(() => changeListView({ sort: "name" }));
  act(() => changeListView({ folded: true }));
  expect(one.current).toEqual({ sort: "name", archived: true, folded: true });
  expect(other.current).toBe(one.current);
  cleanup();
  expect(shown().current).toEqual({ sort: "name", archived: true, folded: true });
});

test("a choice that storage does not take holds while the window is open", () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  const result = shown();
  act(() => changeListView({ archived: false }));
  expect(result.current.archived).toBe(false);
  expect(localStorage.getItem(key)).toBeNull();
  setItem.mockRestore();
  act(() => changeListView({ archived: true }));
  expect(result.current).toEqual(defaultListView);
});
