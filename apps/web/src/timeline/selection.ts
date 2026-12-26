import type { QuoteLink } from "@whaleshark/protocol";
import { createContext } from "react";
import type { Excerpt } from "../composer";

/** Puts words into the message box, or null when it cannot take any. */
export const AskContext = createContext<((excerpt: Excerpt) => void) | null>(null);

export const QuoteAction = createContext<(link: QuoteLink) => (() => void) | null>(() => null);
