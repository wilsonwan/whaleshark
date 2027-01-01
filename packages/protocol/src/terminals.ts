import { folderCommandSchema } from "./folder-commands.ts";
import { z } from "zod";
import { maxTransfer } from "./frame.ts";
import { gitTargetSchema } from "./git.ts";
import { boundedText, safeCount } from "./messages.ts";
import { realPathSchema } from "./paths.ts";

export const maxTerminalsPerTarget = 8;
/** The most terminals the machine holds. */
export const maxTerminals = 32;
export const minTerminalCols = 20;
export const maxTerminalCols = 400;
export const minTerminalRows = 5;
export const maxTerminalRows = 200;
/** The most bytes of one `terminals.input`, as UTF-8. */
export const maxTerminalInputBytes = 65_536;
/** The longest title, in characters. */
export const maxTerminalTitleLength = 200;
/** The longest terminal id, in characters. */
export const maxTerminalIdLength = 64;
/** The most lines of one `terminals.read`. */
export const maxTerminalReadLines = 1000;
/** The most bytes of the lines of one `terminals.read` together, as UTF-8. */
export const maxTerminalReadBytes = 64 * 1024;
export const terminalOpenPageFeature = "terminal-open-page";
export const terminalReadFeature = "terminal-read";
export const maxTerminalSnapshotBytes = 4 * 1024 * 1024;
/** The most bytes of terminal output in one data frame: 64 KiB. */
export const maxTerminalFrameBytes = 64 * 1024;
/** The most open terminal transfers one connection holds. */
export const maxConnectionAttachments = 16;
/** The most open terminal transfers the server holds. */
export const maxServerAttachments = 256;

/** 1 to 64 ASCII letters, digits and hyphens. */
export const terminalIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9-]+$/, "expected ASCII letters, digits and hyphens")
  .min(1)
  .max(maxTerminalIdLength);

/** A transfer number a client chooses: an integer from 1 to 4,294,967,295. */
export const transferSchema = z.int().min(1).max(maxTransfer);

export const terminalTargetSchema = gitTargetSchema;

export const terminalColsSchema = z.int().min(minTerminalCols).max(maxTerminalCols);
export const terminalRowsSchema = z.int().min(minTerminalRows).max(maxTerminalRows);

export const terminalSizeSchema = z.object({
  cols: terminalColsSchema,
  rows: terminalRowsSchema,
});

function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return -1;
      i++;
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return -1;
    else bytes += 3;
    if (bytes > maxTerminalInputBytes) return bytes;
  }
  return bytes;
}

/** Text of 1 to 65,536 bytes as UTF-8, with no lone surrogate. Control characters are allowed. */
export const terminalInputSchema = z
  .string()
  .refine((text) => utf8Length(text) >= 1, "expected text with no lone surrogate")
  .refine(
    (text) => utf8Length(text) <= maxTerminalInputBytes,
    `expected at most ${maxTerminalInputBytes} bytes as UTF-8`,
  );

export const terminalStates = ["running", "exited", "lost"] as const;
export const terminalStartedBy = ["user", "agent"] as const;

export const jobNameSchema = boundedText(60)
  .refine((name) => !/[\p{Cc}\p{Cs}]/u.test(name))
  .meta({ minLength: 1, maxLength: 60 });

export const terminalSchema = z
  .object({
    /** Made by the terminal host. */
    id: terminalIdSchema,
    job: jobNameSchema.optional(),
    command: folderCommandSchema.optional(),
    /** The target it was created for, as the client sent it. */
    target: terminalTargetSchema,
    /** The saved command name or `Terminal <n>`, with `n` the smallest number from 1 not used by the target's others. */
    name: boundedText(32),
    /** The title the shell's programs set, with control characters removed, or null. */
    title: boundedText(maxTerminalTitleLength).nullable(),
    /** Short name of the foreground program. An idle interactive shell has none. */
    foreground: boundedText(64).optional(),
    shellWarning: boundedText(128).optional(),
    /** The real path of the working folder it started in. */
    folder: realPathSchema,
    startedBy: z.enum(terminalStartedBy),
    cols: terminalColsSchema,
    rows: terminalRowsSchema,
    state: z.enum(terminalStates),
    /** Present exactly when `state` is `exited`. */
    exit: z
      .object({
        /** The exit code, or null when a signal ended the shell. */
        code: z.int().nullable(),
        signal: boundedText(32).nullable(),
      })
      .optional(),
    /** The bytes of output the shell has printed since it started. */
    offset: safeCount(),
    /** Milliseconds since the epoch when an agent last typed into it, or null. */
    agentInputAt: safeCount().nullable(),
    /** Milliseconds since the epoch. */
    createdAt: safeCount(),
  })
  .refine((t) => !t.command || (!!t.target.session && !t.job), { path: ["command"] })
  .refine((t) => !t.job || t.target.session !== undefined, { path: ["job"] })
  .refine((terminal) => (terminal.state === "exited") === (terminal.exit !== undefined), {
    path: ["exit"],
    message: "expected exit exactly when the state is exited",
  });

