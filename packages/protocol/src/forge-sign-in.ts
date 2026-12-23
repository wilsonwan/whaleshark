import { z } from "zod";
import { boundedText } from "./messages.ts";

export const forgeSignInFeature = "github-sign-in";

const run = z.uuid();

/** An address on github.com itself, over HTTPS, with nothing but a path. */
export const gitHubLinkSchema = boundedText(300).refine((address) =>
  /^https:\/\/github\.com\/[\w/-]*$/.test(address),
);

export const oneTimeCodeSchema = z.string().regex(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);

const change = z.discriminatedUnion("state", [
  z.object({ state: z.literal("waiting"), code: oneTimeCodeSchema, link: gitHubLinkSchema }),
  z.object({
    state: z.literal("signed-in"),
    login: boundedText(39),
    git: z.enum(["set-up", "left-alone", "failed"]),
  }),
  z.object({ state: z.literal("failed"), message: boundedText(500) }),
  z.object({ state: z.literal("stopped") }),
  z.object({ state: z.literal("timed-out") }),
]);

export type ForgeSignInChange = z.output<typeof change>;

export const forgeSignInMethods = {
  /** Starts GitHub's sign-in with a one-time code. `git` also gives Git the account. */
  "forge.signIn": {
    params: z.strictObject({ forge: z.literal("github"), git: z.boolean() }),
    result: z.object({ run }),
  },
  "forge.signInStop": { params: z.object({ run }), result: z.object({}) },
} as const;

export const forgeSignInEvents = {
  /** Sent only to the connection that started the run. Every state but `waiting` ends it. */
  "forge.signInChanged": { data: z.object({ run, change }) },
} as const;
