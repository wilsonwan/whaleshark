import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Template, TemplateTime } from "../apps/web/src/schedules/template-list.ts";

const text = (value: string) => JSON.stringify(value).replaceAll("$", "\\$");

const list = (values: readonly string[]) => `listOf(${values.map(text).join(", ")})`;

function time(when: TemplateTime) {
  if (when.kind === "every") return `TemplateTime.Every(${when.minutes})`;
  if (when.kind === "tomorrow") return `TemplateTime.Tomorrow(${when.hour})`;
  return `TemplateTime.Daily(${list(when.days)}, ${text(when.at)})`;
}

/** The templates of the desktop app as Kotlin source. */
export function convertTemplates(templates: readonly Template[]): string {
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "sealed interface TemplateTime {",
    "  data class Daily(val days: List<String>, val at: String) : TemplateTime",
    "",
    "  data class Every(val minutes: Int) : TemplateTime",
    "",
    "  data class Tomorrow(val hour: Int) : TemplateTime",
    "}",
    "",
    "class AutomationTemplate(",
    "  val id: String,",
    "  val name: String,",
    "  val line: String,",
    "  val time: TemplateTime,",
    "  val continues: Boolean,",
    "  val worktree: Boolean,",
    "  val prompt: String,",
    "  val script: String?,",
    ")",
    "",
    "val automationTemplates = listOf(",
    ...templates.flatMap((template) => [
      "  AutomationTemplate(",
      `    ${text(template.id)},`,
      `    ${text(template.name)},`,
      `    ${text(template.line)},`,
      `    ${time(template.when)},`,
      `    ${template.target === "self"},`,
      `    ${template.worktree},`,
      `    ${text(template.prompt)},`,
      `    ${template.script === undefined ? "null" : text(template.script)},`,
      "  ),",
    ]),
    ")",
    "",
  ].join("\n");
}

/** Writes the Kotlin file, creating its folder. */
export function writeTemplates(templates: readonly Template[], outPath: string) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, convertTemplates(templates));
}
