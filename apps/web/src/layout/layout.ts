import { savedSettings, type SavedSettingName } from "@whaleshark/protocol";
import { useSyncExternalStore } from "react";
import { readSavedSetting, watchSavedSettings, writeSavedSetting } from "../saved-settings/store";
import { clamp, columnWidth } from "../ui/size";

const limitsOf = ({ initial, min }: { initial: number; min: number }) => ({
  default: initial,
  min,
});
export const sidebarWidths = limitsOf(savedSettings["sidebar.width"]);
/** The space between two sheets, in pixels. */
export const sheetGap = 8;
export const toolsWidths = limitsOf(savedSettings["tools.width"]);

/** What a page and the pane at its side need, in pixels. */
export interface SideRules {
  centreMin: number;
  paneMin: number;
  /** What the gaps between the sheets take beside both, where they count. */
  gaps: number;
  /** Below this window width the sidebar never stands beside both. */
  sidebarFrom: number;
  /** Below this window width the sidebar lies over the page while it is open. */
  sidebarOverBelow: number;
}

/** The rules of the tools pane. In a window narrower than `sidebarFrom` it lies over the conversation. */
export const toolsSide: SideRules = {
  centreMin: 400,
  paneMin: toolsWidths.min,
  gaps: 0,
  sidebarFrom: 1000,
  sidebarOverBelow: 560,
};

const chatMin = 320;
const projectPaneMin = 280;
const projectGaps = 3 * sheetGap;

/** The rules of the pane of a project. Below `sidebarOverBelow` it takes the place of the chat. */
export const projectSide: SideRules = {
  centreMin: chatMin,
  paneMin: projectPaneMin,
  gaps: projectGaps,
  sidebarFrom: sidebarWidths.default + chatMin + projectPaneMin + projectGaps,
  sidebarOverBelow: 640,
};

/** Below this window width, in pixels, the menu of a session holds the buttons of the panes. */
export const panesInMenuBelowWidth = 440;
/** The same where the buttons of the window share the bar. */
const panesInMenuBesideWindowButtons = 500;
/** What the centre area keeps beside the tools pane in a window with no room for the sidebar. */
const centreAlone = 560;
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

export const toolsOverlay = (window: WindowSize) => window.width < toolsSide.sidebarFrom;

/** Whether a project shows its chat or its pane, and not both. */
export const projectOverlay = (window: WindowSize) => window.width < projectSide.sidebarOverBelow;

export const sidebarOverlay = (window: WindowSize, side = toolsSide) =>
  window.width < side.sidebarOverBelow;

export const panesInMenu = (window: WindowSize) => window.width < panesInMenuBelowWidth;

/** Whether the bar of a thread is too short for its buttons, where it is the only bar of the window. */
export const threadBarIsShort = (window: WindowSize, desktop: boolean) =>
  window.width < (desktop ? panesInMenuBesideWindowButtons : panesInMenuBelowWidth);

/** True when the sidebar, the centre area at its minimum and the pane at its minimum fit. */
function fitsSidebarAndPane(state: LayoutState, window: WindowSize, side: SideRules) {
  const width = Math.min(state.sidebarWidth, sidebarWidths.default);
  const needed = width + side.centreMin + side.paneMin + side.gaps;
  return window.width >= Math.max(side.sidebarFrom, needed);
}

/** Whether the sidebar is on screen. It gives its place to the pane at the side when both do not fit. */
export function sidebarShown(
  state: LayoutState,
  window: WindowSize,
  pane = state.tools,
  side = toolsSide,
) {
  if (sidebarOverlay(window, side)) return state.sidebarOver;
  return state.sidebar && (!pane || fitsSidebarAndPane(state, window, side));
}

export interface Limits {
  min: number;
  max: number;
}

function sidebarLimits(pane: boolean, window: WindowSize, side: SideRules): Limits {
  const taken = pane ? side.centreMin + side.paneMin + side.gaps : toolsSide.centreMin;
  const max = window.width - taken;
  return { min: sidebarWidths.min, max: Math.max(sidebarWidths.min, max) };
}

function toolsLimits(state: LayoutState, left: number, window: WindowSize): Limits {
  const alone = !toolsOverlay(window) && !fitsSidebarAndPane(state, window, toolsSide);
  const max = window.width - left - (alone ? centreAlone : toolsSide.centreMin);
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

/** The width of the sidebar on screen, and what it takes from the page. */
function sidebarSizes(state: LayoutState, window: WindowSize, pane: boolean, side: SideRules) {
  const sidebar = sidebarLimits(pane, window, side);
  const preferred = columnWidth(state.sidebarWidth, sidebarWidths.default, 420, window.width);
  const sidebarWidth = clamp(preferred, sidebar.min, sidebar.max);
  const beside = sidebarShown(state, window, pane, side) && !sidebarOverlay(window, side);
  return { sidebar, sidebarWidth, left: beside ? sidebarWidth : 0 };
}

/** The sizes on screen: the stored sizes clamped to their limits for the window. */
export function paneSizes(
  state: LayoutState,
  window: WindowSize,
  pane = state.tools,
  side = toolsSide,
): PaneSizes {
  const { sidebar, sidebarWidth, left } = sidebarSizes(state, window, pane, side);
  const tools = toolsLimits(state, left, window);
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

/** The width of the pane of a project, whose `share` is of the `room` that it has with the chat. */
export function projectPaneSize(state: LayoutState, window: WindowSize, share: number) {
  const { left } = sidebarSizes(state, window, true, projectSide);
  const room = window.width - left - (left ? 2 : 3) * sheetGap;
  const min = projectSide.paneMin;
  const max = Math.max(min, room - projectSide.centreMin);
  return { room, width: clamp(Math.round(room * share), min, max), min, max };
}

export function withSidebar(state: LayoutState, shown: boolean, window: WindowSize): LayoutState {
  if (sidebarOverlay(window)) return { ...state, sidebarOver: shown, tools: state.tools && !shown };
  const hideTools = shown && state.tools && !fitsSidebarAndPane(state, window, toolsSide);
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
  const closes =
    state.sidebarOver && window.width !== snapshot.window.width && !sidebarOverlay(window);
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

/** The pane of a project, while it stands at the side of the page in place of the tools pane. */
export interface ProjectSide {
  isOpen: () => boolean;
  close: () => void;
}

let projectAtSide: ProjectSide | null = null;

export function setProjectAtSide(pane: ProjectSide | null) {
  projectAtSide = pane;
}

function putSidebar(shown: boolean) {
  const pane = projectAtSide;
  if (!pane) return updateLayout((state, window) => withSidebar(state, shown, window));
  const window = currentWindowSize();
  const over = sidebarOverlay(window, projectSide);
  const fits = !over && fitsSidebarAndPane(snapshot.state, window, projectSide);
  if (shown && !fits && pane.isOpen()) pane.close();
  updateLayout((state) => (over ? { ...state, sidebarOver: shown } : { ...state, sidebar: shown }));
}

/** `tools` is whether the page on screen can show the tools pane. */
export function toggleSidebar(tools = true) {
  const window = currentWindowSize();
  const { state } = snapshot;
  const shown = projectAtSide
    ? sidebarShown(state, window, projectAtSide.isOpen(), projectSide)
    : sidebarShown(state, window, tools && state.tools);
  putSidebar(!shown);
}

export function showSidebar() {
  putSidebar(true);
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
