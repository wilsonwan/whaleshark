import {
  acpAuthentication,
  acpCommand,
  envNameSchema,
  type Result,
  type AcpSelection,
} from "@whaleshark/protocol";
import { z } from "zod";
import type { TextCleaner } from "./clean-text.ts";
import { isObject } from "./acp-updates.ts";
import { readId } from "./acp-answers.ts";
import { modelOptions } from "./acp-models.ts";

export type Offers = Result<"agents.acpOffers">;
export type Options = Offers["options"];
export const legacyMode = "acp:legacy-mode";
export function confirmedMode(reply: unknown, value: string, reported?: unknown) {
  if (!isObject(reply)) return false;
  const mode = isObject(reply.modes) ? reply.modes.currentModeId : undefined;
  return [reported, reply.currentModeId, mode].every(
    (item) => item === undefined || item === value,
  );
}

export function selections(answer: unknown, clean: TextCleaner): Options {
  const result: Options = [];
  if (!isObject(answer)) return result;
  const config: unknown[] = Array.isArray(answer.configOptions)
    ? [...(answer.configOptions as unknown[])]
    : [];
  const model = modelOptions(answer, clean, true);
  const idOf = (input: unknown) => {
    const id = readId(input);
    return id && clean.whole(id) === id && acpAuthentication.shape.id.safeParse(id).success
      ? id
      : undefined;
  };
  const label = (value: unknown) =>
    typeof value === "string" && value ? clean.line(value, 512) : undefined;
  const modes = answer.modes;
  const legacy =
    isObject(modes) &&
    Array.isArray(modes.availableModes) &&
    !config.some((row) => isObject(row) && row.category === "mode");
  if (legacy)
    config.push({
      id: legacyMode,
      name: "Mode",
      type: "select",
      category: "mode",
      currentValue: modes.currentModeId,
      options: modes.availableModes,
    });
  for (const row of config) {
    if (!isObject(row) || row.type !== "select" || !Array.isArray(row.options)) continue;
    const id = idOf(row.id);
    const currentValue = idOf(row.currentValue);
    if (
      !id ||
      !currentValue ||
      id === model?.modelId ||
      id === model?.levelId ||
      (!legacy && id === legacyMode) ||
      config.some((other) => other !== row && isObject(other) && other.id === id)
    )
      continue;
    const choices: Options[number]["choices"] = [];
    function append(item: unknown, group?: string) {
      if (!isObject(item)) return;
      const value = idOf(id === legacyMode ? item.id : item.value);
      if (!value || choices.some((c) => c.value === value)) return;
      const name = label(item.name) ?? value;
      const description =
        label(item.description) ??
        (isObject(row) && row.category === "mode"
          ? `Use ${name} for this session. Permissions stay separate.`
          : undefined);
      choices.push({ value, name, ...(description && { description }), ...(group && { group }) });
    }
    for (const entry of row.options as unknown[]) {
      if (isObject(entry) && Array.isArray(entry.options)) {
        for (const child of entry.options) append(child, label(entry.name) ?? label(entry.group));
      } else append(entry);
    }
    if (choices.some((c) => c.value === currentValue)) {
      const description = label(row.description);
      result.push({
        id,
        name: clean.line(label(row.name) ?? id, 128),
        currentValue,
        choices,
        ...(description && { description }),
      });
    }
  }
  return result;
}
export function invalidChoice(options: Options, choices: AcpSelection) {
  for (const { id, value } of choices) {
    const option = options.find((row) => row.id === id);
    if (!option?.choices.some((item) => item.value === value))
      return `The agent no longer offers this choice for ${option?.name ?? id}.`;
  }
}
export type ChoiceCheck = { saved: AcpSelection; requested: AcpSelection };
export function combinedChoices({ saved, requested }: ChoiceCheck): AcpSelection {
  return [...new Map([...saved, ...requested].map((item) => [item.id, item])).values()];
}
export function mergedChoices(options: Options, check: ChoiceCheck): AcpSelection {
  return combinedChoices(check).filter((item) => !invalidChoice(options, [item]));
}
export function selectedOptions(options: Options, choices: AcpSelection) {
  const kept = mergedChoices(options, { saved: choices, requested: [] });
  return options.map((row) => ({
    ...row,
    currentValue: kept.find((item) => item.id === row.id)?.value ?? row.currentValue,
  }));
}
const terminal = z.object({
  args: acpCommand.shape.args.default([]),
  env: z
    .record(
      envNameSchema,
      z
        .string()
        .max(4096)
        .regex(/^[^\0]*$/),
    )
    .default({}),
});
export function methodsOffered(reply: unknown, clean: TextCleaner) {
  const auth: Offers["auth"] = [];
  const terminals = new Map<string, z.output<typeof terminal>>();
  const rows: unknown[] =
    isObject(reply) && Array.isArray(reply.authMethods) ? reply.authMethods : [];
  for (const row of rows) {
    if (!isObject(row)) continue;
    const item = acpAuthentication.safeParse(row).data;
    if (
      !item ||
      clean.line(item.id) !== item.id ||
      rows.some((other) => other !== row && isObject(other) && other.id === item.id)
    )
      continue;
    const method = { id: item.id, name: clean.line(item.name, 128) };
    if (row.type === "terminal") {
      const extra = terminal.safeParse(row).data;
      if (!extra) continue;
      terminals.set(item.id, extra);
      auth.push({ ...method, kind: "terminal" });
    } else if (
      row.type === "environment" ||
      row.type === "env_var" ||
      row.type === "env" ||
      row.type === "envVar"
    ) {
      const raw = row.variables ?? row.vars ?? row.envVars ?? row.env;
      if (!Array.isArray(raw)) continue;
      const variables = z
        .array(envNameSchema)
        .min(1)
        .max(32)
        .safeParse(raw.map((v: unknown) => (isObject(v) ? v.name : v))).data;
      if (
        variables &&
        new Set(variables).size === variables.length &&
        variables.every((name) => clean.whole(name) === name)
      )
        auth.push({ ...method, kind: "environment", variables });
    } else if (row.type === undefined || row.type === "agent")
      auth.push({ ...method, kind: "agent" });
  }
  return { auth, terminals };
}
