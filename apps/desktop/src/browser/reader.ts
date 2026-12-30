import type { WebContents } from "electron";
import {
  BrowserReadError,
  checkedBrowserResult,
  type BrowserActInput,
  type BrowserOutlineItem,
  type BrowserReadResult,
} from "@whaleshark/protocol";
import { controls } from "./controls";

type TextPage = Extract<BrowserReadResult, { part: "text" }>;
type Outline = Extract<BrowserReadResult, { part: "outline" }>;
type Page =
  | Pick<TextPage, "text" | "next" | "truncated">
  | Pick<Outline, "items" | "next" | "truncated">;

// Electron runs this function's source in an isolated world without module bindings.
function collect(
  from: number,
  budget: number,
  actions?: ReturnType<typeof controls>,
  outline = false,
): Page {
  type Box = Pick<DOMRect, "left" | "right" | "top" | "bottom">;
  const root = document.documentElement;
  const scroll = document.scrollingElement ?? root;
  const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const documentBox = {
    left: -scrollX,
    top: -scrollY,
    right: scroll.scrollWidth - scrollX,
    bottom: scroll.scrollHeight - scrollY,
  };
  let nodes = 5000;
  let remaining = 1024 * 1024;
  let position = 0;
  let text = "";
  let space = false;
  let skipped = false;
  type Named = { name: string; length: number };
  type Candidate = Named & { node: Node; role: BrowserOutlineItem["role"] };
  const candidates: Candidate[] = [];
  const labels = new Map<Node, Named & { label: Element }>();
  function candidate(node: Node, role: BrowserOutlineItem["role"]): Candidate {
    const item = { node, role, name: "", length: 0 };
    if (position++ >= from && candidates.length <= 64) candidates.push(item);
    return item;
  }
  function end(truncated: boolean, next: number | null = null): Page {
    if (!outline || !actions) return { text, next, truncated: truncated || skipped };
    const items: BrowserOutlineItem[] = [];
    const encoder = new TextEncoder();
    for (const { node, role, name } of candidates) {
      if (items.length === 64) return { items, next: from + items.length, truncated: true };
      const label = labels.get(node);
      const ref = actions.remember(node, label?.label, (bytes) => (remaining -= bytes) >= 0);
      if (!ref) return { items, next: null, truncated: true };
      const item: BrowserOutlineItem = { ref, role, name: (label?.name || name).trim() };
      if (role === "heading" && node instanceof Element)
        item.level = Number(node.localName.slice(1));
      if ((role === "checkbox" || role === "radio") && node instanceof HTMLInputElement)
        item.checked = node.checked;
      if (node instanceof Element && node.matches(":disabled,[aria-disabled=true]"))
        item.disabled = true;
      budget -= encoder.encode(JSON.stringify(item)).length + (items.length ? 1 : 0);
      if (budget < 0)
        return { items, next: items.length ? from + items.length : null, truncated: true };
      items.push(item);
    }
    return { items, next: null, truncated: truncated || skipped };
  }
  function emit(char: string, bytes: number) {
    if (position >= 1048576) return false;
    if (position >= from) {
      if (position - from >= 6000 || bytes > budget) return false;
      text += char;
      budget -= bytes;
    }
    position++;
    return true;
  }

  function intersect(a: Box, b: Box) {
    return {
      left: Math.max(a.left, b.left),
      right: Math.min(a.right, b.right),
      top: Math.max(a.top, b.top),
      bottom: Math.min(a.bottom, b.bottom),
    };
  }
  function empty(box: Box) {
    return box.right <= box.left || box.bottom <= box.top;
  }

  function clip(element: Element, style: CSSStyleDeclaration, outer: Box) {
    let area = style.position === "fixed" ? intersect(outer, viewport) : outer;
    const x = style.overflowX === "hidden" || style.overflowX === "clip";
    const y = style.overflowY === "hidden" || style.overflowY === "clip";
    if (!x && !y && style.clipPath === "none" && style.clip === "auto") return area;
    const rect = element.getBoundingClientRect();
    if (x || y)
      area = intersect(area, {
        left: x ? rect.left : area.left,
        right: x ? rect.right : area.right,
        top: y ? rect.top : area.top,
        bottom: y ? rect.bottom : area.bottom,
      });
    if (style.clip !== "auto") {
      const [top, right, bottom, left] = style.clip
        .slice(5, -1)
        .split(",")
        .map((v) => v.trim());
      const edge = (v: string | undefined, auto: number) =>
        v === "auto" ? auto : parseFloat(v ?? "");
      area = intersect(area, {
        left: rect.left + edge(left, 0),
        right: rect.left + edge(right, rect.width),
        top: rect.top + edge(top, 0),
        bottom: rect.top + edge(bottom, rect.height),
      });
    }
    if (style.clipPath !== "none") {
      const inset = /^inset\(([^()]+)\)$/.exec(style.clipPath);
      if (!inset || inset[1]!.includes("round")) {
        skipped = true;
        return;
      }
      const [top, right = top, bottom = top, left = right] = inset[1]!.split(" ");
      const edge = (v: string | undefined, size: number) =>
        parseFloat(v ?? "") * (v?.endsWith("%") ? size / 100 : 1);
      area = intersect(area, {
        left: rect.left + edge(left, rect.width),
        right: rect.right - edge(right, rect.width),
        top: rect.top + edge(top, rect.height),
        bottom: rect.bottom - edge(bottom, rect.height),
      });
    }
    if (!Object.values(area).every(Number.isFinite)) {
      skipped = true;
      return;
    }
    return area;
  }

  function* children(element: Element): Generator<Node> {
    if (element instanceof HTMLSlotElement) {
      const shadow = element.getRootNode();
      if (shadow instanceof ShadowRoot) {
        let assigned = false;
        for (let child = shadow.host.firstChild; child; child = child.nextSibling) {
          if (
            (child instanceof Text || child instanceof Element) &&
            child.assignedSlot === element
          ) {
            assigned = true;
            yield child;
          } else if (--nodes < 0) return;
        }
        if (assigned) return;
      }
    }
    const parent = element.shadowRoot ?? element;
    for (let child = parent.firstChild; child; child = child.nextSibling) yield child;
  }

  const range = document.createRange();
  function readText(node: Text, area: Box, owner?: Named) {
    for (let start = 0; start < node.length;) {
      if (!remaining) return end(true);
      let chunk = node.substringData(start, Math.min(4096, remaining));
      if (start + chunk.length < node.length && /[\uD800-\uDBFF]$/.test(chunk))
        chunk = chunk.slice(0, -1);
      if (!chunk) return end(true);
      range.setStart(node, start);
      range.setEnd(node, start + chunk.length);
      const bounds = range.getBoundingClientRect();
      const visible = !empty(intersect(bounds, area));
      const partial =
        visible &&
        (bounds.left < area.left ||
          bounds.top < area.top ||
          bounds.right > area.right ||
          bounds.bottom > area.bottom);
      for (let char of chunk) {
        const point = char.codePointAt(0)!;
        const bytes = point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
        remaining -= bytes;
        if (remaining < 0) return end(true);
        const offset = start;
        start += char.length;
        if (!visible) continue;
        if (partial) {
          range.setStart(node, offset);
          range.setEnd(node, start);
          if (empty(intersect(range.getBoundingClientRect(), area))) continue;
        }
        if (outline) {
          if (!owner && char.trim() === "") continue;
          owner ??= candidate(node, "text");
          if (owner.length < 100) {
            owner.name += /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(char) ? "�" : char;
            owner.length++;
          }
          continue;
        }
        if (char === " ") {
          space = true;
          continue;
        }
        if (space && position && !emit(" ", 1))
          return end(true, position < 1048576 ? position : null);
        space = false;
        const marker = /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(char);
        if (marker) char = "�";
        const escaped = char === '"' || char === "\\";
        if (!emit(char, marker ? 3 : escaped ? 2 : bytes))
          return end(true, position < 1048576 ? position : null);
      }
    }
  }

  const stack: {
    items: Iterator<Node>;
    area: Box;
    block: boolean;
    painted: boolean;
    owner?: Named;
  }[] = [{ items: [root].values(), area: documentBox, block: false, painted: true }];
  while (stack.length) {
    const parent = stack[stack.length - 1]!;
    const item = parent.items.next();
    if (nodes < 0) return end(true);
    if (item.done) {
      if (parent.block) space = true;
      stack.pop();
      continue;
    }
    if (!nodes--) return end(true);
    const node = item.value;
    if (node instanceof Text && parent.painted) {
      const page = readText(node, parent.area, parent.owner);
      if (page) return page;
    }
    if (!(node instanceof Element)) continue;
    const style = getComputedStyle(node);
    if (
      node.matches(
        "script,style,noscript,template,iframe,frame,object,embed,datalist,[inert],[hidden],[aria-hidden=true],[role=textbox],[role=searchbox],[data-secret],[data-private]",
      ) ||
      (node instanceof HTMLElement && node.isContentEditable) ||
      (!outline && node.matches("input,textarea,select")) ||
      (outline && actions?.sensitive(node)) ||
      style.display === "none" ||
      style.visibility !== "visible" ||
      style.contentVisibility === "hidden" ||
      style.opacity === "0" ||
      ["disc", "circle", "square"].includes(style.getPropertyValue("-webkit-text-security"))
    )
      continue;
    const area = clip(node, style, parent.area);
    if (!area || empty(area)) continue;
    const block =
      node.localName === "br" ||
      !(style.display.startsWith("inline") || style.display === "contents");
    if (block) space = true;
    const fill = style.getPropertyValue("-webkit-text-fill-color") || style.color;
    const painted = !/^(?:rgba\(.*?,\s*0|.*?\/\s*0)\)$/.test(fill);
    let owner = parent.owner;
    if (outline && actions) {
      if (node.shadowRoot) {
        skipped = true;
        continue;
      }
      const role = actions.role(node);
      if (role && !empty(intersect(node.getBoundingClientRect(), area)))
        owner = candidate(node, role);
      if (node instanceof HTMLLabelElement && node.control) {
        if (actions.sensitive(node.control) || !actions.role(node.control)) continue;
        const label = { name: "", length: 0, label: node };
        labels.set(node.control, label);
        owner = label;
      }
      if (node.matches("input,textarea,select,option")) continue;
      if (candidates.length > 64) return end(true);
    }
    stack.push({ items: children(node), area, block, painted, owner });
  }
  return end(false);
}

