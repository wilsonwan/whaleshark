import { z } from "zod";

export const folderCommandsFeature = "folder-commands";
export const maxFolderCommands = 20;

const singleLine = (limit: number) =>
  z
    .string()
    .max(limit)
    .refine((value) => !!value.trim() && !/[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value));

export const folderCommandSchema = z.object({
  name: singleLine(32).refine((name) => name.trim() === name),
  line: singleLine(1024),
});
export type FolderCommand = z.output<typeof folderCommandSchema>;

export const folderCommandsSchema = z
  .array(folderCommandSchema)
  .max(maxFolderCommands)
  .refine(
    (commands) => new Set(commands.map((command) => command.name)).size === commands.length,
    "Choose a different name.",
  );
