import { spawnSync } from "node:child_process";
import { expect, test } from "vite-plus/test";

const acpUsage = "Error: Usage: node scripts/check-acp.ts [agent] [--approvals | --usage]";

for (const [name, args, status, message] of [
  ["acp", ["copilot", "grok"], 1, acpUsage],
  ["acp", ["--approvals", "--usage"], 1, acpUsage],
  [
    "agent-setup",
    [],
    2,
    "Run node scripts/check-agent-setup.ts <agent> [--install] in a terminal.",
  ],
  ["cloud-dictation", [], 1, "Usage: node scripts/check-cloud-dictation.ts --provider"],
  [
    "codex",
    ["invalid"],
    1,
    "Error: Use check-codex.ts [conversation|approvals|tools|usage|subagents]",
  ],
  ["dictation", ["--dictate"], 2, "--dictate needs --data, the data folder the server runs on"],
  ["forge-reads", [], 1, "invalid_params"],
  [
    "opencode",
    ["invalid"],
    1,
    "Error: Use --approvals, --conversation, --usage or omit the selection.",
  ],
  [
    "server-bundle",
    ["--bundle"],
    2,
    "Usage: node scripts/check-server-bundle.ts [--bundle <folder>]",
  ],
  [
    "user-service",
    ["--bundle"],
    2,
    "Usage: node scripts/check-user-service.ts [--bundle <folder>]",
  ],
] as const) {
  const script = `scripts/check-${name}.ts`;
  test(`node ${script} ${args.join(" ")} reaches argument validation`, () => {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { NODE_COMPILE_CACHE: process.env.WHALESHARK_COMPILE_CACHE },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(status);
    expect(result.stdout + result.stderr).toContain(message);
  });
}
