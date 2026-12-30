import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { MissionIcon } from "../packages/protocol/src/mission-icons.ts";
import {
  folderEmojiPattern,
  folderMarkColors,
  folderSymbolGroups,
  maxFolderEmojiBytes,
} from "../packages/protocol/src/folder-marks.ts";

export type Shape = [tag: string, attributes: Record<string, string>];

/** The Lucide icons the Android app draws, by their name in Kotlin. */
export const lucideIcons = {
  activity: "activity",
  server: "server",
  cloud: "cloud",
  cloudOff: "cloud-off",
  monitor: "monitor",
  laptop: "laptop",
  pcCase: "pc-case",
  circuitBoard: "circuit-board",
  container: "container",
  check: "check",
  chevronLeft: "chevron-left",
  chevronRight: "chevron-right",
  search: "search",
  smartphone: "smartphone",
  box: "box",
  slidersHorizontal: "sliders-horizontal",
  tablet: "tablet",
  anvil: "anvil",
  aArrowDown: "a-arrow-down",
  aArrowUp: "a-arrow-up",
  archive: "archive",
  arrowDown: "arrow-down",
  arrowLeft: "arrow-left",
  arrowRight: "arrow-right",
  arrowUp: "arrow-up",
  arrowUpRight: "arrow-up-right",
  atSign: "at-sign",
  audioLines: "audio-lines",
  bell: "bell",
  bookA: "book-a",
  bookBookmark: "book-bookmark",
  bot: "bot",
  calendarClock: "calendar-clock",
  camera: "camera",
  chartColumn: "chart-column",
  chevronDown: "chevron-down",
  circle: "circle",
  cornerDownRight: "corner-down-right",
  circleAlert: "circle-exclamation-point",
  circleArrowUp: "circle-arrow-up",
  circleCheck: "circle-check",
  circleDot: "circle-dot",
  circleHelp: "circle-question-mark",
  circlePlay: "circle-play",
  circleSlash: "circle-slash",
  circleStop: "circle-stop",
  circleX: "circle-x",
  clipboardCopy: "clipboard-copy",
  clipboardPaste: "clipboard-paste",
  clock: "clock",
  copy: "copy",
  download: "download",
  ellipsis: "ellipsis",
  ellipsisVertical: "ellipsis-vertical",
  eye: "eye",
  file: "file",
  fileDiff: "file-diff",
  fileText: "file-text",
  fileType: "file-type",
  film: "film",
  folder: "folder",
  folderInput: "folder-input",
  folderPlus: "folder-plus",
  funnel: "funnel",
  gauge: "gauge",
  gitBranch: "git-branch",
  gitMerge: "git-merge",
  history: "rotate-ccw-clock",
  gitPullRequest: "git-pull-request",
  gitPullRequestClosed: "git-pull-request-closed",
  gitPullRequestDraft: "git-pull-request-draft",
  globe: "globe",
  gripVertical: "grip-vertical",
  house: "house",
  image: "image",
  images: "images",
  info: "info",
  keyboard: "keyboard",
  keyRound: "key-round",
  lightbulb: "lightbulb",
  link: "link",
  listChecks: "list-checks",
  lockKeyhole: "lock-keyhole",
  logIn: "log-in",
  logOut: "log-out",
  maximize2: "maximize-2",
  messageCircleQuestionMark: "message-circle-question-mark",
  messageSquare: "message-square",
  messageSquarePlus: "message-square-plus",
  messagesSquare: "messages-square",
  wifiOff: "wifi-off",
  mic: "mic",
  monitorSmartphone: "monitor-smartphone",
  moon: "moon",
  panelLeftClose: "panel-left-close",
  panelLeftOpen: "panel-left-open",
  paperclip: "paperclip",
  cable: "cable",
  pause: "pause",
  pencil: "pencil",
  pin: "pin",
  play: "play",
  plug: "plug",
  plus: "plus",
  quote: "quote",
  refreshCw: "refresh-cw",
  rotateCcw: "rotate-ccw",
  rotateCwSquare: "rotate-cw-square",
  router: "router",
  scanLine: "scan-line",
  settings: "settings",
  share2: "share-2",
  shield: "shield",
  shieldCheck: "shield-check",
  shieldOff: "shield-off",
  shieldQuestion: "shield-question-mark",
  shrink: "shrink",
  table: "table",
  skipBack: "skip-back",
  skipForward: "skip-forward",
  square: "square",
  squarePen: "square-pen",
  squareSlash: "square-slash",
  squareTerminal: "square-terminal",
  terminal: "terminal",
  trash: "trash",
  triangleAlert: "triangle-exclamation-point",
  volume2: "volume-2",
  volumeX: "volume-x",
  wrench: "wrench",
  wandSparkles: "wand-sparkles",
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

const ellipse = (cx: number, cy: number, rx: number, ry: number) =>
  `M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`;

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
    return ellipse(cx, cy, r, r);
  }
  if (tag === "ellipse") {
    const [cx, cy, rx, ry] = numbers(attributes, ["cx", "cy", "rx", "ry"]) as [
      number,
      number,
      number,
      number,
    ];
    return ellipse(cx, cy, rx, ry);
  }
  if (tag === "polyline") {
    const { points } = attributes;
    if (!points || !/^[\d\s.,-]+$/.test(points)) throw new Error("a polyline has no points");
    return `M${points}`;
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
  const file = web.resolve(`lucide-react/icons/${name}`);
  const renamed = /^export \{ default \} from ["']\.\/([\w-]+)\.mjs["']/.exec(
    readFileSync(file, "utf8"),
  )?.[1];
  if (renamed && renamed !== name) return lucideShapes(renamed);
  const { __iconData } = (await import(pathToFileURL(file).href)) as {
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

const text = (value: string) => JSON.stringify(value).replaceAll("$", "\\$");

// The JVM used by the protocol has no Emoji or Emoji_Modifier_Base regex properties.
function emojiClass(property: RegExp) {
  const characters = [];
  for (let code = 0; code <= 0x10ffff; code++) {
    const character = String.fromCodePoint(code);
    if (property.test(character)) characters.push(character);
  }
  return "[" + characters.join("") + "]";
}

export function folderIconsKotlin() {
  const pattern = folderEmojiPattern.source
    .replaceAll("\\p{Emoji}", emojiClass(/\p{Emoji}/u))
    .replaceAll("\\p{Emoji_Modifier_Base}", emojiClass(/\p{Emoji_Modifier_Base}/u));
  const color = (hex: string) => "0xff" + hex.slice(1) + "L";
  return [
    "package io.github.wilsonwan.whaleshark.protocol",
    "",
    `const val MAX_FOLDER_EMOJI_BYTES = ${maxFolderEmojiBytes}`,
    `internal val folderEmojiPattern = Regex(${text(pattern)})`,
    "val folderMarkColors = listOf(",
    ...folderMarkColors.map(
      ({ name, light, dark }) =>
        `    FolderMarkColor(${text(name)}, ${color(light)}, ${color(dark)}),`,
    ),
    ")",
    "val folderSymbolGroups = mapOf(",
    ...folderSymbolGroups.flatMap(({ label, entries }) => [
      `    ${text(label)} to listOf(`,
      ...entries.map(({ name, emoji }) => `        FolderSymbol(${text(name)}, ${text(emoji)}),`),
      "    ),",
    ]),
    ")",
    "",
  ].join("\n");
}

/** The line icons of projects as Kotlin source, with the shapes of each by its name in Lucide. */
export function missionIconsKotlin(
  icons: readonly MissionIcon[],
  shapes: Record<string, Shape[]>,
): string {
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "import io.github.wilsonwan.whaleshark.protocol.MissionColor",
    "",
    "val missionPictures = listOf(",
    ...icons.map(({ emoji, icon, label, color, words }) => {
      const values = [emoji, icon, label].map(text);
      const paths = shapes[icon]!.map((shape) => text(pathData(shape)));
      return `  MissionPicture(${[...values, `MissionColor.${color.toUpperCase()}`, text(words.join(" ")), ...paths].join(", ")}),`;
    }),
    ")",
    "",
  ].join("\n");
}

export async function writeMissionIcons(icons: readonly MissionIcon[], outPath: string) {
  const shapes: Record<string, Shape[]> = {};
  for (const { icon } of icons) shapes[icon] = await lucideShapes(icon);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, missionIconsKotlin(icons, shapes));
}

