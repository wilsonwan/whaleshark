import type { BrowserWindowConstructorOptions, WebContents } from "electron";
import { startupSwitch, type Startup } from "./server-channels";

export const defaultSize = { width: 1440, height: 900 } as const;
export const minimumSize = { width: 720, height: 480 } as const;

/**
  The main window: frameless, since the web app draws its own top bars and window controls.
  It opens at its default size, or at the size of the screen's work area when that is smaller.
*/
export function windowOptions(
  preload: string,
  smoke: boolean,
  workArea: { width: number; height: number },
  startup?: Startup,
): BrowserWindowConstructorOptions {
  return {
    width: Math.min(defaultSize.width, workArea.width),
    height: Math.min(defaultSize.height, workArea.height),
    minWidth: minimumSize.width,
    minHeight: minimumSize.height,
    title:
      startup?.instance.kind === "other" ? `Whaleshark (${startup.instance.label})` : "Whaleshark",
    frame: false,
    show: !smoke,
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
    },
  };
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
