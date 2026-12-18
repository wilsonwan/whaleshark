import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export type Shape = [tag: string, attributes: Record<string, string>];

/** The Lucide icons the Android app draws, by their name in Kotlin. */
export const lucideIcons = {
  server: "server",
  cloud: "cloud",
  monitor: "monitor",
  laptop: "laptop",
  pcCase: "pc-case",
  circuitBoard: "circuit-board",
  container: "container",
  check: "check",
  chevronRight: "chevron-right",
  search: "search",
  anvil: "anvil",
  archive: "archive",
  arrowDown: "arrow-down",
  arrowLeft: "arrow-left",
  arrowUp: "arrow-up",
  arrowUpRight: "arrow-up-right",
  audioLines: "audio-lines",
  bell: "bell",
  bot: "bot",
  calendarClock: "calendar-clock",
  camera: "camera",
  chartColumn: "chart-column",
  chevronDown: "chevron-down",
  circle: "circle",
  circleAlert: "circle-exclamation-point",
  circleArrowUp: "circle-arrow-up",
  circleCheck: "circle-check",
  circleDot: "circle-dot",
  circleHelp: "circle-question-mark",
  circlePlay: "circle-play",
  circleX: "circle-x",
  clock: "clock",
  copy: "copy",
  ellipsisVertical: "ellipsis-vertical",
  file: "file",
  folder: "folder",
  funnel: "funnel",
  gauge: "gauge",
  gitBranch: "git-branch",
  gitMerge: "git-merge",
  gitPullRequest: "git-pull-request",
  globe: "globe",
  gripVertical: "grip-vertical",
  image: "image",
  info: "info",
  keyRound: "key-round",
  lightbulb: "lightbulb",
  lockKeyhole: "lock-keyhole",
  logIn: "log-in",
  messagesSquare: "messages-square",
  mic: "mic",
  moon: "moon",
  paperclip: "paperclip",
  pencil: "pencil",
  pin: "pin",
  play: "play",
  plus: "plus",
  refreshCw: "refresh-cw",
  scanLine: "scan-line",
  settings: "settings",
  shield: "shield",
  shieldCheck: "shield-check",
  shieldOff: "shield-off",
  shieldQuestion: "shield-question-mark",
  shrink: "shrink",
  square: "square",
  squarePen: "square-pen",
  squareTerminal: "square-terminal",
  terminal: "terminal",
  trash: "trash",
  triangleAlert: "triangle-exclamation-point",
  wrench: "wrench",
  x: "x",
  zap: "zap",
};

/** The icons `ConnectionIcon.tsx` in the web app draws itself, as Lucide has none like them. */
export const ownIcons: Record<string, Shape[]> = {
  miniPc: [
    ["rect", { x: "3", y: "7", width: "18", height: "10", rx: "2" }],
    ["path", { d: "M7 12h5" }],
    ["path", { d: "M17 12h.01" }],
    ["path", { d: "M7 17v2" }],
    ["path", { d: "M17 17v2" }],
  ],
  penguin: [
    [
      "path",
      {
        d: "M12 2C9.2 2 8 4 8 6.5c0 3.5-3.5 5.5-3.5 10C4.5 19 6 21 8 21h8c2 0 3.5-2 3.5-4.5 0-4.5-3.5-6.5-3.5-10C16 4 14.8 2 12 2Z",
      },
    ],
    ["path", { d: "M10.5 6.5h.01" }],
    ["path", { d: "M13.5 6.5h.01" }],
    ["path", { d: "m10.5 9.5 1.5 1.5 1.5-1.5" }],
    ["path", { d: "M9 21c-.5-4 1-6 3-6s3.5 2 3 6" }],
  ],
};

/** The mark `SessionRow.tsx` in the web app draws for a session that needs the person. */
const needsYou: Shape[] = [["path", { d: "M12 2 22 12 12 22 2 12zM12 8v5m0 3v.2" }]];

/** Two lines, so that the button of the side sheet is not taken for a list. */
const menu: Shape[] = [["path", { d: "M4 8.5h16M4 15.5h10" }]];

/** The agents' marks of the web app, by the agent's id. The package names the files. */
export const agentMarks: Record<string, string> = {
  antigravity: "antigravity-color",
  claudecode: "claude-color",
  codex: "openai",
  copilot: "githubcopilot",
  grok: "grok",
  opencode: "opencode",
};

function numbers(attributes: Record<string, string>, names: string[]) {
  return names.map((name) => {
    const value = Number(attributes[name]);
    if (attributes[name] === undefined || !Number.isFinite(value)) {
      throw new Error(`a shape has no number for ${name}`);
    }
    return value;
  });
}

