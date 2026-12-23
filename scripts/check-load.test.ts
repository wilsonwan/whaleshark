import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "vite-plus/test";

async function run(args: readonly string[]) {
  const child = spawn(process.execPath, args, {
    env: { NODE_COMPILE_CACHE: process.env.WHALESHARK_COMPILE_CACHE },
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => (output += text));
  child.stderr.setEncoding("utf8").on("data", (text: string) => (output += text));
  const [status] = (await once(child, "close")) as [number | null];
  return { status, output };
}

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
    "Error: Use --approvals, --conversation, --usage, --tools or omit the selection.",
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
  ["script-scope", ["--unknown"], 2, "Usage: node scripts/check-script-scope.ts"],
  ["memory-kill", ["--unknown"], 2, "Usage: node scripts/check-memory-kill.ts"],
] as const) {
  const script = `scripts/check-${name}.ts`;
  test.concurrent(`node ${script} ${args.join(" ")} reaches argument validation`, async ({
    expect,
  }) => {
    const result = await run([script, ...args]);
    expect(result.status).toBe(status);
    expect(result.output).toContain(message);
  });
}
