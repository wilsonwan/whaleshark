import { pageTitleSchema, type VisualStyle } from "@whaleshark/protocol";
import type { KeyCombo } from "../commands/shortcuts";

export interface PageKey {
  machine: string;
  session: string;
  page: string;
  load: number;
  rev?: number;
  /** Left out, it is the newest. */
  version?: number;
}
export type PageStatus =
  | { state: "ready"; title?: string; height: number }
  | {
      state: "offline" | "removed" | "unsafe" | "stopped" | "blocked" | "unresponsive" | "evicted";
    }
  | { state: "error"; code: string; message: string };
export interface PageWords {
  text: string;
  x: number;
  top: number;
  bottom: number;
}
export type PageEvent = { load: number } & (
  | { state: "selection"; words: PageWords | null }
  | PageStatus
  | { state: "attach"; url: string }
  /** How tall the page's content is, in CSS pixels. */
  | { state: "height"; height: number }
  | { state: "shortcut"; shortcut: number | "escape" }
);
export interface DesktopPages {
  open(key: PageKey): void;
  close(key: PageKey): void;
  /** Whether the page may use all its room and scroll. In the reply it may not. */
  whole(key: PageKey, whole: boolean): void;
  /** Takes what the app shows, and the same in the other scheme for a page drawn out of sight. */
  style(shown: VisualStyle, other: Omit<VisualStyle, "faces">): void;
  shortcuts(list: (KeyCombo & { code?: string; release?: boolean })[]): void;
  /** A picture of what is in view of a page, as a `data:` URL. Null when it cannot be had. */
  capture(key: PageKey): Promise<string | null>;
  /** What is at a place in view, from 0 to 1 along each side, such as `the button “Connect”`. */
  element(key: PageKey, place: { x: number; y: number }): Promise<string | null>;
  onChange(listener: (event: PageEvent) => void): () => void;
}

const validHeight = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function readPages(raw: unknown): DesktopPages | undefined {
  if (!raw || typeof raw !== "object") return;
  const pages = raw as DesktopPages;
  for (const name of [
    "open",
    "close",
    "whole",
    "style",
    "shortcuts",
    "capture",
    "element",
    "onChange",
  ] as const)
    if (typeof pages[name] !== "function") return;
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  return {
    open: (key) => pages.open(key),
    close: (key) => pages.close(key),
    whole: (key, whole) => pages.whole(key, whole),
    style: (shown, other) => pages.style(shown, other),
    shortcuts: (list) => pages.shortcuts(list),
    capture: async (key) => text(await pages.capture(key)),
    element: async (key, place) => text(await pages.element(key, place)),
    onChange: (listener) => {
      const off = pages.onChange((event) => {
        if (!event || !Number.isSafeInteger(event.load) || event.load <= 0) return;
        const { load } = event;
        switch (event.state) {
          case "ready": {
            const title = pageTitleSchema.safeParse(event.title);
            const height = validHeight(event.height) ? event.height : 0;
            listener({ load, state: "ready", title: title.data, height });
            break;
          }
          case "attach":
            if (typeof event.url === "string") listener({ load, state: "attach", url: event.url });
            break;
          case "selection": {
            const w = event.words;
            if (!w) listener({ load, state: "selection", words: null });
            else if (
              typeof w.text === "string" &&
              w.text.length <= 16384 &&
              w.text.trim() &&
              [w.x, w.top, w.bottom].every((n) => validHeight(n) && n <= 1) &&
              w.top <= w.bottom
            )
              listener({
                load,
                state: "selection",
                words: { text: w.text, x: w.x, top: w.top, bottom: w.bottom },
              });
            break;
          }
          case "height":
            if (validHeight(event.height))
              listener({ load, state: "height", height: event.height });
            break;
          case "offline":
          case "removed":
          case "unsafe":
          case "stopped":
          case "blocked":
          case "unresponsive":
          case "evicted":
            listener({ load, state: event.state });
            break;
          case "error":
            if (typeof event.code === "string" && typeof event.message === "string") {
              const bound = (text: string) =>
                Array.from(text.slice(0, 4000)).slice(0, 2000).join("");
              listener({
                load,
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
