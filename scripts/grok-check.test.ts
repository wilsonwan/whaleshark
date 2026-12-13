import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, onTestFinished } from "vite-plus/test";
import { acpStandInPath, grokStandInVersion } from "../apps/server/src/test-setups.ts";
import { runAcpCheck, checkedAgents } from "./acp-check.ts";
import { grokReport } from "./grok-check.ts";

test.each([false, true])(
  "the Grok Build check uses only the isolated stand-in, approvals %s",
  async (approvals) => {
    const home = await mkdtemp(join(tmpdir(), "g-"));
    onTestFinished(() => rm(home, { recursive: true, force: true }));
    const bin = join(home, "bin");
    await mkdir(bin);
    const executable = (name: string, script: string) =>
      writeFile(join(bin, name), "#!/bin/sh\n" + script + "\n", { mode: 0o700 });
    await executable("shell", 'exec /bin/sh -c "$3"');
    await executable("env", 'exec /usr/bin/env -i HOME="$HOME" PATH="$PATH" /usr/bin/env "$@"');
    await executable(
      "grok",
      `exec "${process.execPath}" --disable-sigusr1 "${acpStandInPath}" "${grokStandInVersion}" 0 ${approvals ? "load" : "resume"},close,check "$@"`,
    );
    expect(checkedAgents.grok.configFiles).toEqual([]);
    const lines: string[] = [];
    const exit = await runAcpCheck({
      agent: "grok",
      approvals,
      env: { HOME: home, PATH: bin, SHELL: join(bin, "shell"), TMPDIR: home },
      root: home,
      out: (l) => lines.push(l),
      answer: async ({ details }) => {
        if (details.kind !== "approval") throw new Error("unexpected question");
        const allow = !details.title.includes("denied");
        return { kind: "approval", choice: details.choices.find((c) => c.allows === allow)!.id };
      },
    });
    const report = lines.join("\n");
    expect(exit, report).toBe(0);
    expect(report).toContain("permissionMode default");
    expect(report).toContain(approvals ? "session/load: observed" : "session/resume: observed");
    expect(report).not.toMatch(/stand-in-session|[a-f0-9]{48}|option-[a-z]|@example/u);
    expect(lines.every((l) => l.length <= 600)).toBe(true);
  },
  60000,
);

test("unrelated and unrecognised data cannot establish a session or appear in the report", () => {
  const report = grokReport(
    [
      {
        session: "other",
        direction: "from",
        message: { method: "_x.ai/hooks/event", params: { permissionMode: "default" } },
      },
      { session: "one", direction: "to", message: { id: 1, method: "initialize" } },
      {
        session: "one",
        direction: "from",
        message: {
          id: 1,
          result: { authMethods: Array.from({ length: 51 }, () => ({ id: "private" })) },
        },
      },
    ],
    "one",
  );
  expect(report[0].passed).toBe(false);
  expect(JSON.stringify(report)).not.toContain("private");
});
