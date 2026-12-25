import type { ScreenSize } from "./scrcpy-stream.ts";
import { DeviceRefused, type DeviceScreen, type ScreenItem } from "./platform.ts";

const maxTextLength = 160;

/** The size of the main display as it is turned now. Others, such as that of a video, come first. */
export const sizeCommand = "dumpsys window displays | grep -E 'mDisplayId=|cur='";

const mainScreen = (printed: string) => /mDisplayId=0\b([\s\S]*)/.exec(printed)?.[1] ?? "";

/** Whether the screen lies on another side than the device was made for. */
export function isOnItsSide(printed: string): boolean {
  const [, width, height] = /\binit=(\d+)x(\d+)\b/.exec(mainScreen(printed)) ?? [];
  const now = readSize(printed);
  return Number(width) < Number(height) !== now.width < now.height;
}

export function readSize(printed: string): ScreenSize {
  const main = mainScreen(printed);
  const [, width, height] = /\bcur=(\d{1,5})x(\d{1,5})\b/.exec(main) ?? [];
  if (!Number(width) || !Number(height))
    throw new DeviceRefused("The device does not say how large its screen is.");
  return { width: Number(width), height: Number(height) };
}

/**
 * `uiautomator` prints its own words where the file should go, so it needs a file of its own. An
 * earlier one does not know `--windows`, and one that did not find the screen at rest tries again.
 */
export function readCommand(run: string): string {
  const file = `/data/local/tmp/whaleshark-${run}.xml`;
  return [
    `uiautomator dump --windows ${file} >/dev/null 2>&1`,
    `[ -s ${file} ] || uiautomator dump ${file} >/dev/null 2>&1`,
    `cat ${file}`,
    `rm -f ${file}`,
  ].join("; ");
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function boundsOf(written: string | undefined): Bounds | undefined {
  const sides = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(written ?? "");
  if (!sides) return undefined;
  const [left, top, right, bottom] = sides.slice(1).map(Number) as [number, number, number, number];
  return { left, top, right, bottom };
}

/** The window that takes the touches, and the top edge of the keyboard when one is open. */
function frontOf(printed: string): { xml: string; keyboard: number | undefined } {
  const windows = printed.split(/(?=<window )/).filter((part) => part.startsWith("<window "));
  if (!windows.length) return { xml: printed, keyboard: undefined };
  const tag = (window: string) => window.slice(0, window.indexOf(">"));
  const find = (word: string) => windows.find((window) => tag(window).includes(word));
  const keyboard = find('type="TYPE_INPUT_METHOD"');
  const [, bounds] = /\bbounds="([^"]*)"/.exec(keyboard ? tag(keyboard) : "") ?? [];
  return {
    xml: find('active="true"') ?? find('type="TYPE_APPLICATION"') ?? windows[0]!,
    keyboard: boundsOf(bounds)?.top,
  };
}

interface Node {
  attributes: Map<string, string>;
  children: Node[];
}

