import { z } from "zod";

export const serverActivityMethods = {
  /** Says whether a restart of the server would interrupt something other than a session. */
  "server.activity": {
    params: z.object({}),
    result: z.object({
      /**
       * A program runs in a terminal, or an install, a download, a clone, a sign-in, a dictation or
       * a reading aloud is going on. What the sessions do is in the directory.
       */
      busy: z.boolean(),
    }),
  },
};
