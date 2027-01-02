import { isDeepStrictEqual } from "node:util";
import { antigravityPlan } from "./usage/cli-plans.ts";
import { isObject } from "./acp-updates.ts";
import type { AcpHooks } from "./acp-hooks.ts";

const commandField = "CommandLine";

export const antigravity: AcpHooks = {
  id: "antigravity",
  readLimits: antigravityPlan,
  name: "Antigravity",
  setup: {
    signIn: { args: ["login", "--no-browser"] },
    install: {
      command: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
      docs: "https://antigravity.google/docs/cli/tutorial",
      update: ["update"],
      windows: { command: "irm https://antigravity.google/cli/install.ps1 | iex" },
    },
  },
  program: { file: "agy" },
  args: ["acp"],
  tools: true,
  uniqueServerName: true,
  listToolsOnce: true,
  mcpTool({ name, kind, args, rawInput }) {
    if (
      name !== "call_mcp_tool" ||
      kind !== "execute" ||
      !isObject(args) ||
      !isDeepStrictEqual(args, rawInput)
    )
      return;
    const { ServerName: server, ToolName: tool } = args;
    if (typeof server === "string" && typeof tool === "string") return { server, tool };
  },
  images: true,
  files: true,
  models: true,
  inspectLevels: true,
  forget: {
    args: ["conversations", "clean", "--yes"],
    accepts: (id) => /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(id),
    afterExit: { notFound: (id) => 'Error: conversation "' + id + '" not found' },
  },
  reopenMode: (mode) =>
    mode === "ask"
      ? {
          mode: "accept-edits",
          text: "Antigravity does not offer ask. This session now uses accept-edits.",
        }
      : undefined,
  sessionModelDefaults: true,
  commandField,
  omitInputFields: ["WaitMsBeforeAsync", "toolSummary"],
  contextUsage: true,
  hiddenCommands: ["plan", "mode", "model", "effort", "permissions", "sandbox", "trust"],
  minimumVersion: "antigravity",
  signedIn: { args: ["login", "--status"], signedIn: [0], signedOut: [1] },
  modes: { "accept-edits": "default", auto: "auto", "full-access": "app" },
  untrusted: "refuse",
  modeAllowed(mode, options) {
    return options.every((option) => {
      if (!isObject(option)) return true;
      const value = option.currentValue;
      if (option.id === "enableTerminalSandbox" && mode === "full-access")
        return value === false || value === "off" || value === "false";
      if (option.id !== "toolPermission" || value === "request-review") return true;
      if (value === "proceed-in-sandbox") return mode === "auto";
      return false;
    });
  },
  tool(call, mapped) {
    if (mapped.kind !== "command" || call.input.json === null || call.input.command !== null)
      return;
    if (call.name === "call_mcp_tool") {
      return {
        kind: "other",
        name: call.name,
        summary: call.title,
        input: call.input.json,
        output: mapped.output,
        outputTruncated: mapped.outputTruncated,
      };
    }
    const input: unknown = JSON.parse(call.input.json);
    if (isObject(input) && typeof input[commandField] === "string") {
      return {
        kind: "command",
        command: input[commandField],
        exitCode: call.output.exitCode,
        output: mapped.output,
        outputTruncated: mapped.outputTruncated,
      };
    }
  },
  fullAccessBase: "default",
};
