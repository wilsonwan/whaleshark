import { z } from "zod";

export const folderCommandsFeature = "folder-commands";
export const commandPagesFeature = "command-pages";
export const maxFolderCommands = 20;
export const maxCommandPageLength = 2048;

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

const fullAddress =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::([0-9]{1,5}))?(?:[/?#][!-[\]-~]*)?$/;
const typedAddress =
  /^(?:(https?):\/\/)?(localhost|0\.0\.0\.0|127\.0\.0\.1|\[::1\])(:[0-9]{1,5})?([/?#][^\s\p{Cc}\\]*)?$/iu;

const commandPageSchema = z
  .string()
  .max(maxCommandPageLength)
  .refine((text) => {
    const address = fullAddress.exec(text);
    const port = Number(address?.[1] ?? 80);
    return address !== null && port >= 1 && port <= 65535;
  });

/**
 * The full address of a page on the session's computer from what a person types, which may be only a
 * port. Undefined for every other host and for what is no address.
 */
export function readCommandPage(text: string): string | undefined {
  const typed = text.trim();
  const parts = typedAddress.exec(/^[0-9]{1,5}$/.test(typed) ? "localhost:" + typed : typed);
  if (!parts) return undefined;
  const [, scheme = "http", name, port = "", rest = ""] = parts;
  const host = name === "0.0.0.0" ? "localhost" : name;
  const address = `${scheme}://${host}${port}${rest}`;
  const page = URL.canParse(address) ? new URL(address).href : undefined;
  return commandPageSchema.safeParse(page).data;
}

const saved = folderCommandSchema.extend({
  cleanup: z.boolean().optional(),
  setup: z.boolean().optional(),
  waitForSetup: z.boolean().optional(),
});
const validWait = ({ setup, waitForSetup }: z.output<typeof saved>) =>
  !waitForSetup || setup === true;

export const savedCommandSchema = saved
  .extend({
    /** The address of its page, absent when it has none. One that cannot be read is left out. */
    page: commandPageSchema.optional().catch(undefined),
  })
  .refine(validWait);
export type SavedCommand = z.output<typeof savedCommandSchema>;

const commandList = <T extends z.ZodType<FolderCommand & { setup?: boolean; cleanup?: boolean }>>(
  command: T,
) =>
  z
    .array(command)
    .max(maxFolderCommands)
    .refine(
      (commands) => new Set(commands.map(({ name }) => name)).size === commands.length,
      "Choose a different name.",
    )
    .refine(
      (commands) => commands.filter((command) => command.cleanup).length <= 1,
      "Choose one command to run when archiving a worktree.",
    )
    .refine(
      (commands) => commands.filter((command) => command.setup).length <= 1,
      "Choose one command to run when creating a worktree.",
    );

export const savedCommandsSchema = commandList(savedCommandSchema);

/** A command as `projects.setChoices` takes it. */
export const commandChoicesSchema = commandList(
  saved
    .extend({
      /** Null for no page. Left out by a client that does not know this field. */
      page: commandPageSchema.nullable().optional(),
    })
    .refine(validWait),
);
export type CommandChoice = z.output<typeof commandChoicesSchema>[number];

export const repositoryDefaultsFeature = "repository-defaults";

export const repositoryCommandSchema = saved
  .extend({
    page: commandPageSchema.optional(),
  })
  .refine(validWait);

export const repositoryCommandsSchema = commandList(repositoryCommandSchema);

export const repositoryDefaultsSchema = z.object({
  icon: z.string().optional(),
  worktreeByDefault: z.boolean().optional(),
  commands: z
    .array(
      z.object({
        command: repositoryCommandSchema,
        state: z.enum(["pending", "approved", "changed", "blocked"]),
        previous: repositoryCommandSchema.optional(),
        reason: z.string().optional(),
      }),
    )
    .max(maxFolderCommands),
  error: z.object({ message: z.string(), line: z.number().int().positive().optional() }).optional(),
});
export type RepositoryDefaults = z.output<typeof repositoryDefaultsSchema>;

export function runnableCommands(project?: {
  commands?: readonly SavedCommand[] | undefined;
  repositoryDefaults?: RepositoryDefaults | undefined;
}) {
  return [
    ...(project?.commands ?? []),
    ...(project?.repositoryDefaults?.commands ?? []).flatMap(({ command, state }) =>
      state === "approved" ? [command] : [],
    ),
  ];
}
