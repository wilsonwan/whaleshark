export const repository = "https://github.com/wilsonwan/whaleshark";
export const releases = repository + "/releases";
export const releasePage = (version: string) => releases + "/tag/v" + version;

/** Opens the address outside the app. */
export function openPage(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}
