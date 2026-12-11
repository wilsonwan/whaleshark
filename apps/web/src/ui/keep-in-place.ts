import { createContext, useContext } from "react";

/*
  Opening or closing something inside a scrolling view, such as a tool line's details or a diff,
  must not move what is above it on screen. A part that opens runs its change through this,
  and the timeline that holds it keeps its place. Outside a timeline the change just runs.
*/

/** Runs a change of what is shown, keeping what is above it in place. */
export type KeepInPlace = (change: () => void) => void;

export const KeepInPlaceContext = createContext<KeepInPlace>((change) => change());

export const useKeepInPlace = () => useContext(KeepInPlaceContext);

/** The element that scrolls the content, which decides what is on screen. Null for the window. */
export const ScrollRootContext = createContext<HTMLElement | null>(null);

export const useScrollRoot = () => useContext(ScrollRootContext);
