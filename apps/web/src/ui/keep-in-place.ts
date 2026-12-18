import { createContext, useContext } from "react";

/** Runs a change of what is shown, keeping what is above it in place. */
export type KeepInPlace = (change: () => void) => void;

export const KeepInPlaceContext = createContext<KeepInPlace>((change) => change());

export const useKeepInPlace = () => useContext(KeepInPlaceContext);

/** The element that scrolls the content, which decides what is on screen. Null for the window. */
export const ScrollRootContext = createContext<HTMLElement | null>(null);

export const useScrollRoot = () => useContext(ScrollRootContext);
