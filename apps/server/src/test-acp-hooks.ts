import type { AcpHooks } from "./acp-hooks.ts";
import type { Version } from "./agent-versions.ts";
import { copilot } from "./copilot.ts";

export const acpTestMinimumVersion: Version = [1, 0, 0];

export const acpTest: AcpHooks = {
  id: "acptest",
  name: "ACP test agent",
  program: { file: "acp-test-agent" },
  args: ["serve-acp"],
  minimumVersion: "acptest",
};

export const simulatedCopilot: AcpHooks = {
  ...copilot,
  modes: { ask: "interactive", auto: "assisted", "full-access": "app" },
  modeAllowed: (mode, options) =>
    mode !== "full-access" || copilot.modeAllowed?.(mode, options) === true,
};
