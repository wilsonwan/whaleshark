import { join } from "node:path";
import type {
  Dialog,
  Menu,
  NativeImage,
  Notification,
  NotificationConstructorOptions,
  Tray,
} from "electron";

/** Tray size in device-independent pixels. */
const iconSize = 16;

export function trayImage(
  images: { createFromPath(path: string): NativeImage },
  appFolder: string,
  scale: number,
  path = join(appFolder, "assets", "icon.png"),
): NativeImage {
  const size = Math.round(iconSize * scale);
  return images.createFromPath(path).resize({ width: size, height: size, quality: "best" });
}

/** The icon goes when the returned function is called. */
export function showTray(
  electron: { Tray: typeof Tray; Menu: typeof Menu },
  icon: NativeImage,
  { open, quit }: { open: () => void; quit: () => void },
): () => void {
  const tray = new electron.Tray(icon);
  try {
    tray.setToolTip("Whaleshark");
    tray.setContextMenu(
      electron.Menu.buildFromTemplate([
        { label: "Open", click: open },
        { type: "separator" },
        { label: "Quit", click: quit },
      ]),
    );
    tray.on("click", open);
  } catch (error) {
    tray.destroy();
    throw error;
  }
  return () => tray.destroy();
}

let told: Pick<Notification, "on" | "show"> | undefined;

/** Says where the app is, when its window was closed and it goes on. A click opens the window. */
export function tellWhere(
  create: (options: NotificationConstructorOptions) => Pick<Notification, "on" | "show">,
  open: () => void,
  linux = false,
): void {
  told = create({
    title: "Whaleshark is still running",
    body: linux
      ? "Open Whaleshark from the system tray. To stop the app, choose Quit from its icon menu."
      : "Its icon is next to the clock, maybe behind the small arrow. To stop it, right-click the icon and choose Quit.",
  });
  told.on("click", open);
  told.show();
}

export async function askToQuit(
  dialog: Pick<Dialog, "showMessageBox">,
  linux = false,
): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "Whaleshark",
    message: "Quit Whaleshark?",
    detail: linux
      ? "Desktop notifications will stop. The Linux server will keep running independently."
      : "Your phones cannot connect and automations do not run until you open it again. Agents that are working finish first, and then the server stops.",
    buttons: ["Cancel", "Quit"],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}
