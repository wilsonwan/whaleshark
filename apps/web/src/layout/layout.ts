import { savedSettings, type SavedSettingName } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings/store";
import { clamp, columnWidth } from "../ui/size";

const limitsOf = ({ initial, min }: { initial: number; min: number }) => ({
  default: initial,
  min,
});
export const sidebarWidths = limitsOf(savedSettings["sidebar.width"]);
export const centreMinWidth = 400;
/** Below this window width, in pixels, the tools pane lies over the conversation. */
export const overlayBelowWidth = 1000;
/** Below this window width, in pixels, the sidebar lies over the conversation while it is open. */
export const sidebarOverBelowWidth = 560;
/** Below this window width, in pixels, the menu of a session holds the buttons of the panes. */
export const panesInMenuBelowWidth = 440;
/** What the centre area keeps beside the tools pane in a window with no room for the sidebar. */
const centreAlone = 560;
export const toolsWidths = limitsOf(savedSettings["tools.width"]);
export const bottomHeights = limitsOf(savedSettings["bottom.height"]);
export const aboveBottomMinHeight = 400;

/** The folded lists at the end of the sidebar, in their order. */
export const drawers = ["earlier", "snoozed", "archived"] as const;
export type Drawer = (typeof drawers)[number];

/** The panes a window shows. The next window starts with those of the last change. */
export interface OpenPanes {
  sidebar: boolean;
  tools: boolean;
  bottom: boolean;
  drawer: Drawer | null;
}

export interface LayoutState extends OpenPanes {
  /** Whether the sidebar is open over the conversation, in a window too narrow for both. */
  sidebarOver: boolean;
  sidebarWidth: number;
  /** The width the user left the tools pane at. */
  toolsWidth: number;
  /** The height the user left the bottom pane at. */
  bottomHeight: number;
}

export interface WindowSize {
  width: number;
  height: number;
}

export const defaultLayout: LayoutState = Object.freeze({
  sidebar: true,
  sidebarOver: false,
  sidebarWidth: sidebarWidths.default,
  tools: false,
  bottom: false,
  toolsWidth: toolsWidths.default,
  bottomHeight: bottomHeights.default,
  drawer: null,
});

export const layoutStorageKey = "whaleshark.layout";

const sizeNames = [
  "sidebar.width",
  "tools.width",
  "bottom.height",
] as const satisfies readonly SavedSettingName[];
type SizeName = (typeof sizeNames)[number];

export const toolsOverlay = (window: WindowSize) => window.width < overlayBelowWidth;

export const sidebarOverlay = (window: WindowSize) => window.width < sidebarOverBelowWidth;

export const panesInMenu = (window: WindowSize) => window.width < panesInMenuBelowWidth;

/** True when the sidebar, the centre area at its minimum and the tools pane at its minimum fit. */
function fitsSidebarAndTools(state: LayoutState, window: WindowSize) {
  const width = Math.min(state.sidebarWidth, sidebarWidths.default);
  return !toolsOverlay(window) && window.width >= width + centreMinWidth + toolsWidths.min;
}

/** Whether the sidebar is on screen. It gives its place to the tools pane when both do not fit. */
export function sidebarShown(state: LayoutState, window: WindowSize, tools = state.tools) {
  if (sidebarOverlay(window)) return state.sidebarOver;
  return state.sidebar && (!tools || fitsSidebarAndTools(state, window));
}

export interface Limits {
  min: number;
  max: number;
}

function sidebarLimits(tools: boolean, window: WindowSize): Limits {
  const max = window.width - centreMinWidth - (tools ? toolsWidths.min : 0);
  return { min: sidebarWidths.min, max: Math.max(sidebarWidths.min, max) };
}