export interface MarkLayer {
  color: string;
  x: number;
  y: number;
  radiusX: number;
  radiusY: number;
  rotation: number;
  radius: number;
  alphas: number[];
}

export interface SolidMark {
  size: number;
  /** A fill of null is the colour of the text around the mark. */
  paths: { data: string; fill: string | null }[];
}

export interface BlurredMark {
  size: number;
  outline: string;
  layers: MarkLayer[];
}

export type Mark = SolidMark | BlurredMark;

function pathAttribute(attributes: string, owner: string): string {
  const data = /\bd\s*=\s*"([^"]*)"/.exec(attributes)?.[1];
  if (!data || !/^[\w\s.,-]+$/.test(data))
    throw new Error(`${owner} has no path data this script converts`);
  return data;
}

interface Point {
  x: number;
  y: number;
}

type Cubic = [Point, Point, Point, Point];

const numberToken = /[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

function parsePathSegments(data: string): Cubic[] {
  const tokens = data.match(numberToken);
  if (!tokens) throw new Error("a path has no data this script converts");
  let index = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let lastControl: Point | null = null;
  let lastCommand = "";
  let moved = false;
  const segments: Cubic[] = [];
  const number = (name: string) => {
    const token = tokens[index++];
    const value = token === undefined ? Number.NaN : Number(token);
    if (!Number.isFinite(value)) throw new Error(`a path has no number for ${name}`);
    return value;
  };
  const line = (nextX: number, nextY: number) => {
    const from = { x, y };
    const to = { x: nextX, y: nextY };
    segments.push([
      from,
      { x: from.x + (to.x - from.x) / 3, y: from.y + (to.y - from.y) / 3 },
      { x: from.x + ((to.x - from.x) * 2) / 3, y: from.y + ((to.y - from.y) * 2) / 3 },
      to,
    ]);
    x = to.x;
    y = to.y;
  };
  while (index < tokens.length) {
    const token = tokens[index]!;
    let command: string;
    if (/^[A-Za-z]$/.test(token)) {
      index++;
      command = token;
    } else if (lastCommand === "M") {
      command = "L";
    } else if (lastCommand === "m") {
      command = "l";
    } else {
      command = lastCommand;
    }
    if (!command) throw new Error("a path has a command before its first move");
    if (command === "M" || command === "m") {
      if (moved) throw new Error("a path with more than one shape does not convert");
      const nextX = number("x");
      const nextY = number("y");
      if (command === "m") {
        x += nextX;
        y += nextY;
      } else {
        x = nextX;
        y = nextY;
      }
      startX = x;
      startY = y;
      moved = true;
      lastControl = null;
      lastCommand = command;
    } else if (command === "L" || command === "l") {
      const nextX = number("x");
      const nextY = number("y");
      line(command === "l" ? x + nextX : nextX, command === "l" ? y + nextY : nextY);
      lastControl = null;
      lastCommand = command;
    } else if (command === "H" || command === "h") {
      const value = number("x");
      line(command === "h" ? x + value : value, y);
      lastControl = null;
      lastCommand = command;
    } else if (command === "V" || command === "v") {
      const value = number("y");
      line(x, command === "v" ? y + value : value);
      lastControl = null;
      lastCommand = command;
    } else if (command === "C" || command === "c") {
      const firstX = number("x");
      const firstY = number("y");
      const secondX = number("x");
      const secondY = number("y");
      const nextX = number("x");
      const nextY = number("y");
      const relative = command === "c";
      const from = { x, y };
      const first = {
        x: relative ? from.x + firstX : firstX,
        y: relative ? from.y + firstY : firstY,
      };
      const second = {
        x: relative ? from.x + secondX : secondX,
        y: relative ? from.y + secondY : secondY,
      };
      const to = { x: relative ? from.x + nextX : nextX, y: relative ? from.y + nextY : nextY };
      segments.push([from, first, second, to]);
      lastControl = second;
      x = to.x;
      y = to.y;
      lastCommand = command;
    } else if (command === "S" || command === "s") {
      const secondX = number("x");
      const secondY = number("y");
      const nextX = number("x");
      const nextY = number("y");
      const relative = command === "s";
      const from = { x, y };
      const first =
        lastControl && /[CcSs]/.test(lastCommand)
          ? { x: 2 * from.x - lastControl.x, y: 2 * from.y - lastControl.y }
          : { ...from };
      const second = {
        x: relative ? from.x + secondX : secondX,
        y: relative ? from.y + secondY : secondY,
      };
      const to = { x: relative ? from.x + nextX : nextX, y: relative ? from.y + nextY : nextY };
      segments.push([from, first, second, to]);
      lastControl = second;
      x = to.x;
      y = to.y;
      lastCommand = command;
    } else if (command === "Z" || command === "z") {
      if (Math.abs(x - startX) > 1e-9 || Math.abs(y - startY) > 1e-9) line(startX, startY);
      x = startX;
      y = startY;
      lastControl = null;
      lastCommand = command;
    } else {
      throw new Error("a path has a command this script does not convert: " + command);
    }
  }
  if (!moved || segments.length === 0) throw new Error("a path has no shape this script converts");
  if (Math.abs(x - startX) > 1e-9 || Math.abs(y - startY) > 1e-9) line(startX, startY);
  return segments;
}

function pathShape(data: string) {
  const segments = parsePathSegments(data);
  const points: Point[] = [{ ...segments[0]![0] }];
  const steps = 64;
  for (const [, first, second, to] of segments) {
    const from = points[points.length - 1]!;
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const rest = 1 - t;
      points.push({
        x:
          rest ** 3 * from.x +
          3 * rest ** 2 * t * first.x +
          3 * rest * t ** 2 * second.x +
          t ** 3 * to.x,
        y:
          rest ** 3 * from.y +
          3 * rest ** 2 * t * first.y +
          3 * rest * t ** 2 * second.y +
          t ** 3 * to.y,
      });
    }
  }
  let twiceArea = 0;
  let xSum = 0;
  let ySum = 0;
  for (let index = 0; index < points.length; index++) {
    const from = points[index]!;
    const to = points[(index + 1) % points.length]!;
    const cross = from.x * to.y - to.x * from.y;
    twiceArea += cross;
    xSum += (from.x + to.x) * cross;
    ySum += (from.y + to.y) * cross;
  }
  const area = twiceArea / 2;
  if (!Number.isFinite(area) || Math.abs(area) < 1e-6) {
    throw new Error("a shape has no area this script converts");
  }
  const centerX = xSum / (6 * area);
  const centerY = ySum / (6 * area);
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let index = 0; index < points.length; index++) {
    const from = points[index]!;
    const to = points[(index + 1) % points.length]!;
    const ax = from.x - centerX;
    const ay = from.y - centerY;
    const bx = to.x - centerX;
    const by = to.y - centerY;
    const cross = ax * by - bx * ay;
    xx += (ax * ax + ax * bx + bx * bx) * cross;
    yy += (ay * ay + ay * by + by * by) * cross;
    xy += (ax * by + 2 * ax * ay + 2 * bx * by + bx * ay) * cross;
  }
  const sxx = xx / (12 * area);
  const syy = yy / (12 * area);
  const sxy = xy / (24 * area);
  const trace = sxx + syy;
  const spread = Math.sqrt((sxx - syy) ** 2 + 4 * sxy * sxy);
  const major = (trace + spread) / 2;
  const minor = (trace - spread) / 2;
  if (!(major > 0) || !(minor > 0)) {
    throw new Error("a shape has no size this script converts");
  }
  return {
    x: centerX,
    y: centerY,
    radiusX: 2 * Math.sqrt(major),
    radiusY: 2 * Math.sqrt(minor),
    rotation: (Math.atan2(2 * sxy, sxx - syy) * 90) / Math.PI,
  };
}

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * x);
  const polynomial =
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - polynomial * Math.exp(-x * x));
}

