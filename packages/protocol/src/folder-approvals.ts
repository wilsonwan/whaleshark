import { z } from "zod";
import { agentIdSchema } from "./agent-identity.ts";
import { boundedText, safeCount } from "./messages.ts";
import { entityIdSchema } from "./names.ts";
import { realPathSchema } from "./paths.ts";
import { maxChoiceLabelLength } from "./timeline.ts";

export const folderApprovalSchema = z.object({
  id: entityIdSchema,
  project: entityIdSchema,
  path: realPathSchema,
  agent: agentIdSchema,
  createdAt: safeCount(),
  rule: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("command"),
      command: boundedText(maxChoiceLabelLength),
      ordinaryArguments: z.boolean(),
    }),
    z.object({
      kind: z.literal("tool"),
      server: boundedText(maxChoiceLabelLength),
      tool: boundedText(maxChoiceLabelLength),
      input: boundedText(65_536),
    }),
  ]),
});

export type FolderApproval = z.infer<typeof folderApprovalSchema>;

export const folderApprovalMethods = {
  "folderApprovals.list": {
    params: z.object({ project: entityIdSchema.optional() }),
    result: z.object({ approvals: z.array(folderApprovalSchema) }),
  },
  "folderApprovals.revoke": {
    params: z.object({ ids: z.array(entityIdSchema) }),
    result: z.object({}),
  },
};
