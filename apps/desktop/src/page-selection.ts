import type { WebContents } from "electron";
import { inAppWorld } from "./page-view";
import { isRecord } from "./record";

function selected() {
  const selection = document.getSelection();
  if (
    !selection ||
    selection.isCollapsed ||
    selection.rangeCount !== 1 ||
    document.activeElement?.closest("input,textarea,[contenteditable]")
  )
    return null;
  const text = selection.toString().trim();
  if (!text || text.length > 16384) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (!rect.height || rect.bottom < 0 || rect.top > innerHeight) return null;
  const share = (n: number) => Math.min(1, Math.max(0, n));
  return {
    text,
    x: share((rect.left + rect.width / 2) / innerWidth),
    top: share(rect.top / innerHeight),
    bottom: share(rect.bottom / innerHeight),
  };
}

const share = (n: unknown): n is number => typeof n === "number" && n >= 0 && n <= 1;

export async function pageSelection(contents: WebContents) {
  const value = await inAppWorld(contents, `(${selected.toString()})()`);
  if (!isRecord(value)) return null;
  const { text, x, top, bottom } = value;
  if (
    typeof text !== "string" ||
    text.length > 16384 ||
    !text.trim() ||
    !share(x) ||
    !share(top) ||
    !share(bottom) ||
    bottom < top
  )
    return null;
  return { text, x, top, bottom };
}