function blurredDiscAlpha(distance: number, sigma: number): number {
  if (sigma <= 1e-6) return distance < 1 ? 1 : 0;
  const samples = 192;
  const width = 2 / samples;
  let total = 0;
  for (let index = 0; index < samples; index++) {
    const x = -1 + (index + 0.5) * width;
    const chord = Math.sqrt(Math.max(0, 1 - x * x));
    const normal =
      Math.exp(-((x - distance) ** 2) / (2 * sigma * sigma)) / (Math.sqrt(2 * Math.PI) * sigma);
    total += normal * erf(chord / (Math.SQRT2 * sigma)) * width;
  }
  return Math.min(1, Math.max(0, total));
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits;
  const rounded = Math.round(value * scale) / scale;
  return Object.is(rounded, -0) ? 0 : rounded;
}

const stopCount = 25;

function blurredLayer(data: string, fill: string, sigma: number): MarkLayer {
  const shape = pathShape(data);
  const normalizedSigma = sigma / Math.sqrt(shape.radiusX * shape.radiusY);
  const extent = 1 + 4 * normalizedSigma;
  const alphas = Array.from({ length: stopCount }, (_, index) => {
    if (index === stopCount - 1) return 0;
    const distance = (index / (stopCount - 1)) * extent;
    return round(blurredDiscAlpha(distance, normalizedSigma), 4);
  });
  return {
    color: fill.toUpperCase(),
    x: round(shape.x, 3),
    y: round(shape.y, 3),
    radiusX: round(shape.radiusX, 3),
    radiusY: round(shape.radiusY, 3),
    rotation: round(shape.rotation, 3),
    radius: round(extent, 4),
    alphas,
  };
}

