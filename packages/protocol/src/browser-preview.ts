import { z } from "zod";

export const browserPreviewFeature = "browserPreview";
export const pageLength = z.number().int().min(1).max(4096);
export const browserPreview = z.strictObject({
  size: z.strictObject({ width: pageLength, height: pageLength }).nullable(),
  scheme: z.enum(["app", "light", "dark"]),
});
export type BrowserPreview = z.infer<typeof browserPreview>;
