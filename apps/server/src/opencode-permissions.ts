import { join } from "node:path";
import type { PermissionMode } from "@whaleshark/protocol";
import { fields, OpenCodeError } from "./opencode-http.ts";

export type Rule = { action: string; resource: string; effect: "ask" | "allow" | "deny" };

const unreadable = "Whaleshark could not read OpenCode's permission settings.";

/** OpenCode takes the last rule that fits. */
export function onlyToolsRules(actions: readonly string[]): Rule[] {
  return [
    { action: "*", resource: "*", effect: "deny" },
    ...actions.map((action): Rule => ({ action, resource: "*", effect: "allow" })),
  ];
}

export function permissions(
  mode: PermissionMode,
  config: unknown,
  home: string,
  actions: readonly string[] = [],
): Rule[] {
  if (mode === "full-access") return [{ action: "*", resource: "*", effect: "allow" }];
  const rules: Rule[] = [
    { action: "*", resource: "*", effect: "ask" },
    // A subagent works in a session of its own, and its requests do not reach this one.
    { action: "subagent", resource: "*", effect: "deny" },
  ];
  if (mode === "accept-edits") {
    // OpenCode reports local edits relative to the session directory. Its * also matches slashes.
    rules.push({ action: "edit", resource: "*", effect: "allow" });
    for (const resource of ["/*", "..", "../*", "*/../*", "*/..", "*:*", "~*", ".", ""])
      rules.push({ action: "edit", resource, effect: "ask" });
  }

  for (const action of actions) rules.push({ action, resource: "*", effect: "allow" });

  function append(value: unknown) {
    if (value === undefined) return;
    if (!Array.isArray(value)) throw new OpenCodeError(unreadable);
    for (const rule of value) {
      if (
        !fields(rule) ||
        typeof rule.action !== "string" ||
        typeof rule.resource !== "string" ||
        (rule.effect !== "deny" && rule.effect !== "allow" && rule.effect !== "ask")
      )
        throw new OpenCodeError(unreadable);
      if (rule.effect !== "deny") continue;
      const { action } = rule;
      let resource = rule.resource;
      if (["edit", "read", "external_directory"].includes(action)) {
        if (resource === "~" || resource === "$HOME") resource = home;
        else if (resource.startsWith("~/")) resource = join(home, resource.slice(2));
        else if (/^\$HOME[/\\]/.test(resource)) resource = join(home, resource.slice(6));
      }
      rules.push({ action, resource, effect: "deny" });
    }
  }

  if (!Array.isArray(config)) throw new OpenCodeError(unreadable);
  for (const entry of config) {
    if (!fields(entry)) throw new OpenCodeError(unreadable);
    if (entry.type === "directory") continue;
    if (entry.type !== "document" || !fields(entry.info)) throw new OpenCodeError(unreadable);
    append(entry.info.permissions);
    const agents = entry.info.agents;
    if (agents === undefined) continue;
    if (!fields(agents)) throw new OpenCodeError(unreadable);
    for (const agent of Object.values(agents)) {
      if (!fields(agent)) throw new OpenCodeError(unreadable);
      append(agent.permissions);
    }
  }
  return rules;
}