/** A value that holds a double quote is written between single ones. */
const tags = /<node((?:\s+[\w:-]+=(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\/node>/g;
const attribute = /([\w:-]+)=(?:"([^"]*)"|'([^']*)')/g;
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decode(text: string): string {
  return text.replace(/&(?:#(x?)([\da-f]{1,7})|(\w{1,8}));/gi, (...found: string[]) => {
    const [whole = "", isHex, digits = "", name] = found;
    if (name) return entities[name] ?? whole;
    const code = parseInt(digits, isHex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

function parse(xml: string): Node {
  const root: Node = { attributes: new Map(), children: [] };
  const open = [root];
  for (const [whole, written = "", isEmpty] of xml.matchAll(tags)) {
    if (whole === "</node>") {
      if (open.length > 1) open.pop();
      continue;
    }
    const attributes = new Map<string, string>();
    for (const [, name, value, other] of written.matchAll(attribute))
      attributes.set(name!, decode(value ?? other!));
    const node: Node = { attributes, children: [] };
    open.at(-1)!.children.push(node);
    if (!isEmpty) open.push(node);
  }
  return root;
}

const words = (text: string | undefined) =>
  Array.from((text ?? "").replace(/[\p{Cc}\p{Cf}\p{Cs}\s]+/gu, " ").trim())
    .slice(0, maxTextLength)
    .join("");

const kinds: [RegExp, string][] = [
  [/EditText$|AutoCompleteTextView$/, "field"],
  [/Switch|ToggleButton$/, "switch"],
  [/CheckBox$|CheckedTextView$/, "checkbox"],
  [/RadioButton$/, "radio"],
  [/SeekBar$|Slider$/, "slider"],
  [/Button$/, "button"],
];

const is = (node: Node, name: string) => node.attributes.get(name) === "true";
const kindOf = (node: Node) =>
  kinds.find(([pattern]) => pattern.test(node.attributes.get("class") ?? ""))?.[1];
const isTouched = (node: Node) =>
  is(node, "clickable") ||
  is(node, "long-clickable") ||
  is(node, "checkable") ||
  is(node, "scrollable") ||
  kindOf(node) === "field";

const ownLabel = (node: Node) =>
  words(node.attributes.get("text")) || words(node.attributes.get("content-desc"));

/** What a person reads on the node, and on what is in it and cannot be touched by itself. */
function wholeLabel(node: Node): string {
  const inside = () => node.children.filter((child) => !isTouched(child)).map(wholeLabel);
  return ownLabel(node) || words(inside().filter(Boolean).join(", "));
}

function statesOf(node: Node): string[] {
  return [
    is(node, "checkable") && (is(node, "checked") ? "on" : "off"),
    is(node, "selected") && "selected",
    is(node, "focused") && "focused",
    is(node, "scrollable") && "scrolls",
    is(node, "password") && "password",
    node.attributes.get("enabled") === "false" && "disabled",
  ].filter((state): state is string => state !== false);
}

/** The part of the node that shows, as shares of the screen. Undefined when nothing does. */
function placeOf(
  node: Node,
  { width, height }: ScreenSize,
  end: number,
): Pick<ScreenItem, "from" | "to"> | undefined {
  const bounds = boundsOf(node.attributes.get("bounds"));
  if (!bounds) return undefined;
  const share = (side: number, whole: number, most = whole) =>
    Math.min(most, Math.max(0, side)) / whole;
  const from = { x: share(bounds.left, width), y: share(bounds.top, height, end) };
  const to = { x: share(bounds.right, width), y: share(bounds.bottom, height, end) };
  return to.x > from.x && to.y > from.y ? { from, to } : undefined;
}

function itemOf(node: Node, size: ScreenSize, end: number): ScreenItem | undefined {
  const place = placeOf(node, size, end);
  if (!place) return undefined;
  const isActive = isTouched(node);
  const isList = is(node, "scrollable");
  const known = kindOf(node);
  const label = is(node, "password") ? "" : isActive && !isList ? wholeLabel(node) : ownLabel(node);
  if (!label && !isActive) return undefined;
  const id = (node.attributes.get("resource-id") ?? "").replace(/^.*[:/]/, "");
  const hint = words(node.attributes.get("hint"));
  const isImage = node.attributes.get("class")?.endsWith("ImageView");
  const kind = known ?? (isList ? "list" : isActive ? "item" : isImage ? "image" : "text");
  const text =
    kind === "field"
      ? [label, hint && hint !== label && `(${hint})`].filter(Boolean).join(" ")
      : label || (id && `(${id})`);
  const name = JSON.stringify([kind, id, kind === "field" ? hint : text]);
  return { kind, text, states: statesOf(node), ...place, name };
}

/** The items of a screen from the top to the end, as `uiautomator` prints them. */
export function readScreen(printed: string, size: ScreenSize): DeviceScreen {
  if (!printed.includes("<hierarchy"))
    throw new DeviceRefused(
      "The screen could not be read. It moves all the time, or shows nothing that can be read. Look at it with device_screenshot.",
    );
  const { xml, keyboard } = frontOf(printed);
  const end = keyboard ?? size.height;
  const items: ScreenItem[] = [];
  let app = "";
  const visit = (node: Node, isNamed: boolean) => {
    app ||= node.attributes.get("package") ?? "";
    const isActive = isTouched(node);
    const item = isNamed && !isActive ? undefined : itemOf(node, size, end);
    if (item) items.push(item);
    const names = isActive ? !is(node, "scrollable") : isNamed;
    for (const child of node.children) visit(child, names);
  };
  for (const node of parse(xml).children) visit(node, false);
  return { app, size, hasKeyboard: keyboard !== undefined, items };
}
