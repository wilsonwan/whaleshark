import { isOldRemoval, sharedProjectsFeature, unusedProjectSettings } from "@whaleshark/protocol";
import type { Kept } from "../saved-settings";
import { type Project, ready, type SourceMachine } from "../sessions";
import type { Bringing } from "./bringing";

/**
 * The keys of the projects that the person's computers have or are to get. Undefined while one of
 * them cannot tell, because it is not connected or its server knows no keys.
 */
export function keysInUse(
  machines: readonly Pick<SourceMachine, "active" | "connection">[],
  projects: readonly Project[],
  bringing: readonly Bringing[],
): ReadonlySet<string> | undefined {
  const canTell = ({ active, connection }: (typeof machines)[number]) =>
    active &&
    ready(connection) &&
    connection.source === "server" &&
    connection.state.state === "connected" &&
    connection.state.features.includes(sharedProjectsFeature);
  if (!machines.length || !machines.every(canTell)) return undefined;
  return new Set([
    ...projects.flatMap(({ sharedKey }) => sharedKey ?? []),
    ...bringing.map(({ key }) => key),
  ]);
}

/** Removes what was shared about projects that are on no computer any more, for every device. */
export function forgetUnused(kept: Kept, keys: ReadonlySet<string>) {
  const now = kept.now();
  const settings = kept.names().flatMap((name) => {
    const { value, stamp } = kept.get(name) ?? {};
    return stamp ? [{ name, value, stamp }] : [];
  });
  for (const setting of settings) if (isOldRemoval(setting, now)) kept.remove(setting.name);
  for (const name of unusedProjectSettings(settings, keys, now)) kept.change(name, null);
}
