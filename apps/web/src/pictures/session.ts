import { type ComponentType, createContext } from "react";
import type { ThreadEntryProps, ThreadLinkProps } from "../markdown";

/** The session whose messages are shown, which holds their pictures. Null outside one. */
export const PicturesSession = createContext<string | null>(null);

/** Draws what the messages say about threads. Undefined where that is plain words. */
export const ThreadLinks = createContext<
  { Link: ComponentType<ThreadLinkProps>; Entry: ComponentType<ThreadEntryProps> } | undefined
>(undefined);
