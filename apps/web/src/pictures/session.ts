import { type ComponentType, createContext } from "react";
import type { ThreadLinkProps } from "../markdown";

/** The session whose messages are shown, which holds their pictures. Null outside one. */
export const PicturesSession = createContext<string | null>(null);

/** Draws the links to threads in the messages. Undefined where they are plain words. */
export const ThreadLinks = createContext<ComponentType<ThreadLinkProps> | undefined>(undefined);