function elementContent(source: string, openIndex: number): string {
  const open = /^<([A-Za-z][\w:-]*)\b[^>]*>/.exec(source.slice(openIndex));
  if (!open) throw new Error("a mark has an unreadable group");
  const tag = open[1]!;
  const openEnd = openIndex + open[0].length;
  const pattern = new RegExp(`<${tag}\\b[^>]*>|</${tag}\\s*>`, "g");
  pattern.lastIndex = openEnd;
  let depth = 1;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (match[0].startsWith("</")) {
      depth--;
      if (depth === 0) return source.slice(openEnd, match.index);
    } else if (!match[0].endsWith("/>")) {
      depth++;
    }
  }
  throw new Error("a mark has an unclosed group");
}

function readFilters(svg: string): Map<string, number> {
  const filters = new Map<string, number>();
  for (const match of svg.matchAll(/<filter\b([^>]*)>([\s\S]*?)<\/filter>/g)) {
    const attributes = match[1]!;
    const id = /\bid\s*=\s*"([^"]+)"/.exec(attributes)?.[1];
    if (!id) throw new Error("a filter has no id this script converts");
    if (filters.has(id)) throw new Error(`a filter is defined twice: ${id}`);
    const content = match[2]!;
    if (content.replace(/<[^>]*>/g, "").trim() !== "") {
      throw new Error("a filter holds something this script does not convert");
    }
    let blur: number | undefined;
    for (const primitive of content.matchAll(/<(fe[A-Za-z]+)\b([^>]*?)\/?>/g)) {
      const name = primitive[1]!;
      const attributes = primitive[2]!;
      if (name === "feFlood") {
        if (!/\bflood-opacity\s*=\s*"0(?:\.0*)?"/.test(attributes)) {
          throw new Error("a filter has a flood this script does not convert");
        }
      } else if (name === "feBlend") {
        if (
          !/\bin\s*=\s*"SourceGraphic"/.test(attributes) ||
          !/\bin2\s*=\s*"BackgroundImageFix"/.test(attributes)
        ) {
          throw new Error("a filter has a blend this script does not convert");
        }
      } else if (name === "feGaussianBlur") {
        if (blur !== undefined) throw new Error(`a filter has more than one blur: ${id}`);
        const deviation = /\bstdDeviation\s*=\s*"([^"]+)"/.exec(attributes)?.[1];
        if (!deviation) throw new Error(`a filter has no blur deviation: ${id}`);
        const values = deviation.trim().split(/[\s,]+/);
        if (values.length !== 1) {
          throw new Error("a Gaussian blur with two deviations is not one this script converts");
        }
        const value = Number(values[0]);
        if (!Number.isFinite(value) || value <= 0) {
          throw new Error(`a filter has no positive blur deviation: ${id}`);
        }
        blur = value;
      } else {
        throw new Error(`${name} is not a filter this script converts`);
      }
    }
    if (blur === undefined) throw new Error(`a filter has no Gaussian blur: ${id}`);
    filters.set(id, blur);
  }
  return filters;
}

