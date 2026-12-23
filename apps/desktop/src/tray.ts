import type { Dialog, Menu, Tray } from "electron";

/** Windows shows an icon next to the clock. It goes when the returned function is called. */
export function showTray(
  electron: { Tray: typeof Tray; Menu: typeof Menu },
  icon: Promise<Electron.NativeImage>,
  { open, quit }: { open: () => void; quit: () => void },
  log: (line: string) => void,
): () => void {
  let gone = false;
  let tray: Tray | undefined;
  icon
    .then((image) => {
      if (gone) return;
      tray = new electron.Tray(image);
      tray.setToolTip("Whaleshark");
      tray.setContextMenu(
        electron.Menu.buildFromTemplate([
          { label: "Open", click: open },
          { type: "separator" },
          { label: "Quit", click: quit },
        ]),
      );
      tray.on("click", open);
    })
    .catch((error: unknown) => log(`The icon next to the clock is missing: ${String(error)}`));
  return () => {
    gone = true;
    tray?.destroy();
  };
}

export async function askToQuit(dialog: Pick<Dialog, "showMessageBox">): Promise<boolean> {
  const { response } = await dialog.showMessageBox({
    type: "question",
    title: "Whaleshark",
    message: "Quit Whaleshark?",
    detail:
      "Your phones cannot connect and automations do not run until you open it again. Agents that are working finish first, and then the server stops.",
    buttons: ["Cancel", "Quit"],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  });
  return response === 1;
}
