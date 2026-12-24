import { createContext } from "react";

/** The body of the second window that holds a component. Undefined in the window of the app. */
export const OwnWindowBody = createContext<HTMLElement | undefined>(undefined);
