import { z } from "zod";

export const pageProperties = [
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "color",
  "background-color",
  "opacity",
  "border-radius",
  "width",
  "height",
  "padding",
  "margin",
  "gap",
] as const;

export type PageProperty = (typeof pageProperties)[number];

export function validPageStyle(property: PageProperty, value: string) {
  if (!value || value.length > 160 || value.trim() !== value) return false;
  switch (property) {
    case "font-family":
      return value
        .split(",")
        .every((part) => /^(?:[a-zA-Z][\w -]*|"[\w -]+"|'[\w -]+')$/.test(part.trim()));
    case "color":
    case "background-color":
      return /^(?:#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|[a-z]+|rgba?\([\d., %]+\))$/i.test(
        value,
      );
    case "font-weight":
      return /^(?:normal|bold|[1-9]\d{0,2}|1000)$/.test(value);
    case "opacity":
      return /^(?:0?\.\d+|0|1(?:\.0+)?)$/.test(value);
    case "line-height":
      if (value === "normal" || /^(?:\d{1,2}(?:\.\d+)?|\.\d+)$/.test(value)) return true;
      break;
    case "height":
    case "width":
      if (value === "auto") return true;
      break;
    default:
      break;
  }
  const parts = value.split(/ +/);
  const count = ["padding", "margin", "border-radius"].includes(property)
    ? 4
    : property === "gap"
      ? 2
      : 1;
  return (
    parts.length <= count &&
    parts.every(
      (part) =>
        (property === "margin" && part === "auto") ||
        ((property === "margin" || !part.startsWith("-")) &&
          /^(?:0|-?(?:\d{1,4}(?:\.\d+)?|\.\d+)px)$/.test(part)),
    )
  );
}

const fraction = z.number().min(0).max(1);
const place = { x: fraction, y: fraction };
const box = { ...place, width: fraction.positive(), height: fraction.positive() };
const property = z.enum(pageProperties);
const id = z.number().int().positive();
export const pageMarkCommand = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("start") }),
    z.strictObject({ kind: z.literal("stop") }),
    z.strictObject({ kind: z.literal("refresh") }),
    z.strictObject({ kind: z.literal("hover"), ...place }),
    z.strictObject({ kind: z.literal("pick"), ...place }),
    z.strictObject({ kind: z.literal("box"), ...box }),
    z.strictObject({ kind: z.literal("select"), ids: z.array(id).max(256) }),
    z.strictObject({ kind: z.literal("style"), property, value: z.string().max(160) }),
  ])
  .refine((command) => {
    if (command.kind === "box")
      return command.x + command.width <= 1 && command.y + command.height <= 1;
    if (command.kind === "style")
      return command.value === "" || validPageStyle(command.property, command.value);
    return true;
  });

const css = z.string().max(256);
const bounds = z.strictObject(box).refine((b) => b.x + b.width <= 1 && b.y + b.height <= 1);
const marked = z
  .strictObject({
    ...place,
    width: fraction,
    height: fraction,
    id,
    role: z.string().max(64),
    selector: z.string().max(512),
    text: z.string().max(240),
    styles: z.record(property, css),
    changes: z.array(z.strictObject({ property, old: css, new: css })).max(pageProperties.length),
  })
  .refine((b) => b.x + b.width <= 1 && b.y + b.height <= 1);

export const pageMarkResult = z.strictObject({
  viewport: z.strictObject({ width: id, height: id }),
  elements: z.array(marked).max(256),
  hit: bounds.nullable(),
  matched: z.boolean(),
  detached: z.literal(true).optional(),
  frame: z
    .string()
    .max(32000000)
    .regex(/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/)
    .optional(),
});
export type PageMarkCommand = z.infer<typeof pageMarkCommand>;
export type PageMarkResult = z.infer<typeof pageMarkResult>;
export type MarkedElement = z.infer<typeof marked>;
