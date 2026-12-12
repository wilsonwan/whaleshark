import { isObject } from "./acp-updates.ts";
import type { AcpHooks } from "./acp-hooks.ts";

export const antigravity: AcpHooks = {
  id: "antigravity",
  name: "Antigravity",
  setup: {
    install: {
      command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      docs: "https://antigravity.google/docs/cli/tutorial",
    },
  },
  program: { file: "agy" },
  args: ["acp"],
  images: true,
  contextUsage: true,
  hiddenCommands: ["plan", "mode", "model", "effort", "permissions", "sandbox", "trust"],
  minimumVersion: "antigravity",
  signedIn: { args: ["login", "--status"], signedIn: [0], signedOut: [1] },
  modes: { ask: "default", "accept-edits": "accept-edits", auto: "auto", "full-access": "app" },
  untrusted: "refuse",
  modeAllowed(mode, options) {
    return options.every((option) => {
      if (!isObject(option)) return true;
      const value = option.currentValue;
      if (option.id === "enableTerminalSandbox" && mode === "full-access")
        return value === false || value === "off" || value === "false";
      if (option.id !== "toolPermission" || value === "request-review") return true;
      if (value === "proceed-in-sandbox") return mode === "auto";
      return value === "strict" && mode === "ask";
    });
  },
  tool(call, mapped) {
    if (
      (mapped.kind !== "command" && mapped.kind !== "other") ||
      call.input.json === null ||
      call.input.command !== null
    )
      return;
    const input: unknown = JSON.parse(call.input.json);
    if (
      input &&
      typeof input === "object" &&
      "CommandLine" in input &&
      typeof input.CommandLine === "string"
    ) {
      return {
        kind: "command",
        command: input.CommandLine,
        exitCode: call.output.exitCode,
        output: mapped.output,
        outputTruncated: mapped.outputTruncated,
      };
    }
  },
  fullAccessBase: "accept-edits",
};
