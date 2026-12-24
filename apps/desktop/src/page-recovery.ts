import type { BrowserWindow, Dialog, WebContents } from "electron";

export const mostRecoveries = 3;
export const recoveryPeriodMs = 60_000;

interface RecoveredWindow {
  isDestroyed(): boolean;
  webContents: Pick<WebContents, "reload"> & {
    on(
      event: "render-process-gone",
      listener: (event: unknown, details: { reason: string }) => void,
    ): unknown;
  };
}

/** Loads the page again when its process stops. `giveUp` is called when it stops again and again. */
export function recoverPage(window: RecoveredWindow, giveUp: () => void): void {
  let recoveries: number[] = [];
  window.webContents.on("render-process-gone", (_event, { reason }) => {
    if (reason === "clean-exit") return;
    const now = Date.now();
    recoveries = recoveries.filter((at) => now - at < recoveryPeriodMs);
    if (recoveries.length === mostRecoveries) return giveUp();
    recoveries.push(now);
    // Electron cannot start a new process for the page before this event has ended.
    setImmediate(() => {
      if (!window.isDestroyed()) window.webContents.reload();
    });
  });
}

/** The system draws this, so it can be closed while the app's own page does not work. */
export async function tellStopped(
  dialog: Pick<Dialog, "showMessageBox">,
  window: Pick<BrowserWindow, "hide">,
): Promise<void> {
  window.hide();
  await dialog.showMessageBox({
    type: "error",
    title: "Whaleshark",
    message: "Whaleshark stopped working",
    detail: "Open it again to go on. Agents keep working, and what you wrote is saved.",
    buttons: ["Close"],
  });
}
