import { z } from "zod";
import { boundedText } from "./messages.ts";

/** The permission modes of this version, from the least to the most permissive. */
export const permissionModes = ["ask", "accept-edits", "auto", "full-access"] as const;
export type PermissionMode = (typeof permissionModes)[number];

/** A mode a client sends: one of the ladder. */
export const permissionModeSchema = z.enum(permissionModes);

/** The longest mode id, in characters. */
export const maxModeIdLength = 64;

/** Who holds a mode to its rules: the agent itself, or the app that runs it. */
export const modeEnforcers = ["agent", "app"] as const;
export type ModeEnforcer = (typeof modeEnforcers)[number];

export type OfferedMode = { mode: PermissionMode; enforcedBy: ModeEnforcer };

/** The most modes an agent offers. */
export const maxOfferedModes = 64;

/**
 * The modes an agent offers, in ladder order. An entry whose mode or enforcer this version does
 * not know is left out, so that an older client meets a newer server's modes without failing.
 */
export const offeredModesSchema = z
  .array(z.object({ mode: boundedText(maxModeIdLength), enforcedBy: boundedText(maxModeIdLength) }))
  .max(maxOfferedModes)
  .transform((entries): OfferedMode[] => {
    const known: OfferedMode[] = [];
    for (const entry of entries) {
      if (
        (permissionModes as readonly string[]).includes(entry.mode) &&
        (modeEnforcers as readonly string[]).includes(entry.enforcedBy)
      ) {
        known.push({
          mode: entry.mode as PermissionMode,
          enforcedBy: entry.enforcedBy as ModeEnforcer,
        });
      }
    }
    return known;
  });

/** Whether a project's folder may run its own agent settings, hooks and MCP servers. */
export const projectTrusts = ["ask", "trusted", "untrusted"] as const;
export type ProjectTrust = (typeof projectTrusts)[number];

/** A trust a client sends: one of the three. */
export const projectTrustSchema = z.enum(projectTrusts);

/** A trust as a client reads it. A value this version does not know is read as `ask`. */
export const projectTrustReadSchema = boundedText(64).transform((trust): ProjectTrust =>
  (projectTrusts as readonly string[]).includes(trust) ? (trust as ProjectTrust) : "ask",
);