function readMaskedMark(svg: string, size: number): BlurredMark {
  const mask = /<mask\b([^>]*)>([\s\S]*?)<\/mask>/.exec(svg);
  if (!mask) throw new Error("a mark has no mask this script converts");
  const maskId = /\bid\s*=\s*"([^"]+)"/.exec(mask[1]!)?.[1];
  const maskPaths = [...mask[2]!.matchAll(/<path\b([^>]*)\/?>/g)];
  if (maskPaths.length !== 1)
    throw new Error(`a mask has ${maskPaths.length} paths; this script converts one`);
  const outline = pathAttribute(maskPaths[0]![1]!, "a mask path");
  if (mask[2]!.replace(/<\/?path\b[^>]*>/g, "").trim() !== "") {
    throw new Error("a mask holds something other than a path this script converts");
  }
  parsePathSegments(outline);
  const groups = [...svg.matchAll(/<g\b([^>]*\bmask\s*=\s*"url\(#([^)]+)\)"[^>]*)>/g)];
  if (groups.length !== 1)
    throw new Error("a mark has no single masked group this script converts");
  const group = groups[0]!;
  if (!maskId || group[2] !== maskId)
    throw new Error("a masked group does not use the mark's mask");
  const content = elementContent(svg, group.index!);
  const filters = readFilters(svg);
  const layers: MarkLayer[] = [];
  let remaining = content;
  for (const inner of content.matchAll(/<g\b([^>]*)>([\s\S]*?)<\/g>/g)) {
    remaining = remaining.replace(inner[0], "");
    const filter = /\bfilter\s*=\s*"url\(#([^)]+)\)"/.exec(inner[1]!);
    if (!filter) throw new Error("a group inside a mask has no filter this script converts");
    if (inner[1]!.replace(filter[0], "").trim() !== "") {
      throw new Error("a filtered group holds attributes this script does not convert");
    }
    const filterId = filter[1]!;
    const sigma = filters.get(filterId);
    if (sigma === undefined) throw new Error(`a mark uses an undefined filter: ${filterId}`);
    const paths = [...inner[2]!.matchAll(/<path\b([^>]*)\/?>/g)];
    if (paths.length !== 1)
      throw new Error("a filtered group holds more than one path this script does not convert");
    const pathAttributes = paths[0]![1]!;
    const data = pathAttribute(pathAttributes, "a blurred shape");
    const fill = /\bfill\s*=\s*"#([0-9A-Fa-f]{6})"/.exec(pathAttributes);
    if (!fill) throw new Error("a blurred shape has no colour this script converts");
    if (
      pathAttributes
        .replace(/\bd\s*=\s*"[^"]*"/, "")
        .replace(fill[0], "")
        .trim() !== ""
    ) {
      throw new Error("a blurred shape holds attributes this script does not convert");
    }
    if (inner[2]!.replace(/<\/?path\b[^>]*>/g, "").trim() !== "") {
      throw new Error("a filtered group holds something other than a path this script converts");
    }
    layers.push(blurredLayer(data, fill[1]!, sigma));
  }
  if (remaining.trim() !== "")
    throw new Error("a masked group holds something this script does not convert");
  if (layers.length === 0) throw new Error("a mark has no blurred shapes");
  return { size, outline, layers };
}

