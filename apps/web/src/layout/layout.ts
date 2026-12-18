import { useSyncExternalStore } from "react";

export const sidebarWidths = { default: 296, min: 220 } as const;
export const centreMinWidth = 400;
export const toolsWidths = { default: 680, min: 320 } as const;
export const bottomHeights = { default: 240, min: 120 } as const;
export const aboveBottomMinHeight = 200;
/** How far a resize handle moves for one arrow key. */
export const handleStep = 16;

export const drawers = ["snoozed", "archived"] as const;
export type Drawer = (typeof drawers)[number];

export interface LayoutState {
  sidebar: boolean;
  sidebarWidth: number;
  tools: boolean;
  bottom: boolean;
  /** The width the user left the tools pane at. */
  toolsWidth: number;
  /** The height the user left the bottom pane at. */
  bottomHeight: number;
  drawer: Drawer | null;
}

export interface WindowSize {
  width: number;
  height: number;
}

export const defaultLayout: LayoutState = Object.freeze({
  sidebar: true,
  sidebarWidth: sidebarWidths.default,
  tools: false,
  bottom: false,
  toolsWidth: toolsWidths.default,
  bottomHeight: bottomHeights.default,
  drawer: null,
});

export const layoutStorageKey = "whaleshark.layout";

export function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** True when the sidebar, the centre area at its minimum and the tools pane at its minimum fit. */
function fitsSidebarAndTools(state: LayoutState, window: WindowSize) {
  const width = Math.min(state.sidebarWidth, sidebarWidths.default);
  return window.width >= width + centreMinWidth + toolsWidths.min;
}

export interface Limits {
  min: number;
  max: number;
}

function sidebarLimits(state: LayoutState, window: WindowSize): Limits {
  const max = window.width - centreMinWidth - (state.tools ? toolsWidths.min : 0);
  return { min: sidebarWidths.min, max: Math.max(sidebarWidths.min, max) };
}

function toolsLimits(left: number, window: WindowSize): Limits {
  const max = window.width - left - centreMinWidth;
  return { min: toolsWidths.min, max: Math.max(toolsWidths.min, max) };
}

export function bottomLimits(window: WindowSize): Limits {
  const max = window.height - aboveBottomMinHeight;
  return { min: bottomHeights.min, max: Math.max(bottomHeights.min, max) };
}

export interface PaneSizes {
  sidebarWidth: number;
  sidebar: Limits;
  toolsWidth: number;
  tools: Limits;
  bottomHeight: number;
  bottom: Limits;
}

/** The sizes on screen: the stored sizes clamped to their limits for the window. */
export function paneSizes(state: LayoutState, window: WindowSize): PaneSizes {
  const sidebar = sidebarLimits(state, window);
  const sidebarWidth = clamp(state.sidebarWidth, sidebar.min, sidebar.max);
  const tools = toolsLimits(state.sidebar ? sidebarWidth : 0, window);
  const bottom = bottomLimits(window);
  return {
    sidebar,
    sidebarWidth,
    toolsWidth: clamp(state.toolsWidth, tools.min, tools.max),
    tools,
    bottomHeight: clamp(state.bottomHeight, bottom.min, bottom.max),
    bottom,
  };
}

/** Hides the sidebar when it and the tools pane are both shown and do not fit. */
export function fitLayout(state: LayoutState, window: WindowSize): LayoutState {
  if (state.sidebar && state.tools && !fitsSidebarAndTools(state, window)) {
    return { ...state, sidebar: false };
  }
  return state;
}

export function withSidebar(state: LayoutState, shown: boolean, window: WindowSize): LayoutState {
  const hideTools = shown && state.tools && !fitsSidebarAndTools(state, window);
  return { ...state, sidebar: shown, tools: hideTools ? false : state.tools };
}

export function withTools(state: LayoutState, shown: boolean, window: WindowSize): LayoutState {
  const hideSidebar = shown && state.sidebar && !fitsSidebarAndTools(state, window);
  return { ...state, tools: shown, sidebar: hideSidebar ? false : state.sidebar };
}

function size(value: unknown, fallback: number, min: number) {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(Math.round(value), min);
}

