import { z } from "zod";
import { boundedText } from "./messages.ts";

/** The permission modes of this version, from the least to the most permissive. */
export const permissionModes = ["ask", "accept-edits", "auto", "full-access"] as const;
export type PermissionMode = (typeof permissionModes)[number];

export const permissionModeSchema = z.enum(permissionModes);

export const maxModeIdLength = 64;

/** Who holds a mode to its rules: the agent itself, or the app that runs it. */
export const modeEnforcers = ["agent", "app"] as const;
export type ModeEnforcer = (typeof modeEnforcers)[number];

export type OfferedMode = { mode: PermissionMode; enforcedBy: ModeEnforcer };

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

/** What trusting a project's folder means, as a trust request says it. */
export const trustWhyText =
  "Trusting this folder lets an agent that starts here run the folder's own agent settings, hooks and MCP servers.";

export const projectTrustSchema = z.enum(projectTrusts);

/** The longest trust a client reads, in characters. */
export const maxProjectTrustLength = 64;

/** A trust as a client reads it. A value this version does not know is read as `ask`. */
export const projectTrustReadSchema = boundedText(maxProjectTrustLength).transform(
  (trust): ProjectTrust =>
    (projectTrusts as readonly string[]).includes(trust) ? (trust as ProjectTrust) : "ask",
);