export function metadata(wc: WebContents, serverOrigin?: string) {
  const address = new URL(wc.getURL());
  const url = (serverOrigin ?? address.origin) + address.pathname;
  const title = Array.from(wc.getTitle().slice(0, 240))
    .slice(0, 120)
    .join("")
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, "�");
  return { url, title };
}

export function readPage(wc: WebContents, from: number, signal?: AbortSignal): Promise<TextPage>;
export function readPage(
  wc: WebContents,
  from: number,
  signal: AbortSignal | undefined,
  part: "text" | "outline",
  document?: string,
  serverOrigin?: string,
): Promise<BrowserReadResult>;
export async function readPage(
  wc: WebContents,
  from: number,
  signal?: AbortSignal,
  part: "text" | "outline" = "text",
  document?: string,
  serverOrigin?: string,
): Promise<BrowserReadResult> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(from) || from < 0 || from > (part === "outline" ? 5000 : 1048576))
    throw Error("Invalid offset");
  if (part === "outline" && !document) throw new BrowserReadError("not_allowed");
  const address = wc.getURL();
  const page = { part, ...metadata(wc, serverOrigin), ...(document ? { document } : {}) };
  const budget =
    8192 -
    Buffer.byteLength(
      JSON.stringify({
        ...page,
        ...(part === "text" ? { text: "" } : { items: [] }),
        next: 1048576,
        truncated: false,
      }),
    );
  if (budget < 4) throw Error("Invalid address");
  const registry = document
    ? `(${controls.toString()})(${JSON.stringify(document)},true)`
    : "undefined";
  const code = `(${collect.toString()})(${from},${budget},${registry},${part === "outline"})`;
  const result: unknown = await wc.executeJavaScriptInIsolatedWorld(1002, [{ code }], false);
  signal?.throwIfAborted();
  if (wc.isDestroyed() || wc.getURL() !== address) throw Error("Document changed");
  if (result && typeof result === "object") {
    const checked = checkedBrowserResult({ ...page, ...result }, from);
    if (checked) return checked;
  }
  throw new BrowserReadError();
}

