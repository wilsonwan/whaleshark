import { z } from "zod";
import { buildIdSchema, maxBuildBytes } from "./builds.ts";
import { maxDataBytes } from "./frame.ts";
import { transferSchema } from "./terminals.ts";

/** A client can read the file of a build, such as a phone that installs it on itself. */
export const buildFilesFeature = "build-files";

export const buildMethods = {
  /**
   * Reads a part of the file of a `ready` build. Its bytes come in one data frame of `transfer`,
   * before the reply. There are fewer than `length` only at the end of the file.
   */
  "builds.read": {
    params: z.object({
      build: buildIdSchema,
      offset: z.int().min(0).max(maxBuildBytes),
      length: z.int().min(1).max(maxDataBytes),
      transfer: transferSchema,
    }),
    result: z.object({}),
  },
};
