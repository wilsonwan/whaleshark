import { z } from "zod";

/** How much of a tall page the reply shows, and how much more it may have uncut, in CSS pixels. */
export const replyCut = {
  desktop: { height: 460, slack: 60 },
  phone: { height: 400, slack: 60 },
};

/** The colours an app hands a page, taken from its own theme. Every app hands over all of them. */
export const visualColours = [
  "--bg",
  "--surface",
  "--text",
  "--muted",
  "--line",
  "--accent",
  "--on-accent",
  "--accent-soft",
  "--good",
  "--warning",
  "--bad",
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
] as const;

/** Every CSS variable a page can use. */
export const visualVariables = [...visualColours, "--font", "--mono", "--radius"] as const;

const colourSchema = z
  .string()
  .max(100)
  .regex(/^(?:#[0-9a-f]{3,8}|(?:rgba?|oklch|oklab|color)\([a-z0-9 .,%/+-]+\))$/i);
const fontSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\w ",-]+$/);
const px = (max: number) => z.number().min(0).max(max);

const maxFaceCharacters = 400_000;

export const visualStyleSchema = z.strictObject({
  scheme: z.enum(["light", "dark"]),
  colours: z.record(z.enum(visualColours), colourSchema),
  font: fontSchema,
  mono: fontSchema,
  /** In CSS pixels. */
  radius: px(100),
  /** In CSS pixels. */
  textSize: px(100).min(1),
  /** A multiple of the text size. */
  lineHeight: z.number().min(0.5).max(4),
  /** The app's own fonts, which a page has no other way to load. */
  faces: z
    .array(
      z.strictObject({
        family: z
          .string()
          .max(100)
          .regex(/^[\w -]+$/),
        data: z
          .string()
          .max(maxFaceCharacters)
          .regex(/^data:font\/woff2;base64,[A-Za-z0-9+/]+={0,2}$/),
        range: z
          .string()
          .max(1000)
          .regex(/^[U0-9A-F?+, -]+$/i),
      }),
    )
    .max(8),
});

export type VisualStyle = z.output<typeof visualStyleSchema>;

export function visualFontCss(faces: VisualStyle["faces"]) {
  return faces
    .map(
      ({ family, data, range }) =>
        `@font-face{font-family:"${family}";src:url(${data}) format("woff2");font-weight:100 900;unicode-range:${range}}`,
    )
    .join("");
}

/**
  The style a page gets before its own. It sits in a cascade layer, so any rule of the page wins
  over it, whatever its selector.
*/
export function visualBaseStyle(style: VisualStyle): string {
  const variables = [
    ...visualColours.map((name) => `${name}:${style.colours[name]}`),
    `--font:${style.font}`,
    `--mono:${style.mono}`,
    `--radius:${style.radius}px`,
  ].join(";");
  return [
    visualFontCss(style.faces),
    "@layer whaleshark{",
    `:root{color-scheme:${style.scheme};${variables};accent-color:var(--accent);background:transparent;color:var(--text);font-family:var(--font);font-size:${style.textSize}px;line-height:${style.lineHeight}}`,
    "body{margin:0}",
    "a{color:var(--accent)}",
    "code,kbd,pre,samp{font-family:var(--mono)}",
    "button,input,select,textarea{font:inherit}",
    "}",
  ].join("");
}

export function visualPolicy(resources = "", connections = "") {
  const extra = resources ? " " + resources : "";
  return `default-src 'none'; script-src 'unsafe-inline'${extra}; style-src 'unsafe-inline'${extra}; img-src data: blob:${extra}; font-src data:${extra}; media-src data: blob:${extra}; connect-src ${connections || "'none'"}; frame-src 'none'; child-src 'none'; worker-src 'none'; manifest-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
}