export function documentCurrent(wc: WebContents, handle: string): Promise<boolean> {
  const code = `globalThis[Symbol.for("whaleshark.browser")]?.handle===${JSON.stringify(handle)}`;
  return wc.executeJavaScriptInIsolatedWorld(1002, [{ code }], false);
}

export function discard(wc: WebContents, handle: string) {
  const code = `{const index=globalThis[Symbol.for("whaleshark.browser")];if(index?.handle===${JSON.stringify(handle)})index.discard()}`;
  void wc.executeJavaScriptInIsolatedWorld(1002, [{ code }], false).catch(() => {});
}

// The navigate event occurs synchronously in the guest, but its IPC notification can
// reach main before or after the isolated operation returns.
function duringAction(run: () => string) {
  const navigation = (window as Window & { navigation: EventTarget }).navigation;
  let destination: string | undefined;
  function started(event: Event) {
    if (!event.isTrusted) return;
    const { url } = (event as Event & { destination: { url: string } }).destination;
    destination = destination === undefined && url.length <= 4096 ? url : "";
  }
  navigation.addEventListener("navigate", started);
  try {
    const status = run();
    if (status !== "done" || destination === undefined) return status;
    return destination ? { destination } : "not_allowed";
  } finally {
    navigation.removeEventListener("navigate", started);
  }
}

export async function perform(
  wc: WebContents,
  input: BrowserActInput,
  deadline = Date.now() + 5000,
) {
  const data = JSON.stringify(JSON.stringify(input));
  const code = `(${duringAction.toString()})(()=> (${controls.toString()})("",false).perform(JSON.parse(${data}),${deadline}))`;
  const outcome: unknown = await wc.executeJavaScriptInIsolatedWorld(1002, [{ code }], false);
  if (
    outcome &&
    typeof outcome === "object" &&
    "destination" in outcome &&
    typeof outcome.destination === "string"
  )
    return outcome.destination;
  if (outcome === "timed_out") throw new BrowserReadError(outcome);
  if (outcome !== "done")
    throw new BrowserReadError(outcome === "not_found" ? "not_found" : "not_allowed");
}

function quiet() {
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const deadline = setTimeout(() => {
      clearTimeout(timer);
      observer.disconnect();
      resolve(false);
    }, 5000);
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        clearTimeout(deadline);
        observer.disconnect();
        resolve(true);
      }, 500);
    };
    const observer = new MutationObserver(changed);
    observer.observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    changed();
  });
}

export function settled(wc: WebContents): Promise<boolean> {
  return wc.executeJavaScriptInIsolatedWorld(1002, [{ code: `(${quiet.toString()})()` }], false);
}
