import {
  forgeMethods,
  forgeFilePathSchema,
  forgeRunIdSchema,
  forgeCommentText,
  maxForgeCommentLength,
  maxLinkAddressLength,
  pullRequestBranchSchema,
  pullRequestSchema,
} from "@whaleshark/protocol";
import { z } from "zod";
import { textInput } from "./catalogue.ts";

const number = forgeMethods["forge.issue"].params.shape.number;
const title = textInput(256).refine(
  (value) => !!value.trim() && !/[\0\r\n\u0085\u2028\u2029]/u.test(value),
);
const body = textInput(65536, 0).refine((value) => !value.includes("\0"));
const comment = textInput(maxForgeCommentLength).refine(
  (value) => !/[\p{Cs}]|(?![\t\r\n])\p{Cc}/u.test(value) && !!forgeCommentText(value).trim(),
);
const names = (length: number, count: number) =>
  z
    .array(textInput(length).refine((value) => !!value.trim() && !/\p{Cc}/u.test(value)))
    .max(count)
    .refine((values) => new Set(values.map((value) => value.toLowerCase())).size === values.length)
    .optional();
const metadata = {
  labels: names(100, 50),
  assignees: names(39, 10),
  milestone: number.nullable().optional(),
};
const line = z
  .strictObject({
    path: forgeFilePathSchema.meta({ maxLength: 4096 }),
    side: z.enum(["old", "new"]).meta({ maxLength: 3 }),
    line: number,
    startLine: number.optional(),
    body: comment,
  })
  .refine(({ line, startLine }) => startLine === undefined || startLine < line);
export const link = z
  .strictObject({
    number: number.optional(),
    url: textInput(maxLinkAddressLength).optional(),
  })
  .refine(({ number, url }) => (number === undefined) !== (url === undefined));
export const create = z.strictObject({
  title,
  body,
  base: pullRequestBranchSchema.meta({ maxLength: 255 }).optional(),
  draft: z.boolean().optional(),
  push: z.boolean().optional(),
});
export const review = z
  .strictObject({
    number,
    commit: pullRequestSchema.shape.headCommit.meta({ maxLength: 64 }),
    event: z.enum(["approve", "request-changes", "comment"]).meta({ maxLength: 15 }),
    body: z.union([z.literal("").meta({ maxLength: 0 }), comment]),
    comments: z.array(line).max(50),
  })
  .refine(({ body, event }) => body !== "" || event === "approve");
export const merge = z.strictObject({
  number,
  method: z.enum(["merge", "rebase", "squash"]).meta({ maxLength: 6 }),
});
export const rerun = z.strictObject({
  run: forgeRunIdSchema.meta({ maxLength: 40 }),
  failedOnly: z.boolean().optional(),
});
export const issue = z.strictObject({
  title,
  body,
  ...metadata,
  parent: number.nullable().optional(),
});
export const post = z.strictObject({ number, body: comment });
export const update = z
  .strictObject({
    number,
    title: title.optional(),
    body: body.optional(),
    ...metadata,
    expectedUpdatedAt: z.int().nonnegative().optional(),
    state: z.enum(["open", "closed"]).meta({ maxLength: 6 }).optional(),
    reason: z.enum(["completed", "not-planned", "duplicate"]).meta({ maxLength: 11 }).optional(),
    duplicateOf: number.optional(),
  })
  .refine(
    ({
      number,
      title,
      body,
      expectedUpdatedAt,
      labels,
      assignees,
      milestone,
      state,
      reason,
      duplicateOf,
    }) => {
      const editing = title !== undefined || body !== undefined;
      return (
        (editing ||
          labels !== undefined ||
          assignees !== undefined ||
          milestone !== undefined ||
          state !== undefined) &&
        editing === (expectedUpdatedAt !== undefined) &&
        (state === "closed" || reason === undefined) &&
        (reason === "duplicate"
          ? duplicateOf !== undefined && duplicateOf !== number
          : duplicateOf === undefined)
      );
    },
  );
