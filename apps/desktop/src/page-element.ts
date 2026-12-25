import type { WebContents } from "electron";
import { inAppWorld } from "./page-view";
import { isRecord } from "./record";

const maxNameLength = 60;

/** Runs in the page. Gives the kind of the element at a place in view, and its name. */
function describe(x: number, y: number) {
  const kinds: [string, string][] = [
    ["button,[role=button],input[type=button],input[type=submit]", "button"],
    ["a,[role=link]", "link"],
    ["[role=tab]", "tab"],
    ["input,textarea,select,[role=textbox],[role=combobox]", "field"],
    ["h1,h2,h3,h4,h5,h6,[role=heading]", "heading"],
    ["img,svg,canvas,[role=img]", "picture"],
  ];
  const at = document.elementFromPoint(x * innerWidth, y * innerHeight);
  if (!at) return null;
  for (const [selector, kind] of kinds) {
    const node = at.closest(selector);
    if (!node) continue;
    const label = (node as Partial<HTMLInputElement>).labels?.[0]?.textContent;
    const given = ["aria-label", "alt", "placeholder", "title"].map((name) =>
      node.getAttribute(name),
    );
    const name = [given[0], label, ...given.slice(1), node.textContent].find((text) =>
      text?.trim(),
    );
    return { kind, name: (name ?? "").slice(0, 500) };
  }
  const isText = [...at.childNodes].some((node) => node instanceof Text && node.data.trim());
  return isText ? { kind: "text", name: (at.textContent ?? "").slice(0, 500) } : null;
}

const share = (value: unknown): value is number =>
  typeof value === "number" && value >= 0 && value <= 1;

/** Such as `the button “Connect”`, or null where nothing has a name. The words are the page's. */
export async function elementAt(contents: WebContents, place: unknown): Promise<string | null> {
  if (!isRecord(place) || !share(place.x) || !share(place.y)) return null;
  const found = await inAppWorld(contents, `(${describe.toString()})(${place.x},${place.y})`);
  if (!isRecord(found) || typeof found.kind !== "string" || typeof found.name !== "string")
    return null;
  const kind = /^[a-z]{1,10}$/.exec(found.kind)?.[0];
  const words = Array.from(found.name.replace(/[\p{C}\p{Z}“”]+/gu, " ").trim());
  if (!kind || !words.length) return null;
  const name =
    words.length > maxNameLength
      ? `${words.slice(0, maxNameLength - 1).join("")}…`
      : words.join("");
  return `the ${kind} “${name}”`;
}
