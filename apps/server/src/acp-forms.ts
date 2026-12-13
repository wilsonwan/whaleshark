import type { CreateElicitationResponse, ElicitationContentValue } from "@agentclientprotocol/sdk";
import {
  maxOptions,
  maxQuestions,
  maxWrittenLength,
  maxQuestionHeaderLength,
  questionsSchema,
  type Question,
  type QuestionAnswer,
} from "@whaleshark/protocol";
import { markedText } from "./acp-texts.ts";
import { isObject, type Fields } from "./acp-updates.ts";
import { cutString } from "./item-size.ts";

export interface Field {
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

function formText(value: string) {
  return /\p{Cc}/u.test(value.replace(/\r\n|\n|\t/gu, "")) ? undefined : markedText(value);
}

function choices(schema: Fields, array: boolean): Field["options"] | undefined {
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
    if (
      typeof value !== "string" ||
      typeof label !== "string" ||
      !label.trim() ||
      formText(label) === undefined ||
      cutString(value) !== value ||
      options.some((option) => option.value === value)
    )
      return;
    options.push({ value, label: markedText(label) });
  }
  return options;
}

function fieldOf(key: string, property: Fields): Field | undefined {
  const { type, items } = property;
  if (
    !key ||
    cutString(key) !== key ||
    [key, property.title, property.description, property.format].some(sensitive) ||
    markedSecret(property) ||
    property.anyOf != null
  )
    return;
  if (type === "string") {
    const options = choices(property, false);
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
    const options = choices(items, true);
    if (options) return { key, type, options };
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

export function formOf(params: Fields) {
  const { mode, requestedSchema: schema, message } = params;
  if (
    mode !== "form" ||
    typeof message !== "string" ||
    sensitive(message) ||
    markedSecret(params) ||
    formText(message) === undefined ||
    !isObject(schema) ||
    (schema.type !== undefined && schema.type !== "object") ||
    markedSecret(schema) ||
    sensitive(schema.title) ||
    sensitive(schema.description) ||
    !isObject(schema.properties)
  )
    return;
  const fields: Field[] = [];
  const questions: Question[] = [];
  for (const [key, property] of Object.entries(schema.properties)) {
    if (!isObject(property) || fields.length === maxQuestions) return;
    const field = fieldOf(key, property);
    if (!field) return;
    const title = property.title ?? key;
    const description = property.description;
    if (typeof title !== "string" || (description != null && typeof description !== "string"))
      return;
    const text = formText(description ? `${title}\n${description}` : title);
    if (!title.trim() || text === undefined) return;
    questions.push({
      text,
      header:
        !fields.length && message ? cutString(markedText(message), maxQuestionHeaderLength) : null,
      multiple: field.type === "array",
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
      if (answer.written !== null && cutString(answer.written, maxWrittenLength) !== answer.written)
        return true;
      return field.options.length === 0
        ? answer.written === null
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
