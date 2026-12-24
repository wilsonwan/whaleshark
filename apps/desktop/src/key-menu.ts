import type { MenuItemConstructorOptions } from "electron";

/**
 * The menu is never drawn, but its keys work. Without one of its own, an app gets Electron's
 * default menu, whose keys close and reload the window. Electron's own key for zooming in needs
 * Shift, also on a keyboard whose plus needs none, and no role has a key of the number pad.
 */
export function keyMenu(developer: boolean): MenuItemConstructorOptions[] {
  const submenu: MenuItemConstructorOptions[] = [
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { role: "resetZoom", accelerator: "CommandOrControl+num0" },
    { role: "zoomIn", accelerator: "CommandOrControl+=" },
    { role: "zoomIn", accelerator: "CommandOrControl+numadd" },
    { role: "zoomOut", accelerator: "CommandOrControl+numsub" },
    { role: "togglefullscreen" },
    { role: "quit" },
  ];
  if (developer) submenu.push({ role: "reload" }, { role: "toggleDevTools" });
  return [{ label: "Whaleshark", submenu }];
}
