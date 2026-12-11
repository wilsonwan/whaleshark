import type { MachineEntry } from "./entry";
import { opensshMissingMessage } from "./openssh";
import { runLimited } from "./run-limited";
import {
  configArguments,
  describeMaxBytes,
  describeTimeoutMs,
  parseConfigView,
  type TailnetDeps,
} from "./tailnet";
import { lastLine } from "./text";

/** What `ssh -G` reports for a machine, or why it could not be read. */
export type MachineView = { user: string; hostname: string; port: number } | { error: string };

export const unreadableConfigMessage = "The SSH configuration for this host could not be read.";

/** Reads the person's configuration for a machine with `ssh -G`, which connects nowhere. */
export async function describeMachine(
  entry: Pick<MachineEntry, "host" | "user" | "port">,
  deps: TailnetDeps,
): Promise<MachineView> {
  const run = await runLimited("ssh", [...(deps.extraArgs ?? []), ...configArguments(entry)], {
    timeoutMs: describeTimeoutMs,
    maxBytes: describeMaxBytes,
    env: deps.env,
    spawn: deps.spawn,
  });
  if (run.kind === "missing") return { error: opensshMissingMessage };
  if (run.kind === "failed") return { error: unreadableConfigMessage };
  const { user, hostname, port } = parseConfigView(run.output);
  if (user === undefined || hostname === undefined || port === undefined) {
    return {
      error:
        run.exitCode === 0
          ? unreadableConfigMessage
          : lastLine(run.output) || unreadableConfigMessage,
    };
  }
  return { user, hostname, port };
}
