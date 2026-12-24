import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from "electron";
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
  look: Pick<BrowserWindowConstructorOptions, "icon" | "show"> = {},
): void {
  const external = windowOpenHandler(openExternal);
  contents.setWindowOpenHandler((request) =>
    request.url === emptyPage
      ? { action: "allow", overrideBrowserWindowOptions: { ...options, ...look } }
      : external(request),
  );
  contents.on("did-create-window", (own) => {
    guardNavigation(own.webContents);
    own.webContents.setWindowOpenHandler(external);
  });
}

/** Opens such a window in the real app, and says what it can reach that it must not. */
export async function ownWindowProblem(contents: WebContents): Promise<string | undefined> {
  const reached = "[typeof whaleshark, typeof require, typeof process, typeof module].join()";
  const opened = new Promise<BrowserWindow>((resolve) =>
    contents.once("did-create-window", resolve),
  );
  if ((await contents.executeJavaScript("typeof whaleshark")) !== "object")
    return "The page of the app has no bridge";
  await contents.executeJavaScript(`void window.open("${emptyPage}")`, true);
  const own = await opened;
  const found: unknown = await own.webContents.executeJavaScript(reached);
  own.destroy();
  return found === "undefined,undefined,undefined,undefined"
    ? undefined
    : `An own window of the page reaches ${String(found)}`;
}