/**
 * Reads a mark's paths and fills, or turns a masked drawing of blurred colour shapes into gradients
 * clipped to the mask's outline.
 */
export function readMark(svg: string): Mark {
  const box = /viewBox="0 0 (\d+) \1"/.exec(svg);
  if (!box) throw new Error("a mark has no square view box");
  const size = Number(box[1]);
  if (/<mask\b/.test(svg)) return readMaskedMark(svg, size);
  if (/<filter\b/.test(svg))
    throw new Error("a mark has a filter without a mask this script does not convert");
  const paths = [...svg.matchAll(/<path\s([^>]*)>/g)].map(([, attributes]) => {
    const data = pathAttribute(attributes!, "a mark");
    const fill = /\bfill="#([0-9A-Fa-f]{6})"/.exec(attributes!)?.[1];
    return { data, fill: fill ? fill.toUpperCase() : null };
  });
  if (paths.length === 0) throw new Error("a mark has no paths");
  return { size, paths };
}

function kotlinFloat(value: number): string {
  return `${value}f`;
}

export function marksKotlin(marks: Record<string, Mark>, gitHub: SolidMark): string {
  const path = ({ data, fill }: SolidMark["paths"][number]) =>
    `"${data}" to ${fill ? `Color(0xFF${fill})` : "null"}`;
  const solid = (id: string, mark: SolidMark) =>
    `agentMark("${id}", ${mark.size}f, ${mark.paths.map(path).join(", ")})`;
  const entry = (id: string, mark: Mark) => {
    if (!("outline" in mark)) return `  "${id}" to ${solid(id, mark)},`;
    const layers = mark.layers.map((layer) =>
      [
        "    RadialLayer(",
        `      x = ${kotlinFloat(layer.x)}, y = ${kotlinFloat(layer.y)}, radiusX = ${kotlinFloat(layer.radiusX)}, radiusY = ${kotlinFloat(layer.radiusY)},`,
        `      rotation = ${kotlinFloat(layer.rotation)}, radius = ${kotlinFloat(layer.radius)},`,
        `      color = Color(0xFF${layer.color}),`,
        `      alphas = floatArrayOf(${layer.alphas.map(kotlinFloat).join(", ")}),`,
        "    ),",
      ].join("\n"),
    );
    return [
      `  "${id}" to gradientMark(`,
      `    "${id}", ${mark.size}f, "${mark.outline}",`,
      ...layers,
      "  ),",
    ].join("\n");
  };
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "import androidx.compose.ui.graphics.Color",
    "",
    `val gitHubMark = ${solid("github", gitHub)}`,
    "",
    "val agentMarks = mapOf(",
    ...Object.entries(marks).map(([id, mark]) => entry(id, mark)),
    ")",
    "",
  ].join("\n");
}

export function writeMarks(outPath: string) {
  const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const installed = (file: string) =>
    readMark(readFileSync(web.resolve(`@lobehub/icons-static-svg/icons/${file}.svg`), "utf8"));
  const marks: Record<string, Mark> = {};
  for (const [id, file] of Object.entries(agentMarks)) marks[id] = installed(file);
  const gitHub = installed("github");
  if ("outline" in gitHub) throw new Error("GitHub's mark is not of one colour");
  const pi = new URL("../apps/web/src/new-session/pi.svg", import.meta.url);
  marks.pi = readMark(readFileSync(pi, "utf8"));
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, marksKotlin(marks, gitHub));
}
