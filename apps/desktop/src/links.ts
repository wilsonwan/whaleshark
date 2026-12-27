import type { MessageBoxOptions } from "electron";

const external = new Set(["http:", "https:", "mailto:"]);

function isExternalLink(url: string): boolean {
  try {
    return external.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function externalLinkOpener(
  open: (url: string) => Promise<void>,
  show: (options: MessageBoxOptions) => Promise<{ response: number }>,
  copy: (url: string) => Promise<void>,
) {
  return async (url: string) => {
    try {
      await open(url);
    } catch {
      const { response } = await show({
        type: "error",
        message: "Could not open this link.",
        detail: url,
        buttons: ["Close", "Copy address"],
        defaultId: 0,
        cancelId: 0,
      });
      if (response === 1) await copy(url);
    }
  };
}

export function windowOpenHandler(openExternal: (url: string) => Promise<void>) {
  return ({ url }: { url: string }) => {
    if (isExternalLink(url)) void openExternal(url);
    return { action: "deny" as const };
  };
}
