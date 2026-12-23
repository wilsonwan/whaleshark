import type { BrowserWindow, BrowserWindowConstructorOptions, WebContents } from "electron";
import { backgroundSwitch } from "./background";
import { startupSwitch, type Startup } from "./server-channels";

export const defaultSize = { width: 1920, height: 1080 } as const;
export const minimumSize = { width: 720, height: 480 } as const;

/**
  It opens at its default size, or at the size of the screen's work area when that is smaller.
*/
export function windowOptions(
  preload: string,
  smoke: boolean,
  workArea: { width: number; height: number },
  startup?: Startup,
  icon?: string,
  hidden = false,
): BrowserWindowConstructorOptions {
  return {
    width: Math.min(defaultSize.width, workArea.width),
    height: Math.min(defaultSize.height, workArea.height),
    minWidth: minimumSize.width,
    minHeight: minimumSize.height,
    title:
      startup?.instance.kind === "other" ? `Whaleshark (${startup.instance.label})` : "Whaleshark",
    frame: false,
    show: !smoke && !hidden,
    ...(icon && { icon }),
    webPreferences: {
      preload,
      ...(smoke && { backgroundThrottling: false }),
      additionalArguments: [
        ...(smoke ? ["--smoke"] : []),
        ...(startup ? [startupSwitch + JSON.stringify(startup)] : []),
      ],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  };
}

/** Brings the window back when it is closed to the background or minimised. */
export function showWindow(
  window: Pick<BrowserWindow, "restore" | "focus" | "isMinimized" | "isVisible" | "show">,
): void {
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) window.show();
  window.focus();
}

/** The app was started while it runs. Windows does that at sign-in, which shows nothing. */
export function startedAgain(
  window: Parameters<typeof showWindow>[0] | undefined,
  args: readonly string[],
): void {
  if (window && !args.includes(`--${backgroundSwitch}`)) showWindow(window);
}

export function allowPermission(
  permission: string,
  page: string,
  request: { requestingUrl?: string; isMainFrame?: boolean; mediaTypes?: readonly string[] },
) {
  if (permission === "display-capture") return false;
  if (permission !== "media") return true;
  return (
    request.isMainFrame === true &&
    request.requestingUrl === page &&
    request.mediaTypes?.length === 1 &&
    request.mediaTypes[0] === "audio"
  );
}

export function installPermissions(contents: WebContents, page: string) {
  contents.session.setPermissionRequestHandler((sender, permission, answer, details) => {
    answer(
      allowPermission(permission, page, {
        ...details,
        isMainFrame: sender === contents && details.isMainFrame,
      }),
    );
  });
  contents.session.setPermissionCheckHandler((sender, permission, _origin, details) =>
    allowPermission(permission, page, {
      requestingUrl: details.requestingUrl,
      isMainFrame: sender === contents && details.isMainFrame,
      mediaTypes: details.mediaType ? [details.mediaType] : [],
    }),
  );
}

export function guardNavigation(contents: WebContents, devPage?: string) {
  contents.on("will-navigate", (event) => {
    if (!devPage || event.url !== devPage || contents.getURL() !== devPage) event.preventDefault();
  });
}
