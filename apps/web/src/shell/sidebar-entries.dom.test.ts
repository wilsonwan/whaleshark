import { renderHook } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { moveSidebarEntry, useSidebarEntries } from "./sidebar-entries";

test("moving an entry passes the next one shown here and keeps an entry of a newer version", () => {
  writeSavedSetting("sidebar.order", ["forge", "notes", "bots", "automations"]);
  writeSavedSetting("sidebar.bots", false);
  moveSidebarEntry("bots", -1);
  expect(readSavedSetting("sidebar.order")).toEqual(["bots", "forge", "notes", "automations"]);
  moveSidebarEntry("bots", -1);
  moveSidebarEntry("automations", 1);
  expect(renderHook(useSidebarEntries).result.current).toEqual([
    { id: "bots", shown: false },
    { id: "forge", shown: true },
    { id: "automations", shown: true },
  ]);
});