function toolsLimits(state: LayoutState, left: number, window: WindowSize): Limits {
  const alone = !toolsOverlay(window) && !fitsSidebarAndTools(state, window);
  const max = window.width - left - (alone ? centreAlone : centreMinWidth);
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
export function paneSizes(state: LayoutState, window: WindowSize, tools = state.tools): PaneSizes {
  const sidebar = sidebarLimits(tools, window);
  const preferred = columnWidth(state.sidebarWidth, sidebarWidths.default, 420, window.width);
  const sidebarWidth = clamp(preferred, sidebar.min, sidebar.max);
  const beside = sidebarShown(state, window, tools) && !sidebarOverlay(window);
  const left = beside ? sidebarWidth : 0;
  const pane = toolsLimits(state, left, window);
  const bottom = bottomLimits(window);
  return {
    sidebar,
    sidebarWidth,
    toolsWidth: clamp(state.toolsWidth, pane.min, pane.max),
    tools: pane,
    bottomHeight: clamp(state.bottomHeight, bottom.min, bottom.max),
    bottom,
  };
}

export function withSidebar(state: LayoutState, shown: boolean, window: WindowSize): LayoutState {
  if (sidebarOverlay(window)) return { ...state, sidebarOver: shown, tools: state.tools && !shown };
  const hideTools = shown && state.tools && !fitsSidebarAndTools(state, window);
  return { ...state, sidebar: shown, tools: hideTools ? false : state.tools };
}

export function withTools(state: LayoutState, shown: boolean): LayoutState {
  return { ...state, tools: shown, sidebarOver: state.sidebarOver && !shown };
}

function flag(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback;
}

function fieldsOf(raw: string | null): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(raw ?? "null");
    return typeof stored === "object" && stored !== null ? { ...stored } : {};
  } catch {
    return {};
  }
}

/** Reads the stored panes. Anything missing or malformed falls back to its default. */
export function parsePanes(raw: string | null): OpenPanes {
  const { sidebar, tools, bottom, drawer } = fieldsOf(raw);
  return {
    sidebar: flag(sidebar, defaultLayout.sidebar),
    tools: flag(tools, defaultLayout.tools),
    bottom: flag(bottom, defaultLayout.bottom),
    drawer: drawers.find((known) => known === drawer) ?? null,
  };
}

function storedPanes(): string | null {
  try {
    return localStorage.getItem(layoutStorageKey);
  } catch {
    return null;
  }
}

function savedSizes() {
  return {
    sidebarWidth: readSavedSetting("sidebar.width"),
    toolsWidth: readSavedSetting("tools.width"),
    bottomHeight: readSavedSetting("bottom.height"),
  };
}

function saveSize(name: SizeName, size: number) {
  if (size !== readSavedSetting(name)) writeSavedSetting(name, size);
}

/** An earlier version keeps the sizes under the same key, so what else is stored there stays. */
function savePanes({ sidebar, tools, bottom, drawer }: OpenPanes) {
  const panes = { ...fieldsOf(storedPanes()), sidebar, tools, bottom, drawer };
  try {
    localStorage.setItem(layoutStorageKey, JSON.stringify(panes));
  } catch {
    return;
  }
}

function save(state: LayoutState) {
  savePanes(state);
  saveSize("sidebar.width", state.sidebarWidth);
  saveSize("tools.width", state.toolsWidth);
  saveSize("bottom.height", state.bottomHeight);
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
let detach: (() => void) | undefined;

function publish(next: LayoutSnapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

function same(a: LayoutState, b: LayoutState) {
  return (
    a.sidebar === b.sidebar &&
    a.sidebarOver === b.sidebarOver &&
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
  const { state } = snapshot;
  const closes = state.sidebarOver && !sidebarOverlay(window);
  publish({ state: closes ? { ...state, sidebarOver: false } : state, window });
}

function followSizes() {
  const state = { ...snapshot.state, ...savedSizes() };
  if (!same(state, snapshot.state)) publish({ ...snapshot, state });
}

/** Restores the stored layout and follows the window's size and the saved sizes. Call it once, before the first render. */
export function initLayout() {
  detach?.();
  const window = currentWindowSize();
  const state = { ...parsePanes(storedPanes()), ...savedSizes(), sidebarOver: false };
  snapshot = { state, window };
  globalThis.addEventListener?.("resize", onResize);
  const stopSizes = watchSavedSettings(sizeNames, followSizes);
  detach = () => {
    globalThis.removeEventListener?.("resize", onResize);
    stopSizes();
  };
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

/** `tools` is whether the page on screen can show the tools pane. */
export function toggleSidebar(tools = true) {
  updateLayout((state, window) =>
    withSidebar(state, !sidebarShown(state, window, tools && state.tools), window),
  );
}

export function showSidebar() {
  updateLayout((state, window) => withSidebar(state, true, window));
}

export function closeSidebarOver() {
  if (snapshot.state.sidebarOver) updateLayout((state) => ({ ...state, sidebarOver: false }));
}

export function toggleTools() {
  updateLayout((state) => withTools(state, !state.tools));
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