function flag(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

/** Reads a stored layout. Anything missing or malformed falls back to its default. */
export function parseLayout(raw: string | null | undefined): LayoutState {
  let stored: unknown;
  try {
    stored = raw ? JSON.parse(raw) : undefined;
  } catch {
    stored = undefined;
  }
  const record: Record<string, unknown> =
    typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  return {
    sidebar: flag(record.sidebar, defaultLayout.sidebar),
    tools: flag(record.tools, defaultLayout.tools),
    bottom: flag(record.bottom, defaultLayout.bottom),
    sidebarWidth: size(record.sidebarWidth, defaultLayout.sidebarWidth, sidebarWidths.min),
    toolsWidth: size(record.toolsWidth, defaultLayout.toolsWidth, toolsWidths.min),
    bottomHeight: size(record.bottomHeight, defaultLayout.bottomHeight, bottomHeights.min),
    drawer: drawers.find((drawer) => drawer === record.drawer) ?? null,
  };
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function load(): LayoutState {
  try {
    return parseLayout(storage()?.getItem(layoutStorageKey));
  } catch {
    return { ...defaultLayout };
  }
}

function save(state: LayoutState) {
  try {
    storage()?.setItem(layoutStorageKey, JSON.stringify(state));
  } catch {
    return;
  }
}

function currentWindowSize(): WindowSize {
  return { width: globalThis.innerWidth ?? 0, height: globalThis.innerHeight ?? 0 };
}

export interface LayoutSnapshot {
  state: LayoutState;
  window: WindowSize;
}

let snapshot: LayoutSnapshot = { state: { ...defaultLayout }, window: { width: 0, height: 0 } };
const listeners = new Set<() => void>();
let detachResize: (() => void) | undefined;

function publish(next: LayoutSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function same(a: LayoutState, b: LayoutState) {
  return (
    a.sidebar === b.sidebar &&
    a.tools === b.tools &&
    a.bottom === b.bottom &&
    a.sidebarWidth === b.sidebarWidth &&
    a.toolsWidth === b.toolsWidth &&
    a.bottomHeight === b.bottomHeight &&
    a.drawer === b.drawer
  );
}

function onResize() {
  const window = currentWindowSize();
  const state = fitLayout(snapshot.state, window);
  if (state !== snapshot.state) save(state);
  publish({ state, window });
}

/** Restores the stored layout and follows the window's size. Call it once, before the first render. */
export function initLayout() {
  detachResize?.();
  const window = currentWindowSize();
  const stored = load();
  const state = fitLayout(stored, window);
  if (state !== stored) save(state);
  snapshot = { state, window };
  globalThis.addEventListener?.("resize", onResize);
  detachResize = () => globalThis.removeEventListener?.("resize", onResize);
}

export function getLayout(): LayoutSnapshot {
  return snapshot;
}

/** Changes the layout. It is stored unless `persist` is false, as while a pane is dragged. */
export function updateLayout(
  change: (state: LayoutState, window: WindowSize) => LayoutState,
  { persist = true }: { persist?: boolean } = {},
) {
  const window = currentWindowSize();
  const state = change(snapshot.state, window);
  if (persist) save(state);
  const sameWindow =
    window.width === snapshot.window.width && window.height === snapshot.window.height;
  if (same(state, snapshot.state) && sameWindow) return;
  publish({ state, window: sameWindow ? snapshot.window : window });
}

export function subscribeLayout(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLayout(): LayoutSnapshot {
  return useSyncExternalStore(subscribeLayout, getLayout, getLayout);
}

export function toggleSidebar() {
  updateLayout((state, window) => withSidebar(state, !state.sidebar, window));
}

export function showSidebar() {
  updateLayout((state, window) => (state.sidebar ? state : withSidebar(state, true, window)));
}

export function toggleTools() {
  updateLayout((state, window) => withTools(state, !state.tools, window));
}

export function toggleBottom() {
  updateLayout((state) => ({ ...state, bottom: !state.bottom }));
}

export function hideBottom() {
  updateLayout((state) => ({ ...state, bottom: false }));
}

export function setSidebarWidth(width: number, options?: { persist?: boolean }) {
  updateLayout((state) => ({ ...state, sidebarWidth: Math.round(width) }), options);
}

export function setToolsWidth(width: number, options?: { persist?: boolean }) {
  updateLayout((state) => ({ ...state, toolsWidth: Math.round(width) }), options);
}

export function setBottomHeight(height: number, options?: { persist?: boolean }) {
  updateLayout((state) => ({ ...state, bottomHeight: Math.round(height) }), options);
}

/** Opens a drawer, closing the other, or closes it when it is open. */
export function toggleDrawer(drawer: Drawer) {
  updateLayout((state) => ({ ...state, drawer: state.drawer === drawer ? null : drawer }));
}
