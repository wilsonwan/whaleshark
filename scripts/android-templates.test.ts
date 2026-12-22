import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vite-plus/test";
import { templates } from "../apps/web/src/schedules/template-list.ts";
import { convertTemplates } from "./android-templates-convert.ts";

test("a template becomes Kotlin that says the same", () => {
  const kotlin = convertTemplates([
    {
      id: "one",
      name: 'A "name"',
      line: "What it does",
      when: { kind: "daily", days: ["mon", "fri"], at: "08:30" },
      target: "new",
      worktree: true,
      prompt: "Costs $5",
      script: 'run="${base}"\nexit 1\n',
    },
  ]);
  expect(kotlin).toContain(
    [
      "  AutomationTemplate(",
      '    "one",',
      '    "A \\"name\\"",',
      '    "What it does",',
      '    TemplateTime.Daily(listOf("mon", "fri"), "08:30"),',
      "    false,",
      "    true,",
      '    "Costs \\$5",',
      '    "run=\\"\\${base}\\"\\nexit 1\\n",',
      "  ),",
    ].join("\n"),
  );
});

test("the script writes every template of the desktop app", () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-templates-"));
  try {
    const out = join(folder, "theme", "AutomationTemplates.kt");
    execFileSync(process.execPath, [
      fileURLToPath(new URL("android-templates.ts", import.meta.url)),
      out,
    ]);
    expect(readFileSync(out, "utf8")).toBe(convertTemplates(templates));
    expect(convertTemplates(templates).match(/^ {2}AutomationTemplate\($/gm)).toHaveLength(
      templates.length,
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
