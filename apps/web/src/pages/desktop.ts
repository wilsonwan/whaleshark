import { pageTitleSchema } from "@whaleshark/protocol";
import type { KeyCombo } from "../commands/shortcuts";

export interface PageKey {
  machine: string;
  session: string;
  page: string;
  load: number;
  rev?: number;
}
export type PageStatus =
  | { state: "ready"; title?: string }
  | {
      state: "offline" | "removed" | "unsafe" | "stopped" | "blocked" | "unresponsive" | "evicted";
    }
  | { state: "error"; code: string; message: string };
export type PageEvent = { load: number } & (
  | PageStatus
  | { state: "shortcut"; shortcut: number | "escape" }
);
export interface DesktopPages {
  open(key: PageKey): void;
  place(key: PageKey, rect: { x: number; y: number; width: number; height: number } | null): void;
  focus(key: PageKey): void;
  close(key: PageKey): void;
  shortcuts(list: (KeyCombo & { code?: string; release?: boolean })[]): void;
  onChange(listener: (event: PageEvent) => void): () => void;
}

export function readPages(raw: unknown): DesktopPages | undefined {
  if (!raw || typeof raw !== "object") return;
  const pages = raw as DesktopPages;
  for (const name of ["open", "place", "focus", "close", "shortcuts", "onChange"] as const)
    if (typeof pages[name] !== "function") return;
  return {
    open: (key) => pages.open(key),
    place: (key, rect) => pages.place(key, rect),
    focus: (key) => pages.focus(key),
    close: (key) => pages.close(key),
    shortcuts: (list) => pages.shortcuts(list),
    onChange(listener) {
      const off = pages.onChange((event) => {
        if (!event || !Number.isSafeInteger(event.load) || event.load <= 0) return;
        switch (event.state) {
          case "ready": {
            const title = pageTitleSchema.safeParse(event.title);
            listener({ load: event.load, state: "ready", title: title.data });
            break;
          }
          case "offline":
          case "removed":
          case "unsafe":
          case "stopped":
          case "blocked":
          case "unresponsive":
          case "evicted":
            listener({ load: event.load, state: event.state });
            break;
          case "error":
            if (typeof event.code === "string" && typeof event.message === "string") {
              const bound = (text: string) =>
                Array.from(text.slice(0, 4000)).slice(0, 2000).join("");
              listener({
                load: event.load,
                state: "error",
                code: bound(event.code),
                message: bound(event.message),
              });
            }
            break;
          case "shortcut":
            if (event.shortcut === "escape" || Number.isSafeInteger(event.shortcut))
              listener(event);
        }
      });
      return () => {
        if (typeof off === "function") off();
      };
    },
  };
}
