import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Display,
  Rectangle,
  WebContents,
} from "electron";
import { backgroundSwitch } from "./background";
import { startupSwitch, type Startup } from "./server-channels";

export const defaultSize = { width: 1920, height: 1080 } as const;
export const minimumSize = { width: 720, height: 480 } as const;

/** Tells a new start where the window of the one before it was. */
export const placeSwitch = "window-place";
const states = ["normal", "maximised", "fullscreen", "minimised"] as const;

export interface WindowPlace {
  bounds: { x: number; y: number; width: number; height: number };
  state: (typeof states)[number];
}

type PlacedWindow = Pick<
  BrowserWindow,
  | "getNormalBounds"
  | "isMaximized"
  | "isMinimized"
  | "isFullScreen"
  | "maximize"
  | "minimize"
  | "setFullScreen"
>;

export function windowPlace(
  window: Pick<PlacedWindow, "getNormalBounds" | "isMaximized" | "isMinimized" | "isFullScreen">,
): string {
  const { x, y, width, height } = window.getNormalBounds();
  const state = window.isMinimized()
    ? "minimised"
    : window.isFullScreen()
      ? "fullscreen"
      : window.isMaximized()
        ? "maximised"
        : "normal";
  return [x, y, width, height, state].join();
}

export function readPlace(text: string): WindowPlace | undefined {
  const match = /^(-?\d{1,5}),(-?\d{1,5}),(\d{1,5}),(\d{1,5}),([a-z]+)$/.exec(text);
  const state = states.find((name) => name === match?.[5]);
  if (!match || !state) return;
  const [x, y, width, height] = match.slice(1, 5).map(Number) as [number, number, number, number];
  return { bounds: { x, y, width, height }, state };
}

export function restoreState(
  window: Pick<PlacedWindow, "maximize" | "minimize" | "setFullScreen">,
  state: WindowPlace["state"],
): void {
  if (state === "maximised") window.maximize();
  if (state === "fullscreen") window.setFullScreen(true);
  if (state === "minimised") window.minimize();
}

/** The parts of the screens where windows go. Without a screen, Electron tells of one of 0 by 0. */
export function workAreas(displays: readonly Pick<Display, "workArea">[]): Rectangle[] {
  return displays
    .map((display) => display.workArea)
    .filter(({ width, height }) => width > 0 && height > 0);
}

/** Without a screen, Electron opens a window at its minimum size, whatever size it is given. */
export function sizeWithoutScreen(
  window: Pick<BrowserWindow, "setSize">,
  { width, height }: Pick<BrowserWindowConstructorOptions, "width" | "height">,
) {
  if (width && height) window.setSize(width, height);
}

/**
  Without bounds it opens at its default size, or at the size of the screen's work area when that
  is smaller.
*/
export function windowOptions(
  preload: string,
  smoke: boolean,
  workArea: { width: number; height: number } | undefined,
  startup?: Startup,
  icon?: string,
  hidden = false,
  bounds?: Pick<BrowserWindowConstructorOptions, "x" | "y" | "width" | "height">,
): BrowserWindowConstructorOptions {
  return {
    width: Math.min(defaultSize.width, workArea?.width ?? defaultSize.width),
    height: Math.min(defaultSize.height, workArea?.height ?? defaultSize.height),
    ...bounds,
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
