import type { WebContents } from "electron";
import type { BrowserReadResult } from "@whaleshark/protocol";

type Page = Pick<BrowserReadResult, "text" | "next" | "truncated">;

// Electron runs this function's source in an isolated world. Only the two integers cross into it.
function collect(from: number, budget: number): Page {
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
  const end = (truncated: boolean, next: number | null = null) => ({
    text,
    next,
    truncated: truncated || skipped,
  });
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
  function readText(node: Text, area: Box) {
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

  const stack: { items: Iterator<Node>; area: Box; block: boolean; painted: boolean }[] = [
    { items: [root].values(), area: documentBox, block: false, painted: true },
  ];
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
      const page = readText(node, parent.area);
      if (page) return page;
    }
    if (!(node instanceof Element)) continue;
    const style = getComputedStyle(node);
    if (
      node.matches(
        "script,style,noscript,template,iframe,frame,object,embed,input,textarea,select,datalist,[inert],[hidden],[aria-hidden=true],[role=textbox],[role=searchbox],[data-secret],[data-private]",
      ) ||
      (node instanceof HTMLElement && node.isContentEditable) ||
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
    stack.push({ items: children(node), area, block, painted });
  }
  return end(false);
}

export async function readPage(
  wc: WebContents,
  from: number,
  signal?: AbortSignal,
): Promise<BrowserReadResult> {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(from) || from < 0 || from > 1048576) throw Error("Invalid offset");
  const address = new URL(wc.getURL());
  const url = address.origin + address.pathname;
  const title = Array.from(wc.getTitle().slice(0, 240))
    .slice(0, 120)
    .join("")
    .replace(/[\p{Cc}\p{Cs}\p{Bidi_Control}]/gu, "�");
  const metadata = { part: "text" as const, url, title };
  const budget =
    8192 -
    Buffer.byteLength(JSON.stringify({ ...metadata, text: "", next: 1048576, truncated: false }));
  if (budget < 4) throw Error("Invalid address");
  const code = "(" + collect.toString() + ")(" + from + "," + budget + ")";
  const { text, next, truncated }: Page = await wc.executeJavaScriptInIsolatedWorld(
    1002,
    [{ code }],
    false,
  );
  signal?.throwIfAborted();
  if (wc.isDestroyed() || wc.getURL() !== address.href) throw Error("Document changed");
  return { ...metadata, text, next, truncated };
}
