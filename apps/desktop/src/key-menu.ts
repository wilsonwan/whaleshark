import type { MenuItemConstructorOptions } from "electron";

/**
 * The menu is never drawn, but its keys work. Without one of its own, an app gets Electron's
 * default menu, whose keys close and reload the window.
 */
export function keyMenu(developer: boolean): MenuItemConstructorOptions[] {
  const submenu: MenuItemConstructorOptions[] = [
    { role: "resetZoom" },
    { role: "zoomIn" },
    { role: "zoomOut" },
    { role: "togglefullscreen" },
    { role: "quit" },
  ];
  if (developer) submenu.push({ role: "reload" }, { role: "toggleDevTools" });
  return [{ label: "Whaleshark", submenu }];
}
