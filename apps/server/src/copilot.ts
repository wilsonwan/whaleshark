import type { AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";

export function copilotPolicy(options: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const option of options) {
    if (!isObject(option) || typeof option.id !== "string" || seen.has(option.id)) return false;
    seen.add(option.id);
    if (option.id === "sandbox" || option.id === "allow_all") {
      if (
        option.type !== "select" ||
        option.currentValue !== "off" ||
        !Array.isArray(option.options) ||
        !option.options.some((entry: unknown) => isObject(entry) && entry.value === "off")
      )
        return false;
    } else if (option.category === "permissions") return false;
  }
  return seen.has("sandbox") && seen.has("allow_all");
}

export const copilot: AcpHooks = {
  id: "copilot",
  name: "GitHub Copilot CLI",
  program: { file: "copilot" },
  args: ["--acp"],
  minimumVersion: "copilot",
  clientMeta: { "github.com/copilot": { interactive: true } },
  fullAccessBase: "interactive",
  modeAllowed: (mode, options) => mode === "full-access" && copilotPolicy(options),
};
