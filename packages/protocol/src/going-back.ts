import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { gitPathSchema } from "./git.ts";
import { boundedText } from "./messages.ts";
import { itemIdSchema } from "./timeline.ts";

export const guardedEditsFeature = "guarded-edits";
export const newerMessagesText =
  "There are newer messages. Send again to remove them and replace the earlier message.";
export const goingBackFeature = "going-back";
/** The most messages of a session it tells about, the newest ones. */
export const maxSessionPoints = 50;
export const maxLostPaths = 100;

const oneSession = z.object({ session: entityIdSchema });
const oneMessage = oneSession.extend({ item: itemIdSchema });

/** What can be done from a message of the person. A message that is not listed offers none of it. */
export const sessionPointSchema = z.object({
  item: itemIdSchema,
  /** It can be sent again in other words, with `replaces` of `sessions.send`. */
  edit: z.boolean(),
  /**
   * What `sessions.goBack` brings back: the conversation and the files, or the conversation alone.
   * An open string. Absent when it cannot go back.
   */
  goBack: boundedText(32).optional(),
  /**
   * Why the files cannot go back: `no-repository`, `too-old`, `not-kept`, `other-folder` or
   * `trust-changed`. An open string. Only with a `goBack` of `conversation`, when the reason is known.
   */
  filesStay: boundedText(32).optional(),
  /** `sessions.copy` takes it. */
  copy: z.boolean(),
});

export type SessionPoint = z.output<typeof sessionPointSchema>;

/** Files that would lose changes the server cannot attribute to the agent. */
export const lostFilesSchema = z.object({
  paths: z.array(gitPathSchema).min(1).max(maxLostPaths),
  /** How many more there are. */
  more: z.int().nonnegative(),
  /** To send as `confirmed`, to go on. */
  token: boundedText(128),
});

export type LostFiles = z.output<typeof lostFilesSchema>;

/** Nothing happened yet when `lost` is there. */
const wentBackResult = z.object({ lost: lostFilesSchema.optional() });

const files = {
  /** Leaves the files as they are. */
  keepFiles: z.literal(true).optional(),
  /** The `token` of the files that the person was told of. */
  confirmed: boundedText(128).optional(),
};

export const goingBackMethods = {
  "sessions.points": {
    params: oneSession,
    result: z.object({ points: z.array(sessionPointSchema).max(maxSessionPoints) }),
  },
  /** Takes a message and all after it out of the conversation, after it stopped what runs. */
  "sessions.goBack": { params: oneMessage.extend(files), result: wentBackResult },
  /** Brings back what `sessions.goBack` took, until a new message is sent. */
  "sessions.undoGoBack": { params: oneSession.extend(files), result: wentBackResult },
  /** Makes a new session that knows the conversation up to the answer to a message. */
  "sessions.copy": { params: oneMessage, result: z.object({ session: entityIdSchema }) },
};
