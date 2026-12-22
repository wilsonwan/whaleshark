import { savedSettings, type SavedSettingName } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings/store";

const limitsOf = ({ initial, min }: { initial: number; min: number }) => ({
  default: initial,
  min,
});
export const sidebarWidths = limitsOf(savedSettings["sidebar.width"]);
export const centreMinWidth = 400;
export const toolsWidths = limitsOf(savedSettings["tools.width"]);
export const bottomHeights = limitsOf(savedSettings["bottom.height"]);
export const aboveBottomMinHeight = 200;
/** How far a resize handle moves for one arrow key. */
export const handleStep = 16;

export const drawers = ["snoozed", "archived"] as const;
export type Drawer = (typeof drawers)[number];

/** The panes a window shows. The next window starts with those of the last change. */
export interface OpenPanes {
  sidebar: boolean;
  tools: boolean;
  bottom: boolean;
  drawer: Drawer | null;
}

export interface LayoutState extends OpenPanes {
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

function followSizes() {
  const state = { ...snapshot.state, ...savedSizes() };
  if (!same(state, snapshot.state)) publish({ ...snapshot, state });
}

/** Restores the stored layout and follows the window's size and the saved sizes. Call it once, before the first render. */
export function initLayout() {
  detach?.();
  const window = currentWindowSize();
  const stored = { ...parsePanes(storedPanes()), ...savedSizes() };
  const state = fitLayout(stored, window);
  if (state !== stored) save(state);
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
