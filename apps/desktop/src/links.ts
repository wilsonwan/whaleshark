/*
  Links in the page open outside the app. The page asks for a new window, and the main
  process opens http, https and mailto addresses in the system's default browser. The new
  window is always denied, and the app's own window never navigates.
*/

const external = new Set(["http:", "https:", "mailto:"]);

/** True for an address the system browser may open. */
export function isExternalLink(url: string): boolean {
  try {
    return external.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

/** The handler for new windows: opens external links in the system browser, and denies. */
export function windowOpenHandler(openExternal: (url: string) => Promise<void>) {
  return ({ url }: { url: string }) => {
    if (isExternalLink(url)) openExternal(url).catch(() => {});
    return { action: "deny" as const };
  };
}
