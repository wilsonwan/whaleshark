import { type ComponentType, createContext } from "react";
import type { ThreadEntryProps, ThreadLinkProps } from "../markdown";

/** Draws what the messages say about threads. Undefined where that is plain words. */
export const ThreadLinks = createContext<
  { Link: ComponentType<ThreadLinkProps>; Entry: ComponentType<ThreadEntryProps> } | undefined
>(undefined);
