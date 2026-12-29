import { createContext } from "react";

/** Whether what stands around a message box shows that files can be dropped on it. */
export const HasDropSignAround = createContext(false);

/** On an element in a conversation that takes the files dropped on it itself, and shows that. */
export const takesFiles = "data-takes-files";
