import type { BrowserWindowConstructorOptions, WebContents } from "electron";
import { windowOpenHandler } from "./links";
import { guardNavigation } from "./window";

/** What the app's page opens to draw in a second window by itself. */
const emptyPage = "about:blank";

const options: BrowserWindowConstructorOptions = {
  frame: false,
  minWidth: 280,
  minHeight: 360,
  webPreferences: { webviewTag: false },
};

/**
 * Lets the app's page open empty windows that it draws in, and nothing else. They have no bridge
 * to the app, open and load nothing, and Electron closes them with the window of the app.
 */
export function allowOwnWindows(
  contents: Pick<WebContents, "setWindowOpenHandler" | "on">,
  openExternal: (url: string) => Promise<void>,
  icon?: string,
): void {
  const external = windowOpenHandler(openExternal);
  contents.setWindowOpenHandler((request) =>
    request.url === emptyPage
      ? { action: "allow", overrideBrowserWindowOptions: { ...options, ...(icon && { icon }) } }
      : external(request),
  );
  contents.on("did-create-window", (own) => {
    guardNavigation(own.webContents);
    own.webContents.setWindowOpenHandler(external);
  });
}
