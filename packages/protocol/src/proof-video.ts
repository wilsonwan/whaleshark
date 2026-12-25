import { z } from "zod";
import { entityIdSchema } from "./directory.ts";
import { maxDataBytes } from "./frame.ts";
import { maxProofVideoBytes } from "./proofs.ts";
import { transferSchema } from "./terminals.ts";
import { itemIdSchema } from "./timeline.ts";

export const proofMethods = {
  /**
   * Reads a part of the video of a proof that is `ready`. Its bytes come in one data frame of
   * `transfer`, before the reply. There are fewer than `length` only at the end of the file.
   */
  "proofs.video": {
    params: z.object({
      session: entityIdSchema,
      item: itemIdSchema,
      offset: z.int().min(0).max(maxProofVideoBytes),
      length: z.int().min(1).max(maxDataBytes),
      transfer: transferSchema,
    }),
    result: z.object({}),
  },
};
