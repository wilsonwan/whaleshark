import { z } from "zod";
import { maxSavedSettingValueBytes } from "./settings-sync.ts";

/** What stands before the id of a prompt in the name of the setting that keeps it. */
const prefix = "prompt/";

export const maxPromptNameLength = 80;
/** The most all saved prompts of a person take, in UTF-8 bytes, so that settings keep their room. */
export const maxSavedPromptsBytes = 512 * 1024;

const contentSchema = z.object({
  name: z.string().trim().min(1).max(maxPromptNameLength),
  text: z.string().refine((text) => text.trim() !== ""),
});

/**
 * A text of the person's own for the message box. Each is a setting of its own that follows the
 * person, so two devices that change different prompts at once keep both changes, and of two changes
 * to one prompt the later counts. A removed one has the value null.
 */
export type PromptContent = z.output<typeof contentSchema>;
export interface SavedPrompt extends PromptContent {
  id: string;
}

export const promptSettingName = (id: string) => prefix + id;

/** The id of the prompt that a setting keeps, or undefined for any other setting. */
export const promptOfSetting = (name: string) =>
  name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : undefined;

/** The prompt a value holds, or undefined for a removed one and for what this version cannot read. */
export const readPrompt = (value: unknown): PromptContent | undefined =>
  contentSchema.safeParse(value).data;

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Whether every server takes a prompt of this size. */
export const promptFits = (content: PromptContent) => bytes(content) <= maxSavedSettingValueBytes;

export const promptsFit = (contents: readonly PromptContent[]) =>
  bytes(contents) <= maxSavedPromptsBytes;
