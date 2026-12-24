import { Record } from "./record.ts";

export { endingOf, errorType } from "./errors.ts";
export { known, type Attributes } from "./attributes.ts";
export type { Parent, Span } from "./record.ts";

/** The record of this process, as `log` is its journal. It is off unless a server runs here. */
export const record = new Record();
