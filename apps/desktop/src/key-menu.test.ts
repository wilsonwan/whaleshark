import { expect, test } from "vite-plus/test";
import { keyMenu } from "./key-menu";

test("the size of the window has keys that need no Shift, also on the number pad", () => {
  const items = keyMenu(false).flatMap(({ submenu }) => (Array.isArray(submenu) ? submenu : []));
  const keys = (role: string) =>
    items.flatMap((item) => (item.role === role ? [item.accelerator ?? "Electron's own"] : []));
  expect(keys("zoomIn")).toEqual([
    "Electron's own",
    "CommandOrControl+=",
    "CommandOrControl+numadd",
  ]);
  expect(keys("zoomOut")).toEqual(["Electron's own", "CommandOrControl+numsub"]);
  expect(keys("resetZoom")).toEqual(["Electron's own", "CommandOrControl+num0"]);
});