/** Writes an SVG shape as the data of a path. */
export function pathData([tag, attributes]: Shape): string {
  if (tag === "path") {
    const { d } = attributes;
    if (!d || !/^[\w\s.,-]+$/.test(d)) throw new Error("a path has no data this script converts");
    return d;
  }
  if (tag === "line") {
    const [x1, y1, x2, y2] = numbers(attributes, ["x1", "y1", "x2", "y2"]);
    return `M${x1} ${y1}L${x2} ${y2}`;
  }
  if (tag === "circle") {
    const [cx, cy, r] = numbers(attributes, ["cx", "cy", "r"]) as [number, number, number];
    return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  }
  if (tag === "rect") {
    const [x, y, width, height, r] = numbers(attributes, ["x", "y", "width", "height", "rx"]) as [
      number,
      number,
      number,
      number,
      number,
    ];
    if ((attributes.ry ?? attributes.rx) !== attributes.rx) {
      throw new Error("a rect has two corner radii");
    }
    const corner = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
    return [
      `M${x + r} ${y}h${width - 2 * r}${corner(r, r)}`,
      `v${height - 2 * r}${corner(-r, r)}`,
      `h${2 * r - width}${corner(-r, -r)}`,
      `v${2 * r - height}${corner(r, -r)}Z`,
    ].join("");
  }
  throw new Error(`<${tag}> is not a shape this script converts`);
}

export function iconsKotlin(icons: Record<string, Shape[]>): string {
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "object LineIcons {",
    ...Object.entries(icons).map(
      ([name, shapes]) =>
        `  val ${name} = lineIcon("${name}", ${shapes.map((shape) => `"${pathData(shape)}"`).join(", ")})`,
    ),
    "}",
    "",
  ].join("\n");
}

async function lucideShapes(name: string): Promise<Shape[]> {
  const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const file = pathToFileURL(web.resolve(`lucide-react/icons/${name}`));
  const { __iconData } = (await import(file.href)) as {
    __iconData?: { size: number; node: Shape[] };
  };
  if (__iconData?.size !== 24) throw new Error(`Lucide's ${name} is not an icon of 24 by 24`);
  return __iconData.node;
}

export async function writeIcons(outPath: string) {
  const icons: Record<string, Shape[]> = {};
  for (const [name, lucide] of Object.entries(lucideIcons))
    icons[name] = await lucideShapes(lucide);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, iconsKotlin({ ...icons, ...ownIcons, needsYou, menu }));
}

export interface Mark {
  size: number;
  /** A fill of null is the colour of the text around the mark. */
  paths: { data: string; fill: string | null }[];
}

/**
 * Reads the paths of an SVG and what fills each. A drawing that needs a mask gives only the mask's
 * outline, because Android's vectors can blur nothing.
 */
export function readMark(svg: string): Mark {
  const box = /viewBox="0 0 (\d+) \1"/.exec(svg);
  if (!box) throw new Error("a mark has no square view box");
  const mask = /<mask[^>]*>(.*?)<\/mask>/s.exec(svg);
  const paths = [...(mask?.[1] ?? svg).matchAll(/<path\s([^>]*)>/g)].map(([, attributes]) => {
    const data = /\bd="([^"]*)"/.exec(attributes!)?.[1];
    if (!data || !/^[\w\s.,-]+$/.test(data)) throw new Error("a mark has no path data");
    const fill = /\bfill="#([0-9A-Fa-f]{6})"/.exec(attributes!)?.[1];
    return { data, fill: mask || !fill ? null : fill.toUpperCase() };
  });
  if (paths.length === 0) throw new Error("a mark has no paths");
  return { size: Number(box[1]), paths };
}

export function marksKotlin(marks: Record<string, Mark>): string {
  const path = ({ data, fill }: Mark["paths"][number]) =>
    `"${data}" to ${fill ? `Color(0xFF${fill})` : "null"}`;
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "import androidx.compose.ui.graphics.Color",
    "",
    "val agentMarks = mapOf(",
    ...Object.entries(marks).map(
      ([id, { size, paths }]) =>
        `  "${id}" to agentMark("${id}", ${size}f, ${paths.map(path).join(", ")}),`,
    ),
    ")",
    "",
  ].join("\n");
}

export function writeMarks(outPath: string) {
  const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const marks: Record<string, Mark> = {};
  for (const [id, file] of Object.entries(agentMarks)) {
    const path = web.resolve(`@lobehub/icons-static-svg/icons/${file}.svg`);
    marks[id] = readMark(readFileSync(path, "utf8"));
  }
  const pi = new URL("../apps/web/src/new-session/pi.svg", import.meta.url);
  marks.pi = readMark(readFileSync(pi, "utf8"));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, marksKotlin(marks));
}
