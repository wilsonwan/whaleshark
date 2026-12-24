import { z } from "zod";
import { safeCount } from "./messages.ts";

export const recordFeature = "record";

/** The most entries one `record.add` takes. */
export const maxRecordEntries = 100;
/** The most hours `record.export` looks back. */
export const maxExportHours = 168;

/** What an app measures. `app_step` is a part of `app_connect`. */
export const appOperations = ["app_open_session", "app_send", "app_connect", "app_step"] as const;
export type AppOperation = (typeof appOperations)[number];

/**
 * The parts of a connection. `reach`: the way to the computer. `sign_in`: SSH lets the app in.
 * `attach`: the server's program answers there. `hello`: the server greets.
 */
export const appSteps = ["reach", "sign_in", "attach", "hello"] as const;
export type AppStep = (typeof appSteps)[number];

/** Why something in an app failed, next to the codes of `errorCode`. */
export const appErrors = [
  "app_failed",
  "connection_failed",
  "connection_lost",
  "host_key",
  "incompatible",
  "not_installed",
  "not_running",
  "sign_in_failed",
  "timeout",
] as const;
export type AppError = (typeof appErrors)[number];

const word = z.string().max(64);

const recordEntrySchema = z.object({
  trace: z.string().regex(/^[0-9a-f]{32}$/),
  span: z.string().regex(/^[0-9a-f]{16}$/),
  parent: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
  /** One of `appOperations`. The server leaves out an entry with a name it does not know. */
  operation: word,
  /** Milliseconds since 1970 by the clock of the app. */
  start: safeCount(),
  /** How long it took. */
  seconds: z.number().min(0).max(86_400),
  step: word.optional(),
  session: word.optional(),
  /** Set when it failed. */
  error: word.optional(),
  /** Whether the person called it off. */
  cancelled: z.boolean().optional(),
  /** Whether a connection went through the hub. */
  throughHub: z.boolean().optional(),
});
export type RecordEntry = z.input<typeof recordEntrySchema>;

export const recordMethods = {
  /** Gives the server what the app measured, for the record on the server's computer. */
  "record.add": {
    params: z.object({
      /** The app's clock now, so that the server can move the times to its own. */
      now: safeCount(),
      entries: z.array(recordEntrySchema).max(maxRecordEntries),
    }),
    result: z.object({}),
  },
  /** The record of the last hours as text to pass on, without ids or names. */
  "record.export": {
    params: z.object({ hours: z.int().min(1).max(maxExportHours) }),
    result: z.object({
      text: z.string(),
      /** Less than asked when the text of all the hours would be too long. */
      hours: z.number().positive(),
    }),
  },
};
