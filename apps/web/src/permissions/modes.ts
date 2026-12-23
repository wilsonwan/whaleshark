import {
  permissionModes,
  projectTrusts,
  type ModeEnforcer,
  type OfferedMode,
  type PermissionMode,
  type ProjectTrust,
} from "@whaleshark/protocol";

export { permissionModes, projectTrusts, type OfferedMode, type PermissionMode, type ProjectTrust };

export const modeNames: Record<PermissionMode, string> = {
  ask: "Ask for everything",
  "accept-edits": "Accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

/** What a mode lets through, in one short line that follows its name. */
export const modeSummaries: Record<PermissionMode, string> = {
  ask: "asks before edits and before commands that do more than read",
  "accept-edits": "edits in the session's folder go through, most else asks first",
  auto: "the agent decides when to ask",
  "full-access": "the agent acts without asking first",
};

/** What happens in a mode, as one sentence that stands by itself. The Android app says the same. */
export const modeSentences: Record<PermissionMode, string> = {
  ask: "You approve every command and every change.",
  "accept-edits": "Changes files in the project without asking, and asks before most else.",
  auto: "The agent decides when to ask you.",
  "full-access":
    "Runs commands and changes files without asking. Quickest, and right for a project you can restore with Git.",
};

export const isPermissionMode = (mode: string): mode is PermissionMode =>
  (permissionModes as readonly string[]).includes(mode);

/** A mode's name, or its id for a mode this app does not know. */
export const modeName = (mode: string): string => (isPermissionMode(mode) ? modeNames[mode] : mode);

export const enforcerDescriptions: Record<ModeEnforcer, string> = {
  agent: "The agent enforces this mode.",
  app: "Whaleshark enforces this mode.",
};

export const trustNames: Record<ProjectTrust, string> = {
  ask: "Ask first",
  trusted: "Trusted",
  untrusted: "Not trusted",
};

export const fallbackDefaultMode: PermissionMode = "full-access";

/**
  The mode a new session starts in, by the server's rule: the preferred mode when offered, else
  the most permissive offered mode below it on the ladder, else the least permissive offered mode.
  A preferred mode this app does not know counts as the fallback default. Null when nothing is
  offered.
*/
export function startingMode(
  offered: readonly PermissionMode[],
  preferred: string | null,
): PermissionMode | null {
  const wanted =
    preferred !== null && isPermissionMode(preferred) ? preferred : fallbackDefaultMode;
  const limit = permissionModes.indexOf(wanted);
  const ordered = permissionModes.filter((mode) => offered.includes(mode));
  return (
    ordered.filter((mode) => permissionModes.indexOf(mode) <= limit).at(-1) ?? ordered[0] ?? null
  );
}
