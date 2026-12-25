import { beforeEach, expect, test } from "vite-plus/test";
import { createKept } from "../saved-settings";
import { createHubChoice } from "./choice";
import { idOf, memoryStorage } from "../test/hub";

let storage: Storage;
beforeEach(() => (storage = memoryStorage()));
const create = () =>
  createHubChoice(
    createKept(() => storage),
    () => storage,
  );

test.each(["{", "7", '{"here":7,"members":{},"left":{"hub":"x"}}', "null"])(
  "begins anew with notes it cannot read: %s",
  (text) => {
    storage.setItem("whaleshark.hub", text);
    expect(create().state()).toMatchObject({ computer: null, used: null, left: [] });
  },
);

test("a stored hub that is no server id counts as none", () => {
  storage.setItem("whaleshark.setting.hub.computer", JSON.stringify({ value: "local" }));
  expect(create().state().computer).toBeNull();
});

test("choosing the earlier hub again leaves nothing to clean up", () => {
  const choice = create();
  choice.choose(idOf(1));
  choice.leave(idOf(1), [{ computer: idOf(1), name: "Shelf" }]);
  choice.choose(null);
  expect(create().state().left).toEqual([{ computer: idOf(1), name: "Shelf" }]);
  choice.choose(idOf(1));
  expect(create().state()).toMatchObject({ computer: idOf(1), used: idOf(1), left: [] });
});
