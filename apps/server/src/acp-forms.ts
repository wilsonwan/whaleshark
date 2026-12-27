import type { CreateElicitationResponse, ElicitationContentValue } from "@agentclientprotocol/sdk";
import {
  maxOptions,
  maxPathLength,
  maxQuestions,
  maxWrittenLength,
  maxQuestionHeaderLength,
  maxQuestionTextLength,
  questionsSchema,
  type Question,
  type QuestionAnswer,
} from "@whaleshark/protocol";
import { markedText } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";
import { fitsText, type TextCleaner } from "./clean-text.ts";
import { type AnswerLimits, selectionLimits, selectionPrompt, unsafeInteger } from "./requests.ts";

export interface Field extends AnswerLimits {
  key: string;
  type: "number" | "string" | "array" | "boolean";
  options: { label: string; value: string }[];
}

export function sensitive(value: unknown): boolean {
  return (
    typeof value === "string" &&
    /password|passphrase|secret|\bpin\b|(?:^|[^a-z])(?:access[ _-]?)?token(?![ _-]?(?:budget|count|limit|usage|size)\b)(?:$|[^a-z])|api[ _-]?key|private[ _-]?key|credential/iu.test(
      value,
    )
  );
}

export function markedSecret(fields: Fields): boolean {
  const meta = isObject(fields._meta) ? fields._meta : {};
  return [fields, meta].some(
    (part) =>
      part.writeOnly === true ||
      part.secret === true ||
      part.sensitive === true ||
      sensitive(part.kind) ||
      sensitive(part.type),
  );
}

function formText(raw: string, clean: TextCleaner) {
  const value = clean.whole(raw);
  return /\p{Cc}/u.test(value.replace(/\r\n|\n|\t/gu, "")) ? undefined : markedText(value);
}

function choices(schema: Fields, array: boolean, clean: TextCleaner): Field["options"] | undefined {
  const titled = array ? schema.anyOf : schema.oneOf;
  const values = schema.enum ?? titled;
  if (schema.enum != null && titled != null) return;
  if (values == null) return array ? undefined : [];
  if (!Array.isArray(values) || !values.length || values.length > maxOptions) return;
  const options: Field["options"] = [];
  const entries: unknown[] = values;
  for (const item of entries) {
    const value = titled == null ? item : isObject(item) && item.const;
    const label = titled == null ? item : isObject(item) && item.title;
    if (typeof value !== "string" || typeof label !== "string" || !label.trim()) return;
    const shown = formText(label, clean);
    if (shown === undefined || !fitsText(value) || options.some((option) => option.value === value))
      return;
    options.push({ value, label: shown });
  }
  return options;
}

function fieldOf(key: string, property: Fields, clean: TextCleaner): Field | undefined {
  const { type, items } = property;
  if (
    !key ||
    !fitsText(key) ||
    [key, property.title, property.description, property.format].some(sensitive) ||
    markedSecret(property) ||
    property.anyOf != null
  )
    return;
  if (type === "string") {
    const options = choices(property, false, clean);
    if (options) return { key, type, options };
    return;
  }
  if (property.oneOf != null || property.enum != null) return;
  if (
    type === "array" &&
    isObject(items) &&
    (items.type === undefined || items.type === "string") &&
    items.oneOf == null
  ) {
    const options = choices(items, true, clean);
    if (!options) return;
    const limits = selectionLimits(
      options.length,
      property.minItems ?? undefined,
      property.maxItems ?? undefined,
    );
    if (limits) return { key, type, options, ...limits };
  }
  if (type === "boolean")
    return {
      key,
      type,
      options: [
        { label: "Yes", value: "true" },
        { label: "No", value: "false" },
      ],
    };
  if (type === "integer" || type === "number") return { key, type: "number", options: [] };
}

export function formOf(params: Fields, clean: TextCleaner) {
  const { mode, requestedSchema: schema, message } = params;
  if (
    mode !== "form" ||
    typeof message !== "string" ||
    sensitive(message) ||
    markedSecret(params) ||
    !isObject(schema) ||
    (schema.type !== undefined && schema.type !== "object") ||
    markedSecret(schema) ||
    sensitive(schema.title) ||
    sensitive(schema.description) ||
    !isObject(schema.properties)
  )
    return;
  const heading = formText(message, clean);
  if (heading === undefined) return;
  const fields: Field[] = [];
  const questions: Question[] = [];
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!isObject(property) || fields.length === maxQuestions) return;
    const field = fieldOf(key, property, clean);
    if (!field) return;
    const title = property.title ?? key;
    const description = property.description;
    if (typeof title !== "string" || (description != null && typeof description !== "string"))
      return;
    const { minItems, maxItems } = field;
    const multiple = field.type === "array" && maxItems !== 1;
    const count = multiple ? selectionPrompt(field.options.length, minItems, maxItems) : "";
    const label = formText(description ? `${title}\n${description}` : title, clean);
    if (!title.trim() || label === undefined || !fitsText(label, maxQuestionTextLength)) return;
    const text = count
      ? `${count} ${clean.cut(label, maxQuestionTextLength - count.length - 1)}`
      : label;
    const prompt = !fields.length && heading !== label && heading !== text ? heading : "";
    const room = maxQuestionTextLength - Array.from(text).length - 1;
    const prefix = prompt && room > 1 ? `${clean.cut(prompt, room)}\n` : "";
    questions.push({
      text: prefix + text,
      ...(prefix && { fieldStart: prefix.length }),
      header: prompt && !prefix ? clean.cut(prompt, maxQuestionHeaderLength) : null,
      multiple,
      ...(count && { minItems, maxItems }),
      written: !field.options.length,
      options: field.options.map(({ label }) => ({ label, description: null })),
    });
    fields.push(field);
  }
  const parsed = questionsSchema.safeParse({ kind: "question", questions });
  if (parsed.success) return { details: parsed.data, fields };
}

function valueOf(field: Field, answer: QuestionAnswer): ElicitationContentValue {
  if (field.type === "boolean") return answer.chosen[0] === "Yes";
  if (field.options.length) {
    const values = answer.chosen.map(
      (label) => field.options.find((option) => option.label === label)!.value,
    );
    return field.type === "array" ? values : values[0]!;
  }
  const text = answer.written!;
  if (field.type === "number" && text.trim() && Number.isFinite(Number(text))) return Number(text);
  return text;
}

export function formResponse(
  fields: Field[],
  answers: QuestionAnswer[] | null,
): CreateElicitationResponse | undefined {
  if (answers === null) return { action: "decline" };
  if (
    answers.length !== fields.length ||
    fields.some((field, i) => {
      const answer = answers[i]!;
      if (field.minItems !== undefined && answer.chosen.length < field.minItems) return true;
      if (field.maxItems !== undefined && answer.chosen.length > field.maxItems) return true;
      const pathRoom =
        (answer.attachments?.length ?? 0) * (maxPathLength + "\nAttached file: ".length);
      if (answer.written !== null && !fitsText(answer.written, maxWrittenLength + pathRoom))
        return true;
      return field.options.length === 0
        ? answer.written === null || (field.type === "number" && unsafeInteger(answer.written))
        : !answer.chosen.length ||
            answer.chosen.some((label) => !field.options.some((option) => option.label === label));
    })
  )
    return;
  return {
    action: "accept",
    content: Object.fromEntries(fields.map((field, i) => [field.key, valueOf(field, answers[i]!)])),
  };
}
