import { createContext, useContext, useSyncExternalStore } from "react";
import type { Visuals } from "./visuals";

export const VisualsContext = createContext<Visuals | null>(null);

const never = () => () => {};
const nothing = () => 0;

/** The visuals of the session on screen. The component renders again whenever one changes. */
export function useVisuals() {
  const visuals = useContext(VisualsContext);
  useSyncExternalStore(
    visuals?.subscribe ?? never,
    visuals?.snapshot ?? nothing,
    visuals?.snapshot ?? nothing,
  );
  return visuals;
}
