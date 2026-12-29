import { expect, test } from "vite-plus/test";
import { missionMethods } from "./missions.ts";

test("a change of a thread says one thing", () => {
  const { params } = missionMethods["missions.changeThread"];
  const thread = { id: "m".repeat(22), thread: "t".repeat(22) };
  const accepts = (edit: object) => params.safeParse({ ...thread, ...edit }).success;
  for (const value of [true, false]) {
    expect(accepts({ resolved: value })).toBe(true);
    expect(accepts({ dismissed: value })).toBe(true);
    expect(accepts({ resolved: value, dismissed: true })).toBe(false);
  }
  expect(accepts({})).toBe(false);
  expect(accepts({ thread: "t", resolved: true })).toBe(false);
});
