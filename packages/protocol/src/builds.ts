import { z } from "zod";
import { boundedText, safeCount } from "./messages.ts";

/** An agent offers builds as items of the kind `build`, and the server opens them on devices. */
export const buildsFeature = "builds";

export const maxBuildNameLength = 60;
export const maxBuildAboutLength = 160;
/** The most bytes of the file of a build. */
export const maxBuildBytes = 1024 ** 3;
export const buildPlatforms = ["android", "ios"] as const;
/**
 * `replaced`: the session offered a newer build of the same app. `gone`: it was removed to make
 * room. Only a `ready` one can be opened.
 */
export const buildStates = ["ready", "replaced", "gone"] as const;

export const buildIdSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

const lineOf = (length: number) =>
  boundedText(length)
    .refine(
      (text) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text),
      "expected a single line of Unicode text",
    )
    .meta({ maxLength: length });
/** The name of the app for people. */
export const buildNameSchema = lineOf(maxBuildNameLength);
/** What there is to try. */
export const buildAboutSchema = lineOf(maxBuildAboutLength);

/** A build of an app that the agent offers to the person. */
export const buildItemSchema = z.object({
  kind: z.literal("build"),
  build: buildIdSchema,
  name: buildNameSchema,
  about: buildAboutSchema,
  platform: z.enum(buildPlatforms),
  /** The name of the app in its system, such as `com.example.app`. */
  app: boundedText(255),
  size: safeCount(),
  state: z.enum(buildStates).catch("gone"),
});

export type BuildState = (typeof buildStates)[number];
export type BuildItem = z.output<typeof buildItemSchema>;
