import { z } from "zod";
import {
  limitWindowSchema,
  maxLimitText,
  maxLimitWindows,
  type LimitWindow,
  type Limits,
} from "@whaleshark/protocol";
import type { AcpCommand, AcpHooks } from "./acp-hooks.ts";
import type { AcpProgram } from "./acp.ts";
import type { CheckOptions } from "./adapter.ts";
import type { TextCleaner } from "./clean-text.ts";
import { limitsCommand } from "./limits-command.ts";
import { log } from "./log.ts";

const failed = "Could not read the plan limits.";
const windowSchema = limitWindowSchema.extend({
  percentUsed: z.number().nonnegative().nullable(),
});

function checked(value: Limits, clean: TextCleaner): Limits {
  const display = (text: string) => clean.line(text, maxLimitText);
  const windows = new Map<string, LimitWindow>();
  let dropped = 0;
  for (const row of value.windows) {
    const parsed = windowSchema.safeParse({
      ...row,
      label: typeof row?.label === "string" ? display(row.label) : undefined,
      scope: typeof row?.scope === "string" ? display(row.scope) : row?.scope,
    });
    if (
      !parsed.success ||
      windows.size === maxLimitWindows ||
      windows.has(parsed.data.id) ||
      (parsed.data.percentUsed === null && parsed.data.resetsAt === null)
    )
      dropped++;
    else windows.set(parsed.data.id, parsed.data);
  }
  if (dropped) log(`Dropped ${dropped} invalid or excess ACP plan windows`);
  if (!windows.size) throw new Error(failed);
  return {
    ...(value.account && { account: value.account }),
    plan: value.plan ? display(value.plan) : null,
    banked: null,
    windows: [...windows.values()],
  };
}

type Prepare = (
  options: CheckOptions,
) => Promise<{ program: AcpProgram | undefined; env: CheckOptions["env"] }>;

export async function headlessCommand(
  options: CheckOptions,
  prepare: Prepare,
): Promise<AcpCommand> {
  const { signal } = options;
  signal.throwIfAborted();
  const { program, env } = await prepare(options);
  if (!program) throw new Error(failed);
  return (args, exchange) =>
    limitsCommand(
      program.command,
      [...program.args, ...args],
      signal,
      "whaleshark-acp-",
      () => env,
      "utf-8",
      exchange,
    );
}

export function acpLimits(read: NonNullable<AcpHooks["readLimits"]>, prepare: Prepare) {
  return async (options: CheckOptions) => {
    try {
      const result = await read(await headlessCommand(options, prepare), options.signal);
      options.signal.throwIfAborted();
      return checked(result, options.clean);
    } catch {
      throw new Error(failed);
    }
  };
}

export function quotaStop(
  hook: AcpHooks["limitStop"],
  { code, data }: { code: number; data?: unknown },
) {
  try {
    const result = hook?.({ code, data });
    if (
      result &&
      (result.resetsAt === null || (Number.isSafeInteger(result.resetsAt) && result.resetsAt >= 0))
    )
      return { resetsAt: result.resetsAt };
  } catch {
    return;
  }
}