export type Terminal = z.output<typeof terminalSchema>;
export function runningJob(terminal: Terminal): boolean {
  return !!terminal.job && terminal.state === "running";
}

export type TerminalState = Terminal["state"];
export type TerminalStartedBy = Terminal["startedBy"];

export const terminalsListParamsSchema = z.object({
  target: terminalTargetSchema.optional(),
  /** True subscribes the connection to `terminals.changed` and `terminals.removed`. */
  watch: z.boolean().optional(),
});
export const terminalsListResultSchema = z.object({
  /** Oldest first. */
  terminals: z.array(terminalSchema).max(maxTerminals),
});

export const terminalsCreateParamsSchema = z
  .object({
    job: jobNameSchema.optional(),
    command: folderCommandSchema.optional(),
    target: terminalTargetSchema,
    cols: terminalColsSchema,
    rows: terminalRowsSchema,
  })
  .refine((t) => !t.command || (!!t.target.session && !t.job), { path: ["command"] })
  .refine((t) => !t.job || t.target.session !== undefined, { path: ["job"] });
export const terminalsCreateResultSchema = z.object({ terminal: terminalSchema });

const snapshotBytesSchema = z.int().min(0).max(maxTerminalSnapshotBytes);

export const terminalsAttachParamsSchema = z.object({
  terminal: terminalIdSchema,
  /** Chosen by the client, unique among the connection's open transfers. */
  transfer: transferSchema,
});
export const terminalsAttachResultSchema = z.object({
  terminal: terminalSchema,
  /** The terminal's output offset at the moment of the snapshot. */
  offset: safeCount(),
  /** The bytes of snapshot that follow the reply in data frames. */
  snapshotBytes: snapshotBytesSchema,
});

export const terminalsDetachParamsSchema = z.object({ transfer: transferSchema });
export const terminalsDetachResultSchema = z.object({});

export const terminalsInputParamsSchema = z.object({
  terminal: terminalIdSchema,
  data: terminalInputSchema,
});
export const terminalsInputResultSchema = z.object({});

export const terminalsReadParamsSchema = z.object({
  /** The target that the terminal was created for. */
  target: terminalTargetSchema,
  terminal: terminalIdSchema,
});
export const terminalsReadResultSchema = z.object({
  /**
   * The scrollback and the screen without colours and other codes, oldest first. A line that the
   * terminal wrapped is one line.
   */
  lines: z.array(z.string().max(maxTerminalReadBytes)).max(maxTerminalReadLines),
  /** The reply is as large as it may be, so that older lines can be missing. */
  cut: z.boolean(),
});

export const terminalsResizeParamsSchema = z.object({
  terminal: terminalIdSchema,
  cols: terminalColsSchema,
  rows: terminalRowsSchema,
});
export const terminalsResizeResultSchema = z.object({ terminal: terminalSchema });

export const terminalsCloseParamsSchema = z.object({ terminal: terminalIdSchema });
export const terminalsCloseResultSchema = z.object({});

export const terminalsChangedSchema = z.object({ terminal: terminalSchema });
export const terminalsRemovedSchema = z.object({ terminal: terminalIdSchema });
export const terminalsResyncSchema = z.object({
  transfer: transferSchema,
  /** As in the reply to `terminals.attach`: a new snapshot and the output after it follow. */
  offset: safeCount(),
  snapshotBytes: snapshotBytesSchema,
});

export const terminalPageUrlSchema = boundedText(2048).refine((value) => {
  if (/[\s\p{Cc}\p{Cs}\\]|%(?![\da-f]{2})/iu.test(value)) return false;
  const authority = /^https?:\/\/([^/?#]+)/iu.exec(value)?.[1];
  if (!authority || authority.includes("@") || authority.endsWith(":")) return false;
  const url = URL.parse(value);
  return !!url && !!url.hostname && url.port !== "0" && !url.username && !url.password;
}, "expected a web address without credentials");

export const terminalsOpenPageSchema = terminalsAttachParamsSchema.extend({
  url: terminalPageUrlSchema,
});
