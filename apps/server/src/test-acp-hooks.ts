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

export const conversationHooks: AcpHooks = {
  ...acpTest,
  modes: { ask: "default", "full-access": "app" },
  fullAccessBase: "accept-edits",
  models: true,
  inspectLevels: true,
  defaults: { model: "one", level: (id) => (id === "four" ? null : "low") },
  compactCommand: "compact",
  commands: true,
  contextUsage: true,
  images: true,
  files: true,
  hiddenCommands: ["unsafe"],
  steer: {
    metadata: (token) => ({ receipt: token }),
    receipt: (update) =>
      update.sessionUpdate === "accepted" && typeof update.token === "string"
        ? update.token
        : undefined,
  },
};
