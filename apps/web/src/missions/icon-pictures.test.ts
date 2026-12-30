import { missionIcons } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { iconPictures } from "../ui/icon-pictures";

test("every icon of the table has its own picture", () => {
  expect(Object.keys(iconPictures).toSorted()).toEqual(
    missionIcons.map(({ icon }) => icon).toSorted(),
  );
  expect(new Set(Object.values(iconPictures)).size).toBe(missionIcons.length);
});
