import { z } from "zod";

export const serverActivityMethods = {
  /** Says whether a restart of the server would interrupt something other than a session. */
  "server.activity": {
    params: z.object({}),
    result: z.object({
      /**
       * A program runs in a terminal, or an install, a download, a clone, a sign-in, a dictation, a
       * reading aloud, an automation or a change of a worktree or branch is going on. What the
       * sessions do is in the directory.
       */
      busy: z.boolean(),
      /** An agent is in the middle of a step, such as a command. Absent from an older server. */
      midStep: z.boolean().optional(),
    }),
  },
};
