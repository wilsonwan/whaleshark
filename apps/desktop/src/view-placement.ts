import { isRecord } from "./record.ts";
import type { BrowserWindow, Input, Rectangle, WebContentsView } from "electron";

interface Shortcut {
  key: string;
  code?: string;
  release?: boolean;
  commandF?: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export function shortcuts(value: unknown): Shortcut[] {
  const limit = 16 * 1024;
  if (!Array.isArray(value) || value.length > limit) return [];
  let bytes = 2;
  const items: unknown[] = Array.from(value);
  const valid = items.every((item): item is Shortcut => {
    if (
      !isRecord(item) ||
      !Object.keys(item).every((k) =>
        ["key", "code", "release", "commandF", "ctrl", "alt", "shift"].includes(k),
      ) ||
      typeof item.key !== "string" ||
      item.key.length > limit ||
      (item.code !== undefined && (typeof item.code !== "string" || item.code.length > limit)) ||
      (item.release !== undefined && typeof item.release !== "boolean") ||
      (item.commandF !== undefined && typeof item.commandF !== "boolean") ||
      typeof item.ctrl !== "boolean" ||
      typeof item.alt !== "boolean" ||
      typeof item.shift !== "boolean"
    )
      return false;
    bytes += Buffer.byteLength(JSON.stringify(item)) + (bytes === 2 ? 0 : 1);
    return bytes <= limit;
  });
  return valid ? items : [];
}

/**
  Which key the app keeps for itself: Escape, the place of a binding in the list, or neither. Many
  keyboards give a sign such as the slash only together with Shift, so a sign that has no binding
  with Shift counts as the sign alone.
*/
export function claimed(input: Input, bindings: Shortcut[]) {
  if (input.key === "Escape") return "escape";
  // Electron can report AltGr text as Control and Alt without an AltGr modifier.
  if (
    input.modifiers?.some((modifier) => /^altgr(aph)?$/i.test(modifier)) ||
    (input.control && input.alt && /^[^ -~\p{L}]$/u.test(input.key))
  )
    return undefined;
  const backquote = input.code === "Backquote" && input.key === "~";
  const pressedKey = backquote ? { ...input, key: "`" } : input;
  const pressed = bindings.findIndex((binding) => matches(pressedKey, binding));
  if (pressed !== -1) return pressed;
  if (backquote || !input.shift || !/^[!-/:-@[-`{-~]$/.test(input.key)) return undefined;
  const signAlone = { ...input, shift: false };
  const index = bindings.findIndex((binding) => matches(signAlone, binding));
  return index === -1 ? undefined : index;
}

export function matches(
  input: Pick<Input, "key" | "code" | "control" | "alt" | "shift" | "meta">,
  shortcut: Shortcut,
): boolean {
  return (
    (input.meta
      ? !input.control && !!shortcut.commandF && shortcut.key === "f"
      : input.control === shortcut.ctrl) &&
    input.shift === shortcut.shift &&
    input.alt === shortcut.alt &&
    (input.key.toLowerCase() === shortcut.key ||
      (!/^[ -~]$/.test(input.key) && !!shortcut.code && input.code === shortcut.code))
  );
}

/** Its size is even, as Chromium films a view of an odd size smaller, with a black edge. */
export function clipped(
  rect: Rectangle,
  zoom: number,
  [width, height]: number[],
): Rectangle | null {
  const { x, y, width: w, height: h } = rect;
  if (![x, y, w, h, zoom].every(Number.isFinite)) return null;
  const left = Math.max(0, Math.ceil(x * zoom));
  const top = Math.max(0, Math.ceil(y * zoom));
  const right = Math.min(width, Math.floor((x + w) * zoom));
  const bottom = Math.min(height, Math.floor((y + h) * zoom));
  const even = (length: number) => 2 * Math.floor(length / 2);
  const size = { width: even(right - left), height: even(bottom - top) };
  return size.width > 0 && size.height > 0 ? { x: left, y: top, ...size } : null;
}

const showing = new WeakMap<BrowserWindow, () => void>();

export function placeView(
  win: BrowserWindow,
  view: WebContentsView,
  bindings: () => Shortcut[],
  report: (shortcut: number | "escape") => void,
  hidden?: () => void,
  fit?: (bounds: Rectangle, zoom: number) => Rectangle | undefined,
) {
  const wc = view.webContents;
  let rect: Rectangle | null = null;
  let visible = false;
  let focused = false;
  wc.on("focus", () => {
    focused = true;
  });
  wc.on("blur", () => {
    focused = false;
  });
  view.setVisible(false);
  win.contentView.addChildView(view);
  function release() {
    if (focused && !win.webContents.isDestroyed()) win.webContents.focus();
    focused = false;
  }
  function hide() {
    rect = null;
    update();
  }
  function update() {
    const zoom = win.webContents.getZoomFactor();
    const bounds = rect && clipped(rect, zoom, win.getContentSize());
    if (!bounds) {
      if (showing.get(win) === hide) showing.delete(win);
      if (visible) {
        release();
        hidden?.();
      }
      visible = false;
      view.setVisible(false);
      return;
    }
    if (showing.get(win) !== hide) showing.get(win)?.();
    showing.set(win, hide);
    wc.setZoomMode("manual");
    const fitted = fit?.(bounds, zoom);
    if (!fitted) wc.setZoomFactor(zoom);
    view.setBounds(fitted ?? bounds);
    view.setVisible(true);
    visible = true;
  }
  win.on("resize", update);
  win.webContents.on("zoom-changed", update);
  wc.on("before-input-event", (event, input) => {
    if (!visible || !focused) return;
    const action = claimed(input, bindings());
    if (action === undefined) return;
    event.preventDefault();
    if (input.type !== "keyDown" || input.isAutoRepeat) return;
    if (action === "escape" || bindings()[action]?.release) release();
    report(action);
  });
  return {
    update,
    visible: () => visible && !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
    place(next: Rectangle | null) {
      rect = next;
      update();
    },
    focus() {
      if (visible) wc.focus();
    },
    end() {
      if (showing.get(win) === hide) showing.delete(win);
      win.off("resize", update);
      win.webContents.off("zoom-changed", update);
      if (!wc.isDestroyed() && visible) release();
      visible = false;
      if (!win.isDestroyed()) win.contentView.removeChildView(view);
      if (!wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
    },
  };
}
