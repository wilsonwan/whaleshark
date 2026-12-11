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
