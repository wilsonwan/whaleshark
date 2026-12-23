import { createContext } from "react";

/** The session whose messages are shown, which holds their pictures. Null outside one. */
export const PicturesSession = createContext<string | null>(null);
