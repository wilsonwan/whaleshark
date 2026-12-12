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
  minimumVersion: "antigravity",
  signedIn: { args: ["login", "--status"], signedIn: [0], signedOut: [1] },
  fullAccessBase: "accept-edits",
};
