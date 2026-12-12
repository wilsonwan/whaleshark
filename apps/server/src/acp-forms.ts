import type { CreateElicitationResponse, ElicitationContentValue } from "@agentclientprotocol/sdk";
import {
  maxOptions,
  maxQuestions,
  maxQuestionHeaderLength,
  questionsSchema,
  type Question,
  type QuestionAnswer,
} from "@whaleshark/protocol";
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
    /password|passphrase|secret|(?:^|[^a-z])(?:access[ _-]?)?token(?:$|[^a-z])|api[ _-]?key|private[ _-]?key|credential/iu.test(
      value,
    )
  );
}

function choices(schema: Fields, array: boolean): Field["options"] | undefined {
  const titled = array ? schema.anyOf : schema.oneOf;
  const values = schema.enum ?? titled;
  if (schema.enum != null && titled != null) return;
  if (values == null) return array ? undefined : [];
  if (!Array.isArray(values) || !values.length || values.length > maxOptions) return;
  const options: Field["options"] = [];
  for (const item of values) {
    const value = titled == null ? item : isObject(item) && item.const;
    const label = titled == null ? item : isObject(item) && item.title;
    if (
      typeof value !== "string" ||
      typeof label !== "string" ||
      !label.trim() ||
      /[\p{Cc}\p{Cf}]/u.test(label) ||
      cutString(value) !== value ||
      options.some((option) => option.value === value)
    )
      return;
    options.push({ value, label });
  }
  return options;
}

function fieldOf(key: string, property: Fields): Field | undefined {
  const { type, items } = property;
  if (
    !key ||
    cutString(key) !== key ||
    [key, property.title, property.description, property.format].some(sensitive) ||
    property.writeOnly === true ||
    property.secret === true ||
    property.sensitive === true ||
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
    params.secret === true ||
    params.sensitive === true ||
    !isObject(schema) ||
    (schema.type !== undefined && schema.type !== "object") ||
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
    if (!title.trim() || /[\p{Cc}\p{Cf}]/u.test(title)) return;
    questions.push({
      text: description ? `${title}\n${description}` : title,
      header: !fields.length && message ? cutString(message, maxQuestionHeaderLength) : null,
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
