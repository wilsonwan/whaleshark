import { maxCommandDescriptionLength } from "@whaleshark/protocol";
import { readCommands } from "./agent-commands.ts";
import { cutString } from "./item-size.ts";
import { fields } from "./pi-rpc.ts";

export function piCommands(value: unknown, drop: (reason: string) => void) {
  const extensions = new Set<string>();
  if (Array.isArray(value)) {
    for (const [i, entry] of (value as unknown[]).entries()) {
      if (!fields(entry)) continue;
      const { name, description, source } = entry;
      if (source === "extension" && typeof name === "string") extensions.add(name);
      value[i] = {
        name,
        description:
          typeof description === "string" && description
            ? cutString(description, maxCommandDescriptionLength).replace(/\p{Cc}/gu, " ")
            : null,
        hint: null,
      };
    }
  }
  const commands = readCommands(value, drop);
  if (commands)
    return {
      commands,
      extensions: new Set(commands.map((c) => c.name).filter((name) => extensions.has(name))),
    };
}
